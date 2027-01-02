import type { Delta } from "@hub/contracts/model";
import { HubRpcs } from "@hub/contracts/rpc";
import { makeClock } from "@hub/domain/clock";
import { DAY_MS } from "@hub/domain/days";
import { shortIdOf } from "@hub/domain/numbers";
import * as Rules from "@hub/domain/rules";
import { applyDeltas, emptyReplica, emptyState, stamp } from "@hub/domain/state";
import { assert, describe, it } from "@effect/vitest";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { strFromU8, unzipSync } from "fflate";

import * as App from "./App.ts";
import * as Home from "./Home.ts";
import * as Handlers from "./Handlers.ts";
import * as Identity from "./Identity.ts";
import { titleFromHtml } from "./Links.ts";
import * as Maintenance from "./Maintenance.ts";
import * as ObjectStore from "./ObjectStore.ts";
import * as Records from "./Records.ts";
import { Announcer, Server } from "./Server.ts";

const KEY = "test-key-that-is-long-enough";
const NOW = Date.UTC(2026, 11, 30, 12);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const pages = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response("<title>Bats &amp; caves</title>", { headers: { "content-type": "text/html" } }),
      ),
    ),
  ),
);

const host = Layer.mergeAll(
  Layer.succeed(Server, {
    kind: "cloud",
    deviceId: null,
    name: Effect.succeed("Test"),
    accessKey: Redacted.make(KEY),
  }),
  Layer.succeed(Announcer, { announce: () => Effect.void, hangUp: Effect.void }),
  SqliteClient.layer({ filename: ":memory:" }),
  ObjectStore.layerMemory,
  pages,
);
const services = Home.layerItself.pipe(Layer.provideMerge(App.layerServices), Layer.provideMerge(host));

const makeWriter = (node: string) => {
  const clock = makeClock(node);
  return (changes: Rules.Changes, now = NOW): ReadonlyArray<Delta> => stamp(changes, clock, now);
};

const withServices = <A, E, R extends Layer.Success<typeof services>>(effect: Effect.Effect<A, E, R>) =>
  TestClock.setTime(NOW).pipe(Effect.andThen(effect), Effect.provide(services));

describe("records", () => {
  it.effect("gives a client only what it hasn't seen", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const write = makeWriter("pcpc");
        yield* records.push(write(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, NOW, "cave")));
        const first = yield* records.pull({ since: 0, withHistory: false });
        assert.strictEqual(first.records.length, 1);
        yield* records.push(write(Rules.editProject("cave", { goal: "Finish it" })));
        const second = yield* records.pull({ since: first.cursor, withHistory: false });
        assert.strictEqual(second.records[0]?.fields && "goal" in second.records[0].fields ? second.records[0].fields.goal : "", "Finish it");
        const third = yield* records.pull({ since: second.cursor, withHistory: false });
        assert.deepStrictEqual(third, { records: [], cursor: second.cursor, more: false });
      }),
    ),
  );

  it.effect("sends large sets in pages without losing any", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const write = makeWriter("pcpc");
        const ids = Array.from({ length: 1201 }, (_, i) => `task${i}`);
        yield* records.push(ids.flatMap((id) => write(Rules.createTask(emptyState, { title: id }, NOW, id))));
        const seen: Array<string> = [];
        let [cursor, more] = [0, true];
        while (more) {
          const page = yield* records.pull({ since: cursor, withHistory: false });
          seen.push(...page.records.map((record) => record.id));
          ({ cursor, more } = page);
        }
        assert.deepStrictEqual(seen, ids);
      }),
    ),
  );

  it.effect("ignores a change to something that was already emptied from the bin", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        yield* records.push(makeWriter("pcpc")(Rules.editTask("gone", { title: "x" })));
        assert.strictEqual(yield* records.head, 0);
      }),
    ),
  );

  it.effect("refuses a device whose clock is in the wrong year", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const deltas = makeWriter("pcpc")(Rules.capture(emptyState, "x", NOW), NOW + 365 * DAY_MS);
        const error = yield* Effect.flip(records.push(deltas));
        assert.strictEqual(error._tag, "ClockAhead");
      }),
    ),
  );

  it.effect("leaves out replaced note texts, whichever arrives first", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const write = makeWriter("pcpc");
        const created = write(Rules.createNote("cave", "Ideas", "one", "PC", NOW, "note"));
        const first = created[1]!;
        const second = write(Rules.saveNote("note", [first.id], "two", "PC", NOW));
        yield* records.push([...second, ...created]);
        const { records: seen } = yield* records.pull({ since: 0, withHistory: false });
        assert.deepStrictEqual(seen.map((item) => item.id).sort(), ["note", second[0]!.id].sort());
        assert.strictEqual((yield* records.noteHistory("note")).length, 2);
      }),
    ),
  );

  it.effect("knows which rows the cloud still needs", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const [pc, phone] = [makeWriter("pcpc"), makeWriter("phone")];
        yield* records.push(pc(Rules.createTask(emptyState, { title: "a" }, NOW, "a")));
        const page = yield* records.unsynced;
        yield* records.push(pc(Rules.editTask("a", { title: "b" })));
        yield* records.markSynced(page.seqs);
        assert.strictEqual(yield* records.countUnsynced, 1);
        yield* records.markSynced((yield* records.unsynced).seqs);
        yield* records.push(phone(Rules.createTask(emptyState, { title: "p" }, NOW, "p")), { fromCloud: true });
        assert.strictEqual(yield* records.countUnsynced, 0);
      }),
    ),
  );

  it.effect("gives short ids where the sender still sees them, and keeps them", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const [pc, old] = [makeWriter("pcpc"), makeWriter("old")];
        const ids = Effect.map(records.load(["project", "task"]), (state) => Object.fromEntries([...state.task.values()].map((task) => [task.id, shortIdOf(state, task)])));
        const project = (id: string, name: string) => Rules.createProject(emptyState, { name, color: "coral" }, NOW, id);
        const create = (id: string, projectId = "cave") => Rules.createTask(emptyState, { title: id, projectId }, NOW, id);
        const { head } = yield* records.push(pc([...project("cave", "Cave"), ...project("tea", "Tea"), ...create("a"), ...create("b")]));
        const news = yield* records.pull({ since: head, withHistory: false });
        assert.sameMembers(news.records.map((item) => item.id), ["cave", "tea", "a", "b"]);
        assert.deepStrictEqual(yield* ids, { a: "CAV-1", b: "CAV-2" });
        // Nothing to give, so there's nothing more to pull.
        const edited = yield* records.push(pc([...Rules.editTask("a", { title: "A" }), ...Rules.editProject("cave", { goal: "Bats" })]));
        assert.strictEqual(yield* records.head, edited.head);
        // Another hub's project and task, and numbers that a computer gave while it was on its own.
        const numbers = (id: string, number: number) => ({ kind: "task", id, fields: { numbers: [{ projectId: "cave", number }] } }) as const;
        yield* records.push(old([...project("cave2", "Cave"), { kind: "project", id: "cave2", fields: { keys: ["CAV"] } }, ...create("other", "cave2"), ...create("c"), numbers("c", 1), numbers("b", 9)]));
        assert.deepStrictEqual(yield* ids, { a: "CAV-1", b: "CAV-2", c: "CAV-3", other: "CAVE-1" });
        yield* records.push(pc([{ kind: "task", id: "a", fields: { projectId: "tea" } }]));
        assert.strictEqual((yield* ids)["a"], "TEA-1");
        yield* records.push(pc([{ kind: "task", id: "a", fields: { projectId: "cave" } }]));
        assert.strictEqual((yield* ids)["a"], "CAV-1");

        yield* records.setMeta("sync.url", "https://hub.test");
        yield* records.push(pc(create("d")));
        assert.isUndefined((yield* ids)["d"]);
        yield* records.setMeta("sync.url", "");
        yield* records.giveShortIds;
        assert.strictEqual((yield* ids)["d"], "CAV-4");
        // The last one is long gone, and its number isn't used again.
        yield* records.push(pc([{ kind: "task", id: "d", fields: { deletedAt: NOW } }]));
        yield* TestClock.setTime(NOW + 366 * DAY_MS);
        assert.strictEqual(yield* records.collectGarbage({ keepUnsynced: false }), 1);
        yield* records.push(pc(create("e")));
        assert.strictEqual((yield* ids)["e"], "CAV-5");
      }),
    ),
  );

  it.effect("removes texts after 30 days, and remembers for a year what was deleted", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const write = makeWriter("pcpc");
        yield* records.push([
          ...write(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, NOW, "cave")),
          ...write(Rules.createTask(emptyState, { title: "a", projectId: "cave" }, NOW, "a")),
          ...write(Rules.createNote("cave", "n", "text", "PC", NOW, "note")),
          ...write(Rules.createLabel("cave", { name: "Art", color: "gold", date: null }, NOW, "art")),
          ...write(Rules.createTask(emptyState, { title: "stays", noteId: "note" }, NOW, "b")),
          ...write(Rules.editProject("cave", { deletedAt: NOW })),
        ]);
        yield* TestClock.setTime(NOW + 29 * DAY_MS);
        assert.strictEqual(yield* records.collectGarbage({ keepUnsynced: false }), 0);
        yield* TestClock.setTime(NOW + 31 * DAY_MS);
        assert.strictEqual(yield* records.collectGarbage({ keepUnsynced: true }), 0);
        assert.strictEqual(yield* records.collectGarbage({ keepUnsynced: false }), 1);
        const ids = Effect.map(records.pull({ since: 0, withHistory: true }), (page) => page.records.map((item) => item.id).sort());
        assert.deepStrictEqual(yield* ids, ["a", "art", "b", "cave", "note"]);
        yield* TestClock.setTime(NOW + 366 * DAY_MS);
        assert.strictEqual(yield* records.collectGarbage({ keepUnsynced: false }), 4);
        assert.deepStrictEqual(yield* ids, ["b"]);
      }),
    ),
  );

  it.effect("doesn't bring a deleted task back when a computer returns after 45 days", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const [home, laptop] = [makeWriter("home"), makeWriter("laptop")];
        const created = home(Rules.createTask(emptyState, { title: "a" }, NOW, "a"));
        yield* records.push(created);
        yield* records.push(home([{ kind: "task", id: "a", fields: { deletedAt: NOW } }], NOW + 1));
        const later = NOW + 45 * DAY_MS;
        yield* TestClock.setTime(later);
        yield* records.collectGarbage({ keepUnsynced: false });
        // A computer sends the whole record, and here it changed the title while it was away.
        const edited = laptop(Rules.editTask("a", { title: "b" }), later);
        yield* records.push(applyDeltas(applyDeltas(emptyReplica, created), edited).entries.values().map((entry) => ({ kind: "task", id: "a", ...entry }) as Delta).toArray());
        const { task } = yield* records.load(["task"]);
        assert.strictEqual(task.get("a")?.title, "b");
        assert.strictEqual(task.get("a")?.deletedAt, NOW);
        // A browser that starts new hears of it too, because parts of it may still be there.
        assert.strictEqual((yield* records.pull({ since: 0, withHistory: false })).records.length, 1);
        assert.strictEqual((yield* records.pull({ since: 1, withHistory: false })).records.length, 1);
      }),
    ),
  );

  it.effect("keeps what belonged to a deleted project away from a browser that starts new", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const write = makeWriter("pcpc");
        yield* records.push([
          ...write(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, NOW, "cave")),
          ...write(Rules.createTask(emptyState, { title: "Bats", projectId: "cave" }, NOW, "bats")),
          ...write([{ kind: "task", id: "bats", fields: { place: "today" } }]),
          ...write(Rules.createNote("cave", "Ideas", "text", "PC", NOW, "ideas")),
          ...write(Rules.createLabel("cave", { name: "Demo", color: "violet", date: null }, NOW, "demo")),
          ...write([{ kind: "project", id: "cave", fields: { deletedAt: NOW } }, { kind: "label", id: "demo", fields: { deletedAt: NOW } }], NOW + 1),
        ]);
        const later = NOW + 45 * DAY_MS;
        yield* TestClock.setTime(later);
        yield* records.collectGarbage({ keepUnsynced: false });
        const pulled = yield* records.pull({ since: 0, withHistory: false });
        const { state } = applyDeltas(emptyReplica, pulled.records);
        assert.isTrue(state.task.has("bats"));
        assert.deepStrictEqual(Rules.todayTasks(state), []);
        // Nothing belongs to a label, so only a browser with an old copy has to hear of it.
        assert.isFalse(pulled.records.some(({ kind }) => kind === "label"));
        assert.isTrue((yield* records.pull({ since: 0, withHistory: false, withDeleted: true })).records.some(({ kind }) => kind === "label"));
      }),
    ),
  );

  it.effect("has an id once it has data, and lets nobody with another hub's copy in", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const identity = yield* Identity.Identity;
        const maintenance = yield* Maintenance.Maintenance;
        assert.isNull(yield* identity.current);
        yield* identity.check(undefined);
        assert.isNull(yield* identity.current);
        yield* records.push(makeWriter("pcpc")(Rules.createTask(emptyState, { title: "a" }, NOW, "a")));
        const id = yield* identity.current;
        assert.isString(id);
        assert.strictEqual(yield* identity.current, id);
        yield* identity.check(id ?? "");
        yield* identity.check(undefined);
        assert.strictEqual((yield* Effect.flip(identity.check("another"))).message, "Another hub answers at this address now.");

        // A backup from before this became another hub would mix the two.
        const { name } = yield* maintenance.backUp;
        yield* records.startOver({ empty: true, meta: { [Identity.HUB_ID]: "another" } });
        assert.strictEqual((yield* Effect.flip(maintenance.restore(name)))._tag, "OtherHub");
        assert.isFalse(yield* records.hasContent);
        yield* records.startOver({ empty: false, meta: { [Identity.FORMER_IDS]: JSON.stringify([id]) } });
        assert.strictEqual(yield* maintenance.restore(name), 1);
      }),
    ),
  );

  it.effect("replaces nothing that changed since it was set aside, and lets in nobody who can't say what they have", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const identity = yield* Identity.Identity;
        const write = makeWriter("pcpc");
        const task = (id: string) => write(Rules.createTask(emptyState, { title: id }, NOW, id));
        yield* records.push(task("a"));
        const ifHead = yield* records.head;
        yield* records.push(task("b"));
        const meta = { [Identity.HUB_ID]: "another", [Identity.REPLACED]: "1" };
        assert.isFalse(yield* records.startOver({ empty: true, meta, ifHead }));
        assert.strictEqual((yield* records.load(["task"])).task.size, 2);
        assert.isFalse(yield* identity.replaced);
        assert.isTrue(yield* records.startOver({ empty: true, meta, ifHead: yield* records.head }));
        const refused = yield* Effect.flip(records.push(task("c"), { guard: identity.check(undefined) }));
        assert.strictEqual(refused._tag, "OtherHub");
        assert.isFalse(yield* records.hasContent);
        yield* records.push(task("c"), { guard: identity.check("another") });
        assert.isTrue(yield* records.hasContent);
      }),
    ),
  );

  it.effect("takes the id of the first computer that connects to it while it's empty", () =>
    withServices(
      Effect.gen(function* () {
        const identity = yield* Identity.Identity;
        yield* identity.check("first");
        assert.strictEqual(yield* identity.current, "first");
        assert.strictEqual((yield* Effect.flip(identity.check("second")))._tag, "OtherHub");
      }),
    ),
  );
});

describe("backups", () => {
  it.effect("brings back what was there and keeps what came later", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const maintenance = yield* Maintenance.Maintenance;
        const write = makeWriter("pcpc");
        yield* records.push([
          ...write(Rules.createTask(emptyState, { title: "original" }, NOW, "a")),
          ...write(Rules.createTask(emptyState, { title: "waiting", projectId: "cave" }, NOW, "w")),
          ...write(Rules.handOver("w", "pc", NOW)),
          ...write(Rules.createNote("cave", "Ideas", "first text", "PC", NOW, "note")),
          ...write(Rules.createLabel("cave", { name: "Demo", color: "violet", date: "2027-02-14" }, NOW, "demo")),
        ]);
        const backup = yield* maintenance.backUp;
        const state = yield* records.load(["noteVersion"]);
        const version = [...state.noteVersion.keys()];
        yield* records.push([
          ...write(Rules.editTask("a", { title: "changed" })),
          ...write(Rules.saveNote("note", version, "ruined", "PC", NOW)),
          ...write(Rules.complete(emptyState, "w", NOW)),
          ...write(Rules.editLabel("demo", { name: "Party", date: null, deletedAt: NOW })),
          ...write(Rules.createTask(emptyState, { title: "newer" }, NOW, "b")),
        ]);
        yield* maintenance.restore(backup.name);
        const after = yield* records.load(["task", "note", "noteVersion", "label"]);
        assert.strictEqual(after.task.get("a")?.title, "original");
        assert.strictEqual(after.task.get("b")?.title, "newer");
        assert.strictEqual(after.task.get("w")?.place, "next");
        const { name, date, deletedAt } = after.label.get("demo")!;
        assert.deepStrictEqual({ name, date, deletedAt }, { name: "Demo", date: "2027-02-14", deletedAt: null });
        const texts = [...after.noteVersion.values()].filter((item) => !item.superseded).map((item) => item.body);
        assert.deepStrictEqual(texts, ["first text"]);
        const error = yield* Effect.flip(maintenance.restore("../../etc/passwd"));
        assert.strictEqual(error._tag, "BackupUnreadable");
      }),
    ),
  );

  it.effect("runs once a night and skips the backup when nothing changed", () =>
    withServices(
      Effect.gen(function* () {
        const records = yield* Records.Records;
        const maintenance = yield* Maintenance.Maintenance;
        yield* records.push(makeWriter("pcpc")(Rules.createTask(emptyState, { title: "a" }, NOW, "a")));
        yield* maintenance.nightly;
        yield* TestClock.adjust("1 hour");
        yield* maintenance.nightly;
        yield* TestClock.adjust("24 hours");
        yield* maintenance.nightly;
        assert.strictEqual((yield* maintenance.listBackups).length, 1);
      }),
    ),
  );
});

describe("over HTTP", () => {
  const routes = App.layerRoutes.pipe(
    Layer.provide(Handlers.layerNoDevice),
    Layer.provide(services),
    Layer.provideMerge(HttpServer.layerServices),
  );
  const makeServer = Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
    ({ dispose }) => Effect.promise(dispose),
  );
  const at = "http://hub.test";

  it.live("lets in only the key, or its cookie from the hub's own page", () =>
    Effect.gen(function* () {
      const { handler } = yield* makeServer;
      const status = (path: string, init?: RequestInit) =>
        Effect.promise(async () => (await handler(new Request(at + path, init))).status);
      const host = { host: "hub.test" };
      assert.strictEqual(yield* status("/api/health"), 200);
      // The router finds all of these, however they are written.
      const spellings = (path: string) => [path, path.toUpperCase(), `/%${path.charCodeAt(1).toString(16)}${path.slice(2)}`, `/${path}`, `${path}/`, `${path}?x=1`];
      for (const path of ["/api/rpc", "/api/anything-else", ...["/api/export", "/api/files/x", "/api/whoami", "/mcp"].flatMap(spellings)]) {
        assert.strictEqual(yield* status(path), 401, path);
      }
      for (const path of ["/api/rpc", "/mcp"].flatMap(spellings)) {
        assert.strictEqual(yield* status(path, { method: "POST", body: "[]", headers: { "content-type": "application/json" } }), 401, path);
      }
      assert.strictEqual(yield* status("/api/export", { headers: { authorization: "Bearer nope" } }), 401);
      assert.strictEqual(yield* status("/api/export", { headers: { authorization: `Bearer ${KEY}` } }), 200);

      const signIn = (key: string) =>
        Effect.promise(() =>
          handler(
            new Request(`${at}/api/session`, {
              method: "POST",
              body: JSON.stringify({ key }),
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      assert.strictEqual((yield* signIn("wrong")).status, 401);
      const setCookie = (yield* signIn(KEY)).headers.get("set-cookie") ?? "";
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Strict/i);
      const cookie = setCookie.split(";")[0] ?? "";
      assert.strictEqual(yield* status("/api/export", { headers: { ...host, cookie } }), 200);
      const post = (origin: string) =>
        status("/api/rpc", { method: "POST", body: "[]", headers: { ...host, cookie, origin } });
      assert.strictEqual(yield* post("https://evil.test"), 401);
      assert.notStrictEqual(yield* post(at), 401);
    }).pipe(Effect.scoped),
  );

  it.live("signs out everyone but the one who gives it a new key", () =>
    Effect.gen(function* () {
      const database = Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient);
      let hangUps = 0;
      /** Each one is the same hub after another start. */
      const start = (hostKey: string) => {
        const own = Layer.mergeAll(
          Layer.succeed(Server, { kind: "cloud", deviceId: null, name: Effect.succeed("Test"), accessKey: Redacted.make(hostKey) }),
          Layer.succeed(Announcer, { announce: () => Effect.void, hangUp: Effect.sync(() => void (hangUps += 1)) }),
          database,
          ObjectStore.layerMemory,
          pages,
        );
        const routes = App.layerRoutes.pipe(
          Layer.provide(Handlers.layerNoDevice),
          Layer.provide(Home.layerItself.pipe(Layer.provideMerge(App.layerServices), Layer.provideMerge(own))),
          Layer.provideMerge(HttpServer.layerServices),
        );
        return Effect.map(
          Effect.acquireRelease(Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })), ({ dispose }) => Effect.promise(dispose)),
          ({ handler }) =>
            (path: string, headers: Record<string, string>, body?: unknown) =>
              Effect.promise(() =>
                handler(
                  new Request(at + path, {
                    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
                    headers: { host: "hub.test", "content-type": "application/json", ...headers },
                  }),
                ),
              ),
        );
      };
      const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
      const cookieOf = (response: Response) => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const send = yield* start(KEY);
      const before = cookieOf(yield* send("/api/session", {}, { key: KEY }));
      const first = "a".repeat(43);
      assert.strictEqual((yield* send("/api/rotate-key", {}, { key: first })).status, 401);
      assert.strictEqual((yield* send("/api/rotate-key", { cookie: before, origin: "https://evil.test" }, { key: first })).status, 401);
      assert.strictEqual((yield* send("/api/rotate-key", { cookie: before, origin: at }, { key: "short" })).status, 400);
      assert.strictEqual((yield* send("/api/whoami", { cookie: before })).status, 204);

      // Two at the same moment: the first one wins, and the other is signed out like everyone else.
      const both = yield* Effect.all(
        [first, "b".repeat(43)].map((key) => Effect.map(send("/api/rotate-key", { cookie: before, origin: at }, { key }), (response) => ({ key, response }))),
        { concurrency: "unbounded" },
      );
      assert.sameMembers(both.map(({ response }) => response.status), [204, 401]);
      const { key, response } = both.find((one) => one.response.status === 204)!;
      const after = cookieOf(response);
      assert.strictEqual((yield* send("/api/whoami", { cookie: after })).status, 204);
      assert.strictEqual((yield* send("/api/whoami", { cookie: before })).status, 401);
      assert.strictEqual((yield* send("/api/whoami", bearer(KEY))).status, 401);
      assert.strictEqual((yield* send("/api/whoami", bearer(key))).status, 204);
      yield* Effect.sleep("1200 millis");
      assert.strictEqual(hangUps, 1);

      // It counts after a start too, until the host itself gets another one.
      const again = yield* start(KEY);
      assert.strictEqual((yield* again("/api/whoami", { cookie: after })).status, 204);
      assert.strictEqual((yield* again("/api/whoami", bearer(KEY))).status, 401);
      const changed = yield* start("another-key-that-is-long-enough");
      assert.strictEqual((yield* changed("/api/whoami", bearer(key))).status, 401);
      assert.strictEqual((yield* changed("/api/whoami", bearer("another-key-that-is-long-enough"))).status, 204);
    }).pipe(Effect.scoped, Effect.provide(Layer.orDie(SqliteClient.layer({ filename: ":memory:" })))),
  );

  it.live("keeps hubs on other ports of the same host signed in", () =>
    Effect.gen(function* () {
      const { handler } = yield* makeServer;
      const send = (host: string, path: string, { headers, ...init }: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
        Effect.promise(() => handler(new Request(`http://${host}${path}`, { ...init, headers: { host, ...headers } })));
      const signIn = (host: string) =>
        Effect.map(
          send(host, "/api/session", { method: "POST", body: JSON.stringify({ key: KEY }), headers: { "content-type": "application/json" } }),
          (response) => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
        );
      const first = yield* signIn("localhost:5190");
      assert.notStrictEqual(first.split("=")[0], (yield* signIn("localhost:20001")).split("=")[0]);

      // The browser sends every port's cookie, here with one that belongs to another hub.
      const status = (host: string, cookie: string) => Effect.map(send(host, "/api/export", { headers: { cookie } }), (response) => response.status);
      assert.strictEqual(yield* status("localhost:5190", `hub_session=other; hub_session_20001=other; ${first}`), 200);
      assert.strictEqual(yield* status("localhost:20001", first), 401);

      // Cookies from before ports had their own still count, until signing out.
      const old = `hub_session=${first.split("=")[1]}`;
      assert.strictEqual(yield* status("localhost:5190", old), 200);
      const cleared = (yield* send("localhost:5190", "/api/session", { method: "DELETE" })).headers.getSetCookie();
      assert.sameMembers(cleared.map((cookie) => cookie.split(";")[0]), ["hub_session=", "hub_session_5190="]);
    }).pipe(Effect.scoped),
  );

  it.live("syncs a task, names its link, stores pictures and exports", () =>
    Effect.gen(function* () {
      const { handler } = yield* makeServer;
      const cookies = yield* Ref.make(0);
      const web = HttpClient.make((request, url, signal) =>
        Effect.gen(function* () {
          yield* Ref.update(cookies, (count) => count + 1);
          const body = request.body._tag === "Uint8Array" ? new Uint8Array(request.body.body) : null;
          const response = yield* Effect.promise(() =>
            handler(new Request(url, { method: request.method, headers: request.headers, body, signal })),
          );
          return HttpClientResponse.fromWeb(request, response);
        }),
      );
      const client = yield* RpcClient.make(HubRpcs).pipe(
        Effect.provide(
          RpcClient.layerProtocolHttp({
            url: `${at}/api/rpc`,
            transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(KEY)),
          }).pipe(
            Layer.provide(RpcSerialization.layerJson),
            Layer.provide(Layer.succeed(HttpClient.HttpClient, web)),
          ),
        ),
      );
      assert.strictEqual((yield* client.ServerInfo()).kind, "cloud");
      const now = Date.now();
      const write = makeWriter("pcpc");
      const link = "https://example.com/bats";
      yield* client.Push({ records: write(Rules.capture(emptyState, link, now, "a"), now) });
      yield* client.NameLink({ taskId: "a" });
      const pulled = yield* client.Pull({ since: 0, withHistory: false });
      const { state } = applyDeltas(emptyReplica, pulled.records as ReadonlyArray<Delta>);
      assert.strictEqual(state.task.get("a")?.title, "Bats & caves");
      assert.deepStrictEqual(state.task.get("a")?.links, [link]);
      const refused = yield* Effect.flip(client.OpenProject({ projectId: "cave" }));
      assert.strictEqual(refused._tag, "NotOnThisServer");

      const call = (path: string, init: RequestInit = {}) =>
        Effect.promise(() =>
          handler(new Request(at + path, { ...init, headers: { authorization: `Bearer ${KEY}` } })),
        );
      const hash = Buffer.from(yield* Effect.promise(() => crypto.subtle.digest("SHA-256", PNG))).toString("hex");
      const html = new TextEncoder().encode("<script>alert(1)</script>");
      assert.strictEqual((yield* call(`/api/files/${hash}`, { method: "PUT", body: html })).status, 415);
      assert.strictEqual((yield* call(`/api/files/${"0".repeat(64)}`, { method: "PUT", body: PNG })).status, 400);
      assert.strictEqual((yield* call(`/api/files/${hash}`, { method: "PUT", body: PNG })).status, 204);
      const picture = yield* call(`/api/files/${hash}`);
      assert.strictEqual(picture.headers.get("content-type"), "image/png");

      yield* client.Push({
        records: write(
          [
            ...Rules.createProject(emptyState, { name: "Cave", color: "coral" }, now, "cave"),
            ...Rules.createLabel("cave", { name: "Demo", color: "violet", date: null }, now, "demo"),
            ...Rules.createTask(emptyState, { title: "Bat sprite", projectId: "cave", labelIds: ["demo"] }, now, "sprite"),
          ],
          now,
        ),
      });
      const zip = new Uint8Array(yield* Effect.promise(async () => (await call("/api/export").pipe(Effect.runPromise)).arrayBuffer()));
      assert.include(strFromU8(unzipSync(zip)["Inbox.csv"]!), "Bats & caves");
      assert.match(strFromU8(unzipSync(zip)["Cave/Tasks.csv"]!), /^Bat sprite,.*,Demo,,,,CAV-\d+$/m);
    }).pipe(Effect.scoped),
  );

  it("reads titles from pages", () => {
    assert.strictEqual(titleFromHtml("<TITLE lang=en>\n A &#8211; B </TITLE>"), "A – B");
    assert.isUndefined(titleFromHtml("<title> </title>"));
  });
});
