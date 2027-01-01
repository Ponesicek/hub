import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { Agents } from "./Agents.ts";
import * as App from "./App.ts";
import { Auth } from "./Auth.ts";
import * as Handlers from "./Handlers.ts";
import * as Home from "./Home.ts";
import * as ObjectStore from "./ObjectStore.ts";
import { Announcer, Server } from "./Server.ts";

const KEY = "test-key-that-is-long-enough";
const ORIGIN = "https://hub.test";
const CALLBACK = "https://executor.test/callback";
const VERIFIER = "a-verifier-that-only-the-client-knows-0123456789";
const MINUTE = 60_000;

const hostWith = (key: string, database: Layer.Layer<SqlClient.SqlClient>) =>
  Home.layerItself.pipe(
    Layer.provideMerge(App.layerServices),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(Server, { kind: "cloud", deviceId: null, name: Effect.succeed("Test"), accessKey: Redacted.make(key) }),
        Layer.succeed(Announcer, { announce: () => Effect.void, hangUp: Effect.void }),
        database,
        ObjectStore.layerMemory,
        FetchHttpClient.layer,
      ),
    ),
  );
const services = hostWith(KEY, Layer.orDie(SqliteClient.layer({ filename: ":memory:" })));
const withServices = <A, E, R extends Layer.Success<typeof services>>(effect: Effect.Effect<A, E, R>) =>
  TestClock.setTime(Date.UTC(2027, 0, 1)).pipe(Effect.andThen(effect), Effect.provide(services));

const challengeOf = (verifier: string) =>
  Effect.promise(async () => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url"));

const question = (clientId: string, changed: Record<string, string> = {}) =>
  Effect.map(challengeOf(VERIFIER), (challenge) => ({
    origin: ORIGIN,
    query: String(new URLSearchParams({ client_id: clientId, redirect_uri: CALLBACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "x y", resource: `${ORIGIN}/mcp`, ...changed })),
  }));

const codeForm = (clientId: string, code: string, changed: Record<string, string> = {}) =>
  new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: VERIFIER, redirect_uri: CALLBACK, ...changed });
const renewForm = (clientId: string, token: string) => new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: token });

/** A client up to where you said yes. */
const allowed = Effect.gen(function* () {
  const agents = yield* Agents;
  const clientId = yield* agents.register({ name: "Executor", returns: [CALLBACK] });
  const url = new URL(yield* agents.allow(yield* question(clientId)));
  return { agents, clientId, url, code: url.searchParams.get("code") ?? "" };
});

describe("letting an agent in", () => {
  it.effect("gives it tokens once you said yes, and renews them", () =>
    withServices(
      Effect.gen(function* () {
        const { agents, clientId, url, code } = yield* allowed;
        assert.strictEqual(url.origin + url.pathname, CALLBACK);
        assert.strictEqual(url.searchParams.get("state"), "x y");
        assert.strictEqual(url.searchParams.get("iss"), ORIGIN);
        assert.deepStrictEqual(yield* agents.list, []);
        const first = yield* agents.exchange(codeForm(clientId, code), ORIGIN);
        assert.isTrue(yield* agents.isToken(first.access_token));
        assert.isFalse(yield* agents.isToken(first.refresh_token));
        assert.isFalse(yield* agents.isToken(`${first.access_token.slice(0, -1)}${first.access_token.endsWith("A") ? "B" : "A"}`));
        const [agent] = yield* agents.list;
        assert.deepInclude(agent, { name: "Executor", place: "executor.test" });

        yield* TestClock.adjust("61 minutes");
        assert.isFalse(yield* agents.isToken(first.access_token));
        const second = yield* agents.exchange(renewForm(clientId, first.refresh_token), ORIGIN);
        assert.isTrue(yield* agents.isToken(second.access_token));
        yield* agents.remove(agent?.id ?? "");
        assert.isFalse(yield* agents.isToken(second.access_token));
        assert.strictEqual((yield* Effect.flip(agents.exchange(renewForm(clientId, second.refresh_token), ORIGIN)))._tag, "TokenRefused");
      }),
    ),
  );

  it.effect("takes a code once, soon, and only from the client that asked", () =>
    withServices(
      Effect.gen(function* () {
        const wrong: ReadonlyArray<Record<string, string>> = [{ code_verifier: "stolen" }, { client_id: "someone-else" }, { redirect_uri: "https://evil.test/" }];
        for (const changed of wrong) {
          const { agents, clientId, code } = yield* allowed;
          const refused = yield* Effect.flip(agents.exchange(codeForm(clientId, code, changed), ORIGIN));
          assert.deepInclude(refused, { _tag: "TokenRefused", error: "invalid_grant" });
          // It's used up, also for the right client.
          yield* Effect.flip(agents.exchange(codeForm(clientId, code), ORIGIN));
        }
        const late = yield* allowed;
        yield* TestClock.adjust("6 minutes");
        yield* Effect.flip(late.agents.exchange(codeForm(late.clientId, late.code), ORIGIN));

        const { agents, clientId, code } = yield* allowed;
        const tokens = yield* agents.exchange(codeForm(clientId, code), ORIGIN);
        yield* Effect.flip(agents.exchange(codeForm(clientId, code), ORIGIN));
        assert.isFalse(yield* agents.isToken(tokens.access_token), "a code that came twice ends the access it gave");
      }),
    ),
  );

  it.effect("forgives a renewal that got lost, and not a token from long ago", () =>
    withServices(
      Effect.gen(function* () {
        const { agents, clientId, code } = yield* allowed;
        const first = yield* agents.exchange(codeForm(clientId, code), ORIGIN);
        yield* agents.exchange(renewForm(clientId, first.refresh_token), ORIGIN);
        yield* TestClock.adjust(30_000);
        const again = yield* agents.exchange(renewForm(clientId, first.refresh_token), ORIGIN);
        assert.isTrue(yield* agents.isToken(again.access_token));
        yield* TestClock.adjust(2 * MINUTE);
        yield* Effect.flip(agents.exchange(renewForm(clientId, first.refresh_token), ORIGIN));
        assert.isFalse(yield* agents.isToken(again.access_token));
      }),
    ),
  );

  it.effect("never sends an answer to an address it can't trust", () =>
    withServices(
      Effect.gen(function* () {
        const agents = yield* Agents;
        for (const bad of ["javascript://x/%0aalert(1)", "data:text/html,x", "http://executor.test/callback", "https://me@executor.test/", "https://executor.test/#x", "nonsense", ""]) {
          assert.strictEqual((yield* Effect.flip(agents.register({ name: "x", returns: [bad] }))).error, "invalid_redirect_uri", bad);
          // An id that someone made themselves gets no further.
          const forged = Buffer.from(JSON.stringify({ name: "x", returns: [bad] })).toString("base64url");
          assert.include((yield* Effect.flip(agents.allow(yield* question(forged, { redirect_uri: bad })))).message, "doesn't know this agent");
        }
        const clientId = yield* agents.register({ name: "  Cursor\n\u202e ", returns: [CALLBACK, "http://127.0.0.1:1234/cb", "cursor://anysphere.cursor-mcp/oauth/callback"] });
        const wrong: ReadonlyArray<Record<string, string>> = [
          { redirect_uri: "https://evil.test/callback" },
          { redirect_uri: `${CALLBACK}/more` },
          { redirect_uri: "http://127.0.0.1:1234/other" },
          { resource: "https://other.test/mcp" },
          { code_challenge_method: "plain" },
          { response_type: "token" },
        ];
        for (const changed of wrong) assert.strictEqual((yield* Effect.flip(agents.allow(yield* question(clientId, changed))))._tag, "AgentProblem");
        assert.deepInclude(yield* agents.describe(yield* question(clientId)), { name: "Cursor", place: "executor.test" });
        const local = yield* agents.allow(yield* question(clientId, { redirect_uri: "http://127.0.0.1:9999/cb" }));
        assert.match(local, /^http:\/\/127\.0\.0\.1:9999\/cb\?code=/);
        assert.match(yield* agents.allow(yield* question(clientId, { redirect_uri: "cursor://anysphere.cursor-mcp/oauth/callback" })), /^cursor:\/\/anysphere/);
      }),
    ),
  );

  it.effect("ends with the key it began with", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2027, 0, 1));
      const sql = yield* SqlClient.SqlClient;
      const database = Layer.succeed(SqlClient.SqlClient, sql);
      const tokens = yield* Effect.gen(function* () {
        const { agents, clientId, code } = yield* allowed;
        return yield* agents.exchange(codeForm(clientId, code), ORIGIN);
      }).pipe(Effect.provide(hostWith(KEY, database)));
      const check = Effect.gen(function* () {
        const agents = yield* Agents;
        return [yield* agents.isToken(tokens.access_token), (yield* agents.list).length] as const;
      });
      assert.deepStrictEqual(yield* check.pipe(Effect.provide(hostWith(KEY, database))), [true, 1]);
      assert.deepStrictEqual(yield* check.pipe(Effect.provide(hostWith("another-key-that-is-long-enough", database))), [false, 0]);
    }).pipe(Effect.provide(Layer.orDie(SqliteClient.layer({ filename: ":memory:" })))),
  );

  it.effect("ends when the hub gets a new key while it runs", () =>
    withServices(
      Effect.gen(function* () {
        const { agents, clientId, code } = yield* allowed;
        const tokens = yield* agents.exchange(codeForm(clientId, code), ORIGIN);
        yield* (yield* Auth).replaceKey("another-key-that-is-long-enough");
        assert.isFalse(yield* agents.isToken(tokens.access_token));
        yield* agents.forgetOld;
        assert.deepStrictEqual(yield* agents.list, []);
      }),
    ),
  );

  it.live("shows a refused client the way, over HTTP", () =>
    Effect.gen(function* () {
      const routes = App.layerRoutes.pipe(Layer.provide(Handlers.layerNoDevice), Layer.provide(services), Layer.provideMerge(HttpServer.layerServices));
      const { handler } = yield* Effect.acquireRelease(Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })), ({ dispose }) => Effect.promise(dispose));
      const send = (path: string, init?: RequestInit) => Effect.promise(() => handler(new Request(ORIGIN + path, init)));
      const json = (response: Response) => Effect.promise(async () => (await response.json()) as Record<string, unknown>);

      const refused = yield* send("/mcp", { method: "POST" });
      assert.strictEqual(refused.status, 401);
      const way = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate") ?? "")?.[1] ?? "";
      assert.strictEqual(way, `${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
      assert.deepInclude(yield* json(yield* send(new URL(way).pathname)), { resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
      assert.deepInclude(yield* json(yield* send("/.well-known/oauth-authorization-server")), { issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/connect` });
      assert.strictEqual((yield* send("/.well-known/openid-configuration")).status, 404);

      const body = (text: string, type = "application/json"): RequestInit => ({ method: "POST", body: text, headers: { "content-type": type } });
      const registered = yield* send("/oauth/register", body(JSON.stringify({ client_name: "x", redirect_uris: [CALLBACK] })));
      assert.strictEqual(registered.status, 201);
      assert.deepInclude(yield* json(registered), { token_endpoint_auth_method: "none", redirect_uris: [CALLBACK] });
      assert.strictEqual((yield* send("/oauth/register", body("{"))).status, 400);
      assert.strictEqual((yield* send("/oauth/register", body(JSON.stringify({ client_name: "x".repeat(100_000), redirect_uris: [CALLBACK] })))).status, 400);
      const unknown = yield* send("/oauth/token", body("grant_type=authorization_code&code=x", "application/x-www-form-urlencoded"));
      assert.strictEqual(unknown.status, 400);
      assert.deepInclude(yield* json(unknown), { error: "invalid_grant" });
      // Saying yes is for whoever has the key.
      assert.strictEqual((yield* send("/api/rpc", body(JSON.stringify([{ _tag: "Request", id: "1", tag: "AllowAgent", payload: { origin: ORIGIN, query: "" }, headers: [] }])))).status, 401);
    }).pipe(Effect.scoped),
  );
});
