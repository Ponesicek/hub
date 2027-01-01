import { CloudflareAccount, Zone } from "@hub/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** The few calls of Cloudflare's API that put a hub online. `wrangler deploy` makes the same ones. */
export class CloudflareError extends Schema.TaggedError<CloudflareError>()("CloudflareError", {
  /** 0 when Cloudflare didn't answer. */
  status: Schema.Int,
  code: Schema.Int,
  message: Schema.String,
}) {}

/** Tests put a stand-in here. */
export interface Endpoints {
  readonly api: string;
  readonly hubAt: (name: string, subdomain: string) => string;
  /** The address of a name in one of your domains. */
  readonly domainAt: (hostname: string) => string;
}

export const endpoints: Endpoints = {
  api: "https://api.cloudflare.com/client/v4",
  hubAt: (name, subdomain) => `https://${name}.${subdomain}.workers.dev`,
  domainAt: (hostname) => `https://${hostname}`,
};

/** Written by `apps/worker/build.ts`, from the worker's `wrangler.jsonc`. */
const Upload = Schema.fromJsonString(
  Schema.Struct({
    metadata: Schema.StructWithRest(
      Schema.Struct({ main_module: Schema.String, bindings: Schema.Array(Schema.Unknown) }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
    assets: Schema.Unknown,
    migrations: Schema.Array(
      Schema.StructWithRest(Schema.Struct({ tag: Schema.String }), [Schema.Record(Schema.String, Schema.Unknown)]),
    ),
  }),
);

/** What was built with this program and goes to Cloudflare. */
export interface Built {
  readonly worker: string;
  readonly web: string;
}

const Envelope = Schema.Struct({
  success: Schema.Boolean,
  result: Schema.Unknown,
  errors: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Struct({ code: Schema.Int, message: Schema.String })))),
});
const Script = Schema.Struct({ id: Schema.String, migration_tag: Schema.optionalKey(Schema.NullOr(Schema.String)) });
const Subdomain = Schema.Struct({ subdomain: Schema.String });
const Session = Schema.Struct({ jwt: Schema.String, buckets: Schema.Array(Schema.Array(Schema.String)) });
const Uploaded = Schema.Struct({ jwt: Schema.optionalKey(Schema.NullOr(Schema.String)) });

const Domain = Schema.Struct({ id: Schema.String, hostname: Schema.String, service: Schema.optionalKey(Schema.String) });

const NO_SUBDOMAIN = 10007;

const contentTypes: Record<string, string> = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  ico: "image/x-icon",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  wasm: "application/wasm",
  webmanifest: "application/manifest+json",
  woff2: "font/woff2",
};

interface Asset {
  readonly path: string;
  readonly hash: string;
  readonly bytes: Buffer;
  readonly type: string;
}

export const readAssets = (root: string): ReadonlyArray<Asset> =>
  NodeFS.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = NodePath.join(entry.parentPath, entry.name);
      const bytes = NodeFS.readFileSync(file);
      const extension = NodePath.extname(file).slice(1).toLowerCase();
      return {
        path: `/${NodePath.relative(root, file).split(NodePath.sep).join("/")}`,
        // Cloudflare keeps one copy per hash, with its type. It takes 32 characters at most.
        hash: createHash("sha256").update(bytes).update(extension).digest("hex").slice(0, 32),
        bytes,
        type: contentTypes[extension] ?? "application/octet-stream",
      };
    });

export const make = (options: { readonly http: HttpClient.HttpClient; readonly api: string; readonly token: string }) => {
  const call = <S extends Schema.Constraint & { readonly DecodingServices: never }>(
    result: S,
    request: HttpClientRequest.HttpClientRequest,
    token = options.token,
  ): Effect.Effect<S["Type"], CloudflareError> =>
    options.http.execute(request.pipe(HttpClientRequest.prependUrl(options.api), HttpClientRequest.bearerToken(token))).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Envelope))), (body) => ({ body, status: response.status })),
      ),
      Effect.timeout("5 minutes"),
      Effect.mapError(() => new CloudflareError({ status: 0, code: 0, message: "Cloudflare didn't answer." })),
      Effect.flatMap(({ body, status }) => {
        const [error] = body.errors ?? [];
        return body.success
          ? Effect.succeed(body.result)
          : Effect.fail(new CloudflareError({ status, code: error?.code ?? 0, message: error?.message ?? `Status ${status}` }));
      }),
      Effect.retry({
        schedule: Schedule.exponential("1 second"),
        times: 3,
        while: ({ status }) => status === 0 || status === 429 || status >= 500,
      }),
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(result)(value).pipe(
          Effect.mapError(() => new CloudflareError({ status: 200, code: 0, message: "Cloudflare gave an answer the hub doesn't know." })),
        ),
      ),
      Effect.scoped,
    );
  const json = (request: HttpClientRequest.HttpClientRequest, body: unknown) =>
    HttpClientRequest.setBody(request, HttpBody.jsonUnsafe(body));

  const accounts = call(Schema.Array(CloudflareAccount), HttpClientRequest.get("/accounts?per_page=50"));
  const scripts = (account: string) => call(Schema.Array(Script), HttpClientRequest.get(`/accounts/${account}/workers/scripts`));

  /** The part of the address that all Workers of an account share. A new account has none yet. */
  const subdomain = (account: string, whenNone: string) => {
    const path = `/accounts/${account}/workers/subdomain`;
    return call(Subdomain, HttpClientRequest.get(path)).pipe(
      Effect.catchIf(
        (error) => error.code === NO_SUBDOMAIN,
        () => call(Subdomain, json(HttpClientRequest.put(path), { subdomain: whenNone })),
      ),
      Effect.map((found) => found.subdomain),
    );
  };

  /** Uploads what Cloudflare doesn't have yet, and returns what stands for all of it. */
  const uploadAssets = Effect.fnUntraced(function* (account: string, name: string, root: string) {
    const assets = readAssets(root);
    const byHash = new Map(assets.map((asset) => [asset.hash, asset]));
    const manifest = Object.fromEntries(assets.map(({ path, hash, bytes }) => [path, { hash, size: bytes.byteLength }]));
    const session = yield* call(
      Session,
      json(HttpClientRequest.post(`/accounts/${account}/workers/scripts/${name}/assets-upload-session`), { manifest }),
    );
    let { jwt } = session;
    for (const bucket of session.buckets) {
      const form = new FormData();
      for (const hash of bucket) {
        const asset = byHash.get(hash);
        if (asset !== undefined) form.append(hash, new File([asset.bytes.toString("base64")], hash, { type: asset.type }));
      }
      const uploaded = yield* call(
        Uploaded,
        HttpClientRequest.post(`/accounts/${account}/workers/assets/upload?base64=true`).pipe(
          HttpClientRequest.setBody(HttpBody.formData(form)),
        ),
        session.jwt,
      );
      jwt = uploaded.jwt ?? jwt;
    }
    return jwt;
  });

  /** Puts this version online. The key is only for a new hub: later it stays as it is on Cloudflare. */
  const deploy = Effect.fn("Cloudflare.deploy")(function* (account: string, name: string, key: string, built: Built) {
    const { metadata, assets, migrations } = yield* Effect.try(() =>
      NodeFS.readFileSync(NodePath.join(built.worker, "upload.json"), "utf8"),
    ).pipe(Effect.flatMap(Schema.decodeEffect(Upload)), Effect.orDie);
    const existing = (yield* scripts(account)).find(({ id }) => id === name);
    const jwt = yield* uploadAssets(account, name, built.web);

    const tag = existing?.migration_tag ?? undefined;
    const missing = migrations.slice(migrations.findIndex((migration) => migration.tag === tag) + 1);
    const last = missing.at(-1);
    const steps = missing.map((migration) => ({ ...migration, tag: undefined }));
    const form = new FormData();
    form.append(
      "metadata",
      JSON.stringify({
        ...metadata,
        assets: { jwt, config: assets },
        ...(existing === undefined
          ? { bindings: [...metadata.bindings, { type: "secret_text", name: "HUB_KEY", text: key }] }
          : { keep_bindings: ["secret_text"] }),
        ...(last === undefined
          ? {}
          : { migrations: { ...(tag === undefined ? {} : { old_tag: tag }), new_tag: last.tag, steps } }),
      }),
    );
    const main = NodeFS.readFileSync(NodePath.join(built.worker, metadata.main_module));
    form.append(metadata.main_module, new File([main], metadata.main_module, { type: "application/javascript+module" }));
    const script = `/accounts/${account}/workers/scripts/${name}`;
    yield* call(Schema.Unknown, HttpClientRequest.put(script).pipe(HttpClientRequest.setBody(HttpBody.formData(form))));
    yield* call(Schema.Unknown, json(HttpClientRequest.post(`${script}/subdomain`), { enabled: true, previews_enabled: false }));
  });

  const zones = (account: string) => call(Schema.Array(Zone), HttpClientRequest.get(`/zones?account.id=${account}&status=active&per_page=50`));
  const domains = (account: string, hostname: string) =>
    Effect.map(call(Schema.Array(Domain), HttpClientRequest.get(`/accounts/${account}/workers/domains?hostname=${hostname}`)), (found) =>
      found.filter((domain) => domain.hostname === hostname),
    );
  /** Cloudflare makes the DNS record and the certificate. It refuses a name that has a record already, and we don't ask it to replace one. */
  const attach = (account: string, name: string, hostname: string, zone: Zone) =>
    call(
      Schema.Unknown,
      json(HttpClientRequest.put(`/accounts/${account}/workers/domains`), {
        hostname,
        service: name,
        zone_id: zone.id,
        zone_name: zone.name,
        enabled: true,
        previews_enabled: false,
      }),
    );
  const detach = (account: string, id: string) => call(Schema.Unknown, HttpClientRequest.delete(`/accounts/${account}/workers/domains/${id}`));

  return { accounts, scripts, subdomain, deploy, zones, domains, attach, detach };
};
