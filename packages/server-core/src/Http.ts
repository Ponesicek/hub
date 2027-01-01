import { HubRpcs, SESSION_COOKIE } from "@hub/contracts/rpc";
import { exportFiles, exportPictures } from "@hub/domain/export";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import { strToU8, zipSync } from "fflate";

import * as AgentRoutes from "./AgentRoutes.ts";
import { Agents } from "./Agents.ts";
import { Auth, proofText, sessionCookieName } from "./Auth.ts";
import { Home } from "./Home.ts";
import * as Mcp from "./Mcp.ts";
import { ObjectStore } from "./ObjectStore.ts";
import { Records } from "./Records.ts";
import { Announcer } from "./Server.ts";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_BODY_BYTES = 30 * 1024 * 1024;

const signedOut = HttpServerResponse.jsonUnsafe({ error: "signed-out" }, { status: 401 });

/**
 * For routes that need the key or the cookie. It belongs to the route and doesn't look at the
 * address: the router also finds `/API/export` and `/%61pi/export`, so comparing text lets those in.
 */
export const needsKey = HttpRouter.middleware(
  Effect.gen(function* () {
    const auth = yield* Auth;
    return (handler) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return (yield* auth.isRequestAllowed(request)) ? yield* handler : signedOut;
      });
  }),
).layer;

const openPaths = new Set(["/api/health", "/api/session", "/api/prove"]);

/** A second check, for a route under `/api` that someone adds without `needsKey`. */
const guard = HttpRouter.middleware(
  Effect.gen(function* () {
    const auth = yield* Auth;
    return (handler) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = request.url.split("?")[0] ?? "/";
        if (path.startsWith("/api/") && !openPaths.has(path) && !(yield* auth.isRequestAllowed(request))) {
          return signedOut;
        }
        if (Number(request.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
          return HttpServerResponse.jsonUnsafe({ error: "too-large" }, { status: 413 });
        }
        return yield* handler;
      });
  }),
  { global: true },
);

const SignIn = Schema.Struct({ key: Schema.String });

const cookieOptions = (request: HttpServerRequest.HttpServerRequest) => ({
  httpOnly: true,
  sameSite: "strict" as const,
  path: "/",
  secure: request.headers["origin"]?.startsWith("https://") === true,
});
/** Says yes, and signs the browser that asked in. */
const withSession = Effect.gen(function* () {
  const auth = yield* Auth;
  const request = yield* HttpServerRequest.HttpServerRequest;
  return HttpServerResponse.setCookieUnsafe(
    HttpServerResponse.empty({ status: 204 }),
    sessionCookieName(request.headers["host"]),
    yield* auth.sessionCookie,
    { ...cookieOptions(request), maxAge: "400 days" },
  );
});

const session = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const auth = yield* Auth;
    yield* router.add(
      "POST",
      "/api/session",
      Effect.gen(function* () {
        const { key } = yield* HttpServerRequest.schemaBodyJson(SignIn);
        if (!(yield* auth.isKey(key))) {
          yield* Effect.sleep("500 millis");
          return HttpServerResponse.jsonUnsafe({ error: "wrong-key" }, { status: 401 });
        }
        return yield* withSession;
      }).pipe(
        Effect.provideService(Auth, auth),
        Effect.catchTags({
          SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
          HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
        }),
      ),
    );
    yield* router.add(
      "DELETE",
      "/api/session",
      Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
        [sessionCookieName(request.headers["host"]), SESSION_COOKIE].reduce(
          (response, name) => HttpServerResponse.setCookieUnsafe(response, name, "", { ...cookieOptions(request), maxAge: 0 }),
          HttpServerResponse.empty({ status: 204 }),
        ),
      ),
    );
  }),
);

const RotateKey = Schema.Struct({ key: Schema.String.check(Schema.isPattern(/^[\w-]{40,200}$/)) });

/**
 * Gives the hub a new key, which signs out everyone but the one who asks. They choose the key: if the
 * answer gets lost, they still have it and can find out whether it counts.
 */
const rotateKey = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const auth = yield* Auth;
    const agents = yield* Agents;
    const home = yield* Home;
    const announcer = yield* Announcer;
    const oneAtATime = yield* Semaphore.make(1);
    yield* router.add(
      "POST",
      "/api/rotate-key",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { key } = yield* HttpServerRequest.schemaBodyJson(RotateKey);
        const replace = Effect.gen(function* () {
          // Someone else may have been first, and then this one is signed out.
          if (!(yield* auth.isRequestAllowed(request))) return false;
          // The home hub can be out of reach, so it comes first. Nothing has changed then.
          yield* home.replaceKey;
          yield* auth.replaceKey(key);
          // Their tokens are worth nothing already. The next start forgets them too, so this mustn't keep the new cookie from you.
          yield* Effect.catch(agents.forgetOld, (error) => Effect.logError("Forgetting the old agents failed", error));
          return true;
        }).pipe(Effect.tapCause((cause) => Effect.logError("Replacing the key failed", cause)));
        // In a fiber of its own, because whoever asked may go away halfway.
        const done = yield* Effect.flatMap(Effect.forkDetach(oneAtATime.withPermit(replace)), Fiber.join);
        if (!done) return signedOut;
        // The others then notice at once. The one who asked needs its new cookie before that.
        yield* Effect.forkDetach(Effect.delay(announcer.hangUp, "1 second"));
        return yield* withSession;
      }).pipe(
        Effect.provideService(Auth, auth),
        Effect.catchTags({
          SchemaError: () => Effect.succeed(problem(400, "bad-key")),
          HttpServerError: () => Effect.succeed(problem(400, "bad-body")),
          HomeProblem: ({ message }) => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "home", message }, { status: 502 })),
          PlatformError: () => Effect.succeed(problem(500, "storage")),
          SqlError: () => Effect.succeed(problem(500, "storage")),
        }),
      ),
    );
  }),
);

/** The picture formats browsers show, recognised by their first bytes and not by what was claimed. */
export const pictureType = (bytes: Uint8Array): string | undefined => {
  const text = String.fromCharCode(...bytes.subarray(0, 12));
  if (text.startsWith("\u0089PNG\r\n")) return "image/png";
  if (text.startsWith("\u00ff\u00d8\u00ff")) return "image/jpeg";
  if (text.startsWith("GIF8")) return "image/gif";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
  if (text.slice(4, 12) === "ftypavif") return "image/avif";
  return undefined;
};

const hashOf = (bytes: ArrayBuffer) =>
  Effect.promise(async () =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join(""),
  );

const problem = (status: number, error: string) => HttpServerResponse.jsonUnsafe({ error }, { status });

const files = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const objects = yield* ObjectStore;
    const hashParam = Effect.map(HttpRouter.params, (params) => params["hash"] ?? "");
    yield* router.add(
      "GET",
      "/api/files/:hash",
      Effect.gen(function* () {
        const hash = yield* hashParam;
        const found = /^[0-9a-f]{64}$/.test(hash) ? yield* objects.get(`files/${hash}`) : Option.none();
        if (Option.isNone(found)) return problem(404, "not-found");
        return HttpServerResponse.uint8Array(found.value, {
          contentType: pictureType(found.value) ?? "application/octet-stream",
          headers: {
            // The address is the content's hash, so it never changes.
            "cache-control": "private, max-age=31536000, immutable",
            "content-security-policy": "default-src 'none'; sandbox",
            "x-content-type-options": "nosniff",
          },
        });
      }).pipe(Effect.catchTags({ ObjectStoreError: () => Effect.succeed(problem(500, "storage")) })),
    );
    yield* router.add(
      "PUT",
      "/api/files/:hash",
      Effect.gen(function* () {
        const hash = yield* hashParam;
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = yield* request.arrayBuffer;
        if (body.byteLength > MAX_FILE_BYTES) return problem(413, "too-large");
        const bytes = new Uint8Array(body);
        if (pictureType(bytes) === undefined) return problem(415, "not-a-picture");
        if ((yield* hashOf(body)) !== hash) return problem(400, "wrong-hash");
        yield* objects.put(`files/${hash}`, bytes);
        return HttpServerResponse.empty({ status: 204 });
      }).pipe(
        Effect.catchTags({
          ObjectStoreError: () => Effect.succeed(problem(500, "storage")),
          HttpServerError: () => Effect.succeed(problem(400, "bad-body")),
        }),
      ),
    );
  }),
);

const exporting = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const records = yield* Records;
    const objects = yield* ObjectStore;
    yield* router.add(
      "GET",
      "/api/export",
      Effect.gen(function* () {
        const state = yield* records.load(["project", "task", "note", "noteVersion", "link", "label", "attachment"]);
        const entries = Object.entries(exportFiles(state)).map(([name, text]) => [name, strToU8(text)] as const);
        for (const [hash, name] of exportPictures(state)) {
          const picture = yield* objects.get(`files/${hash}`);
          if (Option.isSome(picture)) entries.push([name, new Uint8Array(picture.value)]);
        }
        return HttpServerResponse.uint8Array(zipSync(Object.fromEntries(entries)), {
          contentType: "application/zip",
          headers: { "content-disposition": 'attachment; filename="hub-export.zip"' },
        });
      }).pipe(
        Effect.catchTags({
          SqlError: () => Effect.succeed(problem(500, "storage")),
          ObjectStoreError: () => Effect.succeed(problem(500, "storage")),
        }),
      ),
    );
  }),
);

const health = HttpRouter.add("GET", "/api/health", HttpServerResponse.jsonUnsafe({ app: "hub", ok: true }));

/**
 * Shows that this server has the key, so that a computer can find out before it sends it. The answer
 * names the address it was asked under: someone else's server can't pass on ours, which has another.
 */
const prove = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const auth = yield* Auth;
    yield* router.add(
      "GET",
      "/api/prove",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const nonce = new URLSearchParams(request.url.split("?")[1] ?? "").get("nonce") ?? "";
        const host = request.headers["host"]?.toLowerCase();
        if (!/^[\w-]{20,100}$/.test(nonce) || host === undefined) return problem(400, "bad-nonce");
        return HttpServerResponse.jsonUnsafe({ app: "hub", proof: yield* auth.digest(proofText(host, nonce)) }, { headers: { "cache-control": "no-store" } });
      }),
    );
  }),
);

/** Lets a client test its key or cookie without fetching anything. */
const whoami = HttpRouter.add("GET", "/api/whoami", HttpServerResponse.empty({ status: 204 }));

const rpc = RpcServer.layerHttp({
  group: HubRpcs,
  path: "/api/rpc",
  protocol: "http",
  spanPrefix: "HubRpc",
}).pipe(Layer.provide(RpcSerialization.layerJson));

/** All of the hub's HTTP routes except the live socket, which each host opens in its own way. */
export const layer = Layer.mergeAll(
  Layer.mergeAll(rpc, files, exporting, whoami, rotateKey).pipe(Layer.provide(needsKey)),
  Mcp.layer.pipe(Layer.provide(AgentRoutes.needsAgent)),
  AgentRoutes.layer,
  session,
  health,
  prove,
).pipe(Layer.provide(guard));
