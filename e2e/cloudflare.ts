/**
 * Plays Cloudflare in tests. It takes what the hub uploads the way their API does, and runs the
 * uploaded worker in Miniflare, which is Cloudflare's own runtime. So the hub it puts online is real.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

// Keep it at the version that `wrangler` uses, or two copies get installed.
import { convertV4MiniflareOptions, Miniflare, Response as WorkerResponse } from "miniflare";

const { version: VERSION } = JSON.parse(readFileSync(join(import.meta.dirname, "../apps/desktop/package.json"), "utf8")) as { version: string };

export const TOKEN = "token-with-the-right-permissions";
/** The same, and it may see and use the domains. */
export const DOMAIN_TOKEN = "token-that-also-sees-domains";
/** Every name in it leads to this computer, in Chrome and for Node. */
const ZONE = { id: "zone", name: "localhost" };

interface Metadata {
  readonly main_module: string;
  readonly compatibility_date: string;
  readonly bindings: ReadonlyArray<{ readonly type: string; readonly name: string; readonly class_name?: string; readonly text?: string }>;
  readonly keep_bindings?: ReadonlyArray<string>;
  readonly migrations?: { readonly old_tag?: string; readonly new_tag: string; readonly steps: ReadonlyArray<{ readonly new_sqlite_classes?: ReadonlyArray<string> }> };
  readonly assets: { readonly jwt: string; readonly config: { readonly run_worker_first: ReadonlyArray<string> } };
}
interface Script {
  readonly runtime: Miniflare;
  /** Starts the same worker again, saying that it's another version. */
  readonly pretend: (version: string) => Promise<Miniflare>;
  readonly key: string;
  readonly tag: string | undefined;
  readonly manifest: Record<string, { readonly hash: string }>;
  /** Which addresses run the worker. All others are files. */
  readonly workerFirst: ReadonlyArray<string>;
}

class Refusal extends Error {
  readonly status: number;
  readonly code: number;
  constructor(status: number, code: number, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const toRequest = async (incoming: IncomingMessage, origin: string) => {
  const chunks: Array<Buffer> = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  const { method = "GET" } = incoming;
  return new Request(new URL(incoming.url ?? "/", origin), {
    method,
    headers: incoming.headers as Record<string, string>,
    ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
  });
};

export const playCloudflare = async (storage: string) => {
  const scripts = new Map<string, Script>();
  const files = new Map<string, { readonly bytes: Buffer; readonly type: string }>();
  const sessions = new Map<string, Script["manifest"]>();
  /** Everything it was asked to do, for tests to look at. */
  const log: Array<string> = [];
  const accounts = [{ id: "acc", name: "My account" }];
  const domains = new Map<string, { id: string; hostname: string; service: string }>();
  /** Whether it refuses to let go of a domain. */
  const trouble = { detaching: false };
  let subdomain: string | null = null;
  let origin = "";

  const upload = async (name: string, form: FormData) => {
    const metadata = JSON.parse(String(form.get("metadata"))) as Metadata;
    const before = scripts.get(name);
    const manifest = sessions.get(metadata.assets.jwt);
    if (manifest === undefined) throw new Refusal(400, 10021, "The assets token isn't valid.");
    for (const { hash } of Object.values(manifest)) if (!files.has(hash)) throw new Refusal(400, 10021, "A file is missing.");
    if (metadata.migrations?.old_tag !== undefined && metadata.migrations.old_tag !== before?.tag) throw new Refusal(412, 10079, "Wrong migration tag.");
    if (metadata.migrations !== undefined && metadata.migrations.old_tag === undefined && before?.tag !== undefined) throw new Refusal(412, 10079, "Already migrated.");
    const kept = metadata.keep_bindings?.includes("secret_text") === true ? before?.key : undefined;
    const key = metadata.bindings.find((binding) => binding.type === "secret_text")?.text ?? kept ?? "";
    await before?.runtime.dispose();
    const code = await (form.get(metadata.main_module) as File).text();
    const objects = metadata.bindings.filter((binding) => binding.type === "durable_object_namespace");
    const run = async (contents: string) => {
      const runtime = new Miniflare(
        convertV4MiniflareOptions({
          modules: [{ type: "ESModule", path: metadata.main_module, contents }],
          compatibilityDate: metadata.compatibility_date,
          durableObjects: Object.fromEntries(objects.map((binding) => [binding.name, { className: binding.class_name ?? "", useSQLite: true }])),
          resourcePersistencePath: join(storage, name),
          bindings: { HUB_KEY: key },
          outboundService: () => new WorkerResponse(null, { status: 502 }),
        }),
      );
      await runtime.ready;
      return runtime;
    };
    const pretend = (version: string) => run(code.replaceAll(`"${VERSION}"`, `"${version}"`));
    scripts.set(name, { runtime: await run(code), pretend, key, tag: metadata.migrations?.new_tag ?? before?.tag, manifest, workerFirst: metadata.assets.config.run_worker_first });
  };
  const pretendVersion = async (version: string) => {
    for (const [name, script] of scripts) {
      await script.runtime.dispose();
      scripts.set(name, { ...script, runtime: await script.pretend(version) });
    }
  };

  const answer = async (request: Request, path: string): Promise<unknown> => {
    const token = request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
    log.push(`${request.method} ${path}`);
    if (path === "/accounts/acc/workers/assets/upload") {
      if (!sessions.has(token)) throw new Refusal(401, 10000, "Authentication error");
      for (const [hash, file] of await request.formData()) {
        const { type } = file as File;
        files.set(hash, { bytes: Buffer.from(await (file as File).text(), "base64"), type });
      }
      return { jwt: token };
    }
    if (token !== TOKEN && token !== DOMAIN_TOKEN) throw new Refusal(403, 9109, "Invalid access token");
    if (path === "/zones") return token === DOMAIN_TOKEN ? [ZONE] : [];
    if (path.startsWith("/accounts/acc/workers/domains")) {
      if (token !== DOMAIN_TOKEN) throw new Refusal(403, 10000, "Authentication error");
      if (request.method === "GET") return [...domains.values()];
      if (request.method === "DELETE" && trouble.detaching) throw new Refusal(500, 1, "Something went wrong here");
      if (request.method === "DELETE") return void domains.delete(path.split("/").at(-1) ?? "");
      const { hostname, service, zone_id } = (await request.json()) as { hostname: string; service: string; zone_id: string };
      if (zone_id !== ZONE.id || hostname === "taken.localhost") throw new Refusal(409, 100117, "Hostname already has externally managed DNS records");
      domains.set(`id-${hostname}`, { id: `id-${hostname}`, hostname, service });
      return domains.get(`id-${hostname}`);
    }
    if (path === "/accounts") return accounts;
    if (path === "/accounts/acc/workers/scripts") return [...scripts].map(([id, script]) => ({ id, migration_tag: script.tag }));
    if (path === "/accounts/acc/workers/subdomain") {
      if (request.method === "PUT") ({ subdomain } = (await request.json()) as { subdomain: string });
      if (subdomain === null) throw new Refusal(404, 10007, "You need a workers.dev subdomain.");
      return { subdomain };
    }
    const [, name = "", rest = ""] = /^\/accounts\/acc\/workers\/scripts\/([\w-]+)(.*)$/.exec(path) ?? [];
    if (rest === "/assets-upload-session") {
      const { manifest } = (await request.json()) as { manifest: Script["manifest"] };
      const jwt = `session-${sessions.size}`;
      sessions.set(jwt, manifest);
      const missing = [...new Set(Object.values(manifest).map(({ hash }) => hash))].filter((hash) => !files.has(hash));
      return { jwt, buckets: missing.length === 0 ? [] : [missing.slice(0, 20), missing.slice(20)].filter((bucket) => bucket.length > 0) };
    }
    if (rest === "" && name !== "" && request.method === "PUT") return upload(name, await request.formData());
    if (rest === "/subdomain") return { enabled: true };
    throw new Refusal(404, 7003, "No route for the URI");
  };

  /** The address of the hub, whatever its name: there is one at a time. */
  const visit = async (request: Request, path: string): Promise<Response> => {
    const script = [...scripts.values()].at(-1);
    const host = request.headers.get("host") ?? "";
    const isDomain = host.split(":")[0]?.endsWith(".localhost") === true;
    if (script === undefined || (isDomain && ![...domains.values()].some(({ hostname }) => host.startsWith(`${hostname}:`)))) return new Response("Nothing here", { status: 404 });
    if (script.workerFirst.some((rule) => (rule.endsWith("*") ? path.startsWith(rule.slice(0, -1)) : path === rule))) {
      const headers = Object.fromEntries(request.headers);
      const body = request.method === "GET" ? undefined : Buffer.from(await request.arrayBuffer());
      const response = await script.runtime.dispatchFetch(new URL(path + new URL(request.url).search, `http://${host}`), {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      return new Response(response.status === 204 ? null : await response.arrayBuffer(), { status: response.status, headers: [...response.headers] });
    }
    const file = files.get((script.manifest[path] ?? script.manifest["/index.html"])?.hash ?? "");
    return file === undefined ? new Response(null, { status: 404 }) : new Response(new Uint8Array(file.bytes), { headers: { "content-type": file.type } });
  };

  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const request = await toRequest(incoming, origin);
      const { pathname } = new URL(request.url);
      let response: Response;
      if (pathname.startsWith("/client/v4/")) {
        try {
          response = Response.json({ success: true, errors: [], messages: [], result: (await answer(request, pathname.slice("/client/v4".length))) ?? null });
        } catch (error) {
          const refusal = error instanceof Refusal ? error : new Refusal(500, 1, String(error));
          response = Response.json(
            { success: false, errors: [{ code: refusal.code, message: refusal.message }], messages: [], result: null },
            { status: refusal.status },
          );
        }
      } else {
        response = await visit(request, pathname);
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    })().catch((error: unknown) => outgoing.writeHead(500).end(String(error)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    log,
    accounts,
    domains,
    trouble,
    pretendVersion,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await Promise.all([...scripts.values()].map((script) => script.runtime.dispose()));
    },
  };
};
