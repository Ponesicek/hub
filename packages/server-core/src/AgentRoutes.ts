/** OAuth's addresses, which a client finds by itself once `/mcp` has refused it. They are open to anyone. */
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { Agents, type TokenRefused } from "./Agents.ts";
import { Auth } from "./Auth.ts";

const MAX_BODY = 32 * 1024;

/** The hub's address as the client wrote it. A hub behind a proxy learns from it that it was https. */
const originOf = (request: HttpServerRequest.HttpServerRequest): string => {
  // Cloudflare gives the whole address, Node only the path and the Host header.
  const url = URL.canParse(request.originalUrl) ? new URL(request.originalUrl) : Option.getOrUndefined(HttpServerRequest.toURL(request));
  const isSecure = url?.protocol === "https:" || request.headers["x-forwarded-proto"] === "https";
  return `${isSecure ? "https" : "http"}://${url?.host ?? request.headers["host"] ?? "localhost"}`;
};

const metadataPath = "/.well-known/oauth-protected-resource";

/**
 * For `/mcp`: the key, the hub's own cookie, or an agent's token. Whoever has none of them hears where
 * to ask for one. The token opens nothing else, because every other route has `needsKey`.
 */
export const needsAgent = HttpRouter.middleware(
  Effect.gen(function* () {
    const auth = yield* Auth;
    const agents = yield* Agents;
    return (handler) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const token = /^Bearer (.+)$/i.exec(request.headers["authorization"] ?? "")?.[1];
        if (yield* auth.isRequestAllowed(request)) return yield* handler;
        if (token !== undefined && (yield* Effect.orDie(agents.isToken(token)))) return yield* handler;
        return HttpServerResponse.jsonUnsafe({ error: "signed-out" }, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer ${token === undefined ? "" : 'error="invalid_token", '}resource_metadata="${originOf(request)}${metadataPath}/mcp"`,
          },
        });
      });
  }),
).layer;

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });
const refused = ({ error, message }: TokenRefused) => Effect.succeed(json({ error, error_description: message }, 400));
const broken = () => Effect.succeed(json({ error: "server_error" }, 500));
const unreadable = () => Effect.succeed(json({ error: "invalid_request" }, 400));

/** A sign-in is small. Anyone can send one, so the hub stops reading a big one. */
const readBody = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => request.text).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.fromInputUnsafe(MAX_BODY)),
);
const readForm = Effect.map(readBody, (text) => new URLSearchParams(text));

const Registration = Schema.fromJsonString(Schema.Struct({ client_name: Schema.optional(Schema.String), redirect_uris: Schema.Array(Schema.String) }));

export const layer = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const agents = yield* Agents;
    const withOrigin = (answer: (origin: string) => unknown) => Effect.map(HttpServerRequest.HttpServerRequest, (request) => json(answer(originOf(request))));

    const resource = withOrigin((origin) => ({
      resource: `${origin}/mcp`,
      resource_name: "Hub",
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
    }));
    yield* router.add("GET", `${metadataPath}/mcp`, resource);
    yield* router.add("GET", metadataPath, resource);
    yield* router.add(
      "GET",
      "/.well-known/oauth-authorization-server",
      withOrigin((origin) => ({
        issuer: origin,
        // A page of the hub's own, so that you sign in there as always.
        authorization_endpoint: `${origin}/connect`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
      })),
    );
    // Otherwise the web client would answer with its page, and clients would take that for an answer.
    yield* router.add("GET", "/.well-known/*", json({ error: "not-found" }, 404));

    yield* router.add(
      "POST",
      "/oauth/register",
      Effect.gen(function* () {
        const { client_name: name, redirect_uris: returns } = yield* Schema.decodeEffect(Registration)(yield* readBody);
        const clientId = yield* agents.register({ name, returns });
        return json(
          {
            client_id: clientId,
            client_name: name,
            redirect_uris: returns,
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          },
          201,
        );
      }).pipe(
        Effect.catchTags({
          TokenRefused: refused,
          SchemaError: () => Effect.succeed(json({ error: "invalid_client_metadata", error_description: "redirect_uris is missing or wrong." }, 400)),
          HttpServerError: unreadable,
        }),
      ),
    );
    yield* router.add(
      "POST",
      "/oauth/token",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return json(yield* agents.exchange(yield* readForm, originOf(request)));
      }).pipe(Effect.catchTags({ TokenRefused: refused, SqlError: broken, HttpServerError: unreadable })),
    );
    yield* router.add(
      "POST",
      "/oauth/revoke",
      Effect.gen(function* () {
        // Also for an unknown token: it doesn't work afterwards, and that's all the client asked for.
        yield* agents.revoke((yield* readForm).get("token") ?? "");
        return json({});
      }).pipe(Effect.catchTags({ SqlError: broken, HttpServerError: unreadable })),
    );
  }),
).pipe(Layer.orDie);
