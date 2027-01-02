import { homeId, noteVersions, planId } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import type { HubState } from "@hub/domain/state";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as App from "./App.ts";
import * as Home from "./Home.ts";
import * as Handlers from "./Handlers.ts";
import * as ObjectStore from "./ObjectStore.ts";
import { Records } from "./Records.ts";
import { Announcer, Server } from "./Server.ts";

const KEY = "test-key-that-is-long-enough";

interface Answer {
  readonly result?: { readonly isError?: boolean; readonly structuredContent?: unknown; readonly content?: ReadonlyArray<{ readonly text: string }>; readonly tools?: ReadonlyArray<Tool>; readonly instructions?: string };
  readonly error?: { readonly message: string };
}
interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: { readonly type: string };
  readonly annotations: { readonly readOnlyHint: boolean; readonly destructiveHint: boolean };
}
interface Line {
  readonly id: string;
  readonly title: string;
  readonly place: string;
  readonly [field: string]: unknown;
}

/** A hub, and an agent that talks to it over HTTP the way Claude Code and Codex do. */
const makeAgent = Effect.gen(function* () {
  const host = Layer.mergeAll(
    Layer.succeed(Server, { kind: "cloud", deviceId: null, name: Effect.succeed("Test"), accessKey: Redacted.make(KEY) }),
    Layer.succeed(Announcer, { announce: () => Effect.void, hangUp: Effect.void }),
    SqliteClient.layer({ filename: ":memory:" }),
    ObjectStore.layerMemory,
    FetchHttpClient.layer,
  );
  const services = Home.layerItself.pipe(Layer.provideMerge(App.layerServices), Layer.provideMerge(host));
  const memoMap = Layer.makeMemoMapUnsafe();
  const runtime = ManagedRuntime.make(services, { memoMap });
  const routes = App.layerRoutes.pipe(Layer.provide(Handlers.layerNoDevice), Layer.provide(services), Layer.provideMerge(HttpServer.layerServices));
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { memoMap, disableLogger: true });
  yield* Effect.addFinalizer(() => Effect.promise(async () => { await dispose(); await runtime.dispose(); }));

  let session: Record<string, string> = {};
  const send = (method: string, params: unknown, id?: number) =>
    Effect.promise(() =>
      handler(
        new Request("http://hub.test/mcp", {
          method: "POST",
          headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...session },
          body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(id === undefined ? {} : { id }) }),
        }),
      ),
    );
  const ask = (method: string, params: unknown) =>
    Effect.flatMap(send(method, params, 1), (response) => Effect.promise(async () => (await response.json()) as Answer));

  const hello = yield* send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }, 1);
  const welcome = (yield* Effect.promise(() => hello.json())) as Answer;
  session = { "mcp-session-id": hello.headers.get("mcp-session-id") ?? "", "mcp-protocol-version": "2025-11-25" };
  yield* send("notifications/initialized", {});

  const call = (name: string, input: unknown = {}) => ask("tools/call", { name, arguments: input });
  /** What a tool answers when it works. */
  const use = <A = Line>(name: string, input: unknown = {}) =>
    Effect.map(call(name, input), ({ result, error }) => {
      if (result === undefined || result.isError === true) throw new Error(`${name}: ${error?.message ?? result?.content?.[0]?.text}`);
      return result.structuredContent as A;
    });
  /** What it says when it refuses. */
  const refusal = (name: string, input: unknown) =>
    Effect.map(call(name, input), ({ result, error }) => {
      if (result !== undefined) assert.isTrue(result.isError, `${name} should have refused`);
      return error?.message ?? result?.content?.[0]?.text ?? "";
    });
  const records = yield* Effect.promise(() => runtime.runPromise(Records));
  const state = Effect.orDie(records.load(["project", "task", "note", "noteVersion", "label"]));
  /** What the user does in the interface. */
  const act = (rule: (state: HubState, now: number) => Rules.Changes) => Effect.orDie(records.act(["project", "task", "note", "noteVersion", "label"], rule));
  return { welcome, ask, use, refusal, state, act };
});

describe("the hub for agents", () => {
  it.live("introduces itself, and says which tools only read", () =>
    Effect.gen(function* () {
      const agent = yield* makeAgent;
      assert.include(agent.welcome.result?.instructions, "the user keeps the tasks");
      const tools = (yield* agent.ask("tools/list", {})).result?.tools ?? [];
      const names = (wanted: (tool: Tool) => boolean) => tools.filter(wanted).map((tool) => tool.name).sort();
      assert.deepStrictEqual(names((tool) => tool.annotations.readOnlyHint), ["get_document", "get_project", "get_task", "list_projects", "list_tasks", "search"]);
      assert.deepStrictEqual(names((tool) => tool.annotations.destructiveHint), ["delete_task", "update_project", "update_task"]);
      assert.isTrue(tools.every((tool) => tool.inputSchema.type === "object" && tool.description !== ""));
    }).pipe(Effect.scoped),
  );

  it.live("adds a task, works on it and finishes it", () =>
    Effect.gen(function* () {
      const { use, refusal, act } = yield* makeAgent;
      const cave = yield* use("create_project", { name: "Cave game", goal: "One small game" });
      yield* act((_, now) => Rules.createLabel(cave.id, { name: "Demo", color: "mint", date: "2027-02-01" }, now, "demo"));
      const bats = yield* use("create_task", { title: "Bats", project: "cave GAME", details: "Small ones", labels: ["demo"], date: "2027-01-20" });
      assert.deepInclude(bats, { title: "Bats", place: "next", project: "Cave game", labels: ["Demo"], date: "2027-01-20" });
      assert.strictEqual((yield* use("move_task", { id: bats.id, place: "in_progress" })).place, "in_progress");
      assert.deepInclude(yield* use("update_task", { id: bats.id, title: "Big bats", date: null }), { title: "Big bats", place: "in_progress" });
      assert.notProperty(yield* use("get_task", { id: bats.id }), "date");
      assert.deepInclude(yield* use("get_task", { id: bats.id }), { details: "Small ones" });
      yield* use("move_task", { id: bats.id, place: "done" });
      assert.deepStrictEqual(yield* use("list_tasks", { project: "Cave game" }), { tasks: [], more: 0 } as never);
      assert.strictEqual((yield* use<{ tasks: Array<Line> }>("list_tasks", { place: "done" })).tasks[0]?.title, "Big bats");
      const project = yield* use<{ recent: Array<{ what: string }>; labels: Array<unknown>; openTasks: number }>("get_project", { project: cave.id });
      assert.strictEqual(project.recent[0]?.what, "Big bats");
      assert.deepStrictEqual(project.labels, [{ name: "Demo", date: "2027-02-01", done: 1, all: 1 }]);
      assert.include(yield* refusal("create_task", { title: "x", project: "Cave" }), '"Cave game"');
      assert.include(yield* refusal("create_task", { title: "x", project: cave.id, labels: ["Art"] }), 'It has: "Demo"');
      assert.include(yield* refusal("create_project", { name: "cave game" }), cave.id);
    }).pipe(Effect.scoped),
  );

  it.live("knows a task by the short id that the user says", () =>
    Effect.gen(function* () {
      const { use, refusal, act } = yield* makeAgent;
      yield* act((state, now) => Rules.createProject(state, { name: "Cave game", color: "coral" }, now, "cave"));
      const big = yield* use("create_task", { title: "Bats", project: "cave" });
      assert.strictEqual(big["shortId"], "CAV-1");
      const part = yield* use("create_task", { title: "Wings", partOf: "CAV-1" });
      assert.deepInclude(part, { shortId: "CAV-2", partOf: { id: big.id, title: "Bats" } });
      assert.strictEqual((yield* use("get_task", { id: "cav-2" })).id, part.id);
      assert.deepInclude(yield* use("update_task", { id: "CAV-2", title: "Two wings", priority: "high", planned: { from: "2027-01-04", until: "2027-01-05" } }), { id: part.id, title: "Two wings", priority: "high" });
      assert.strictEqual((yield* use("update_document", { id: "plan:CAV-1", append: "Leather" })).id, planId(big.id));
      yield* use("update_task", { id: "CAV-1", details: "Soft leather" });
      assert.strictEqual((yield* use("get_task", { id: big.id }))["details"], "Soft leather");
      const others = yield* Effect.forEach(["a", "b", "c"], (title) => use("create_task", { title, project: "cave" }));
      for (const { id } of others) yield* use("move_task", { id, place: "today" });
      assert.strictEqual((yield* use("move_task", { id: "CAV-2", place: "today", swapWith: "CAV-4" })).place, "today");
      assert.strictEqual((yield* use("get_task", { id: others[1]!.id })).place, "next");
      yield* act((state, now) => Rules.createProject(state, { name: "Tea", color: "mint" }, now, "tea"));
      assert.strictEqual((yield* use("update_task", { id: "CAV-3", project: "Tea" }))["shortId"], "TEA-1");
      assert.strictEqual((yield* use("get_task", { id: "CAV-3" })).id, others[0]!.id);
      const { results } = yield* use<{ results: Array<Line> }>("search", { query: "CAV-5" });
      assert.deepStrictEqual(results.map((item) => [item.title, item["shortId"]]), [["c", "CAV-5"]]);
      assert.deepStrictEqual(yield* use<unknown>("delete_task", { id: "CAV-1" }), { deleted: ["Bats", "Two wings"] });
      assert.include(yield* refusal("get_task", { id: "CAV-99" }), 'no task with the id "CAV-99"');
    }).pipe(Effect.scoped),
  );

  it.live("cancels a task, which is then neither open nor done", () =>
    Effect.gen(function* () {
      const { use } = yield* makeAgent;
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const { id } = yield* use("create_task", { title: "Bats", project });
      assert.strictEqual((yield* use("move_task", { id, place: "canceled" })).place, "canceled");
      const titles = (filter: object) => Effect.map(use<{ tasks: Array<Line> }>("list_tasks", filter), ({ tasks }) => tasks.map((task) => task.title));
      assert.deepStrictEqual(yield* titles({ project }), []);
      assert.deepStrictEqual(yield* titles({ place: "done" }), []);
      assert.deepStrictEqual(yield* titles({ place: "canceled" }), ["Bats"]);
      const canceled = yield* use("get_task", { id });
      assert.property(canceled, "canceledOn");
      assert.notProperty(canceled, "doneOn");
      const done = yield* use("move_task", { id, place: "done" });
      assert.strictEqual(done.place, "done");
      assert.property(yield* use("get_task", { id }), "doneOn");
      assert.strictEqual((yield* use("move_task", { id, place: "next" })).place, "next");
    }).pipe(Effect.scoped),
  );

  it.live("gives a task a priority, and lists a project's tasks the way the user sorted them", () =>
    Effect.gen(function* () {
      const { use, refusal, act } = yield* makeAgent;
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const a = yield* use("create_task", { title: "a", project });
      assert.notProperty(a, "priority");
      assert.deepInclude(yield* use("create_task", { title: "b", project, priority: "high" }), { priority: "high" });
      assert.include(yield* refusal("create_task", { title: "x", project, priority: "huge" }), "priority");
      const titles = Effect.map(use<{ tasks: Array<Line> }>("list_tasks", { project }), ({ tasks }) => tasks.map((task) => task.title));
      assert.deepStrictEqual(yield* titles, ["a", "b"]);
      yield* act(() => Rules.editProject(project, { sort: "priority" }));
      assert.deepStrictEqual(yield* titles, ["b", "a"]);
      assert.deepInclude(yield* use("update_task", { id: a.id, priority: "urgent" }), { priority: "urgent" });
      assert.deepStrictEqual(yield* titles, ["a", "b"]);
      assert.notProperty(yield* use("update_task", { id: a.id, priority: null }), "priority");
    }).pipe(Effect.scoped),
  );

  it.live("plans the days of a task, and those of a big one through its sub-tasks", () =>
    Effect.gen(function* () {
      const { use, refusal } = yield* makeAgent;
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const planned = { from: "2027-01-04", until: "2027-01-08" };
      const big = yield* use("create_task", { title: "big", project, planned });
      assert.deepInclude(big, { planned });
      assert.include(yield* refusal("update_task", { id: big.id, planned: { from: "2027-01-08", until: "2027-01-04" } }), "before from");
      assert.include(yield* refusal("create_task", { title: "x", project, planned: { from: "2027-01-08", until: "2027-02-40" } }), "exist");
      const part = yield* use("create_task", { title: "part", partOf: big.id, planned: { from: "2027-02-01", until: "2027-02-01" } });
      assert.deepInclude(yield* use("get_task", { id: big.id }), { planned: { from: "2027-02-01", until: "2027-02-01" } });
      assert.include(yield* refusal("update_task", { id: big.id, planned: null }), "sub-tasks");
      assert.notProperty(yield* use("update_task", { id: part.id, planned: null }), "planned");
      assert.deepInclude(yield* use("get_task", { id: big.id }), { planned });
    }).pipe(Effect.scoped),
  );

  it.live("leaves it to the user what goes back when Today is full", () =>
    Effect.gen(function* () {
      const { use, refusal } = yield* makeAgent;
      const loose = yield* use("create_task", { title: "Loose" });
      assert.strictEqual(loose.place, "inbox");
      assert.include(yield* refusal("move_task", { id: loose.id, place: "today" }), "Inbox");
      const { id: project } = yield* use("create_project", { name: "Cave" });
      assert.strictEqual((yield* use("update_task", { id: loose.id, project })).place, "next");
      const [a, , , d] = yield* Effect.forEach(["a", "b", "c", "d"], (title) => use("create_task", { title, project }));
      const ids = (yield* use<{ tasks: Array<Line> }>("list_tasks", { project })).tasks.filter((task) => /^[abc]$/.test(task.title)).map((task) => task.id);
      yield* Effect.forEach(ids, (id) => use("move_task", { id, place: "today" }));
      assert.include(yield* refusal("move_task", { id: d?.id, place: "today" }), a?.id ?? "nothing");
      assert.include(yield* refusal("move_task", { id: d?.id, place: "today", swapWith: loose.id }), "Today is full");
      yield* use("move_task", { id: d?.id, place: "today", swapWith: a?.id });
      const { tasks } = yield* use<{ tasks: Array<Line> }>("list_tasks", { place: "today" });
      assert.deepStrictEqual(tasks.map((task) => task.title).sort(), ["b", "c", "d"]);
    }).pipe(Effect.scoped),
  );

  it.live("splits a task into parts, and keeps its plan when the details change", () =>
    Effect.gen(function* () {
      const { use, refusal, state, act } = yield* makeAgent;
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const big = yield* use("create_task", { title: "Second cave", project, details: "Wet" });
      const part = yield* use("create_task", { title: "Water", partOf: big.id });
      assert.include(yield* refusal("create_task", { title: "x", partOf: part.id }), "one level");
      assert.include(yield* refusal("move_task", { id: big.id, place: "today" }), part.id);
      yield* act((current, now) => Rules.savePlan(current, big.id, [], "Wet and cold", "PC", now));
      yield* use("update_task", { id: big.id, details: "Wet, cold and dark" });
      const after = yield* state;
      assert.strictEqual(after.task.get(big.id)?.details, "");
      assert.deepStrictEqual(noteVersions(after, planId(big.id)).map((version) => version.body), ["Wet, cold and dark"]);
      assert.deepInclude(yield* use("get_task", { id: big.id }), { details: "Wet, cold and dark", subTasks: { done: 0, all: 1 } });
      const alone = yield* use("update_task", { id: part.id, partOf: null });
      assert.isUndefined(alone["partOf"]);
      yield* use("update_task", { id: part.id, partOf: big.id });
      assert.deepStrictEqual(yield* use("delete_task", { id: big.id }), { deleted: ["Second cave", "Water"] } as never);
      assert.include(yield* refusal("get_task", { id: part.id }), "bin");
      assert.include(yield* refusal("get_task", { id: "nope" }), "no task");
    }).pipe(Effect.scoped),
  );

  it.live("writes documents, but not over what it hasn't read", () =>
    Effect.gen(function* () {
      const { use, refusal, state, act } = yield* makeAgent;
      interface Doc { readonly id: string; readonly version: string; readonly text: string; readonly pages: ReadonlyArray<Line> }
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const ideas = yield* use<Doc>("create_document", { title: "Ideas", text: "Bats", project });
      const page = yield* use<Doc>("create_document", { title: "Sounds", text: "Drips", inside: ideas.id });
      assert.strictEqual((yield* use<Doc>("get_document", { id: ideas.id })).pages[0]?.id, page.id);
      assert.include(yield* refusal("update_document", { id: ideas.id, text: "Gone" }), "get_document first");
      // The user writes in it while the agent thinks.
      yield* act((_, now) => Rules.saveNote(ideas.id, [ideas.version], "Bats and owls", "PC", now));
      assert.include(yield* refusal("update_document", { id: ideas.id, text: "Bats, twice", version: ideas.version }), "has changed");
      yield* use("update_document", { id: ideas.id, append: "- drips" });
      const now = yield* use<Doc>("get_document", { id: ideas.id });
      assert.strictEqual(now.text, "Bats and owls\n\n- drips");
      yield* use("update_document", { id: ideas.id, text: "New", title: "Better ideas", version: now.version });
      assert.strictEqual(noteVersions(yield* state, ideas.id).length, 1);
      const found = yield* use<{ results: Array<Line & { kind: string }> }>("search", { query: "better" });
      assert.deepInclude(found.results[0], { kind: "document", title: "Better ideas" });

      const home = homeId(project);
      assert.isNull((yield* use<Doc>("get_document", { id: home })).version);
      yield* use("update_document", { id: home, text: "A cave." });
      assert.include(yield* refusal("update_document", { id: home, title: "x" }), "name of its project");
      assert.deepInclude(yield* use("get_project", { project }), { page: { id: home, text: "A cave." } });
    }).pipe(Effect.scoped),
  );

  it.live("writes HTML documents, and keeps them HTML", () =>
    Effect.gen(function* () {
      const { use, refusal, state } = yield* makeAgent;
      interface Doc { readonly id: string; readonly version: string; readonly text: string; readonly format: string }
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const map = yield* use<Doc>("create_document", { title: "Map", format: "html", text: "<h1>Map</h1>", project });
      assert.strictEqual(map.format, "html");
      assert.include(yield* refusal("update_document", { id: map.id, append: "<p>More</p>" }), "HTML page");
      yield* use("update_document", { id: map.id, text: "<h1>Bigger map</h1>", version: map.version });
      assert.deepInclude(yield* use<Doc>("get_document", { id: map.id }), { format: "html", text: "<h1>Bigger map</h1>" });
      assert.strictEqual((yield* state).note.get(map.id)?.format, "html");
      assert.deepStrictEqual((yield* use<{ documents: Array<unknown> }>("get_project", { project })).documents, [{ id: map.id, title: "Map", format: "html" }]);
      assert.strictEqual((yield* use<Doc>("create_document", { title: "Ideas", text: "Bats" })).format, "markdown");
      yield* refusal("create_document", { title: "x", text: "x", format: "pdf" });
    }).pipe(Effect.scoped),
  );

  it.live("links a pull request, and only a real one", () =>
    Effect.gen(function* () {
      const { use, refusal, act } = yield* makeAgent;
      const { id: project } = yield* use("create_project", { name: "Cave" });
      const { id } = yield* use("create_task", { title: "Bats", project });
      const url = "https://github.com/me/cave/pull/42";
      assert.include(yield* refusal("update_task", { id, pullRequest: "https://github.com/me/cave/issues/42" }), "isn't a pull request");
      assert.deepInclude(yield* use("update_task", { id, pullRequest: `${url}/files` }), { pullRequest: { url, state: "open" } });
      assert.notProperty(yield* use("update_task", { id, pullRequest: null }), "pullRequest");
      // T3 Code says which one it is, and would put its own back.
      yield* act((state, now) => [...Rules.handOver(id, "pc", now), ...Rules.linkPullRequest(state, id, { url, repository: "me/cave", number: 42 })]);
      yield* act((state) => { const task = state.task.get(id); return task === undefined ? [] : Rules.updateHandoff(task, { status: "started", threadId: "x" }); });
      assert.include(yield* refusal("update_task", { id, pullRequest: null }), url);
    }).pipe(Effect.scoped),
  );

  it.live("refuses what the hub couldn't store", () =>
    Effect.gen(function* () {
      const { refusal, use } = yield* makeAgent;
      yield* refusal("create_task", { title: " " });
      yield* refusal("create_task", { title: "x", links: ["javascript:alert(1)"] });
      yield* refusal("create_task", { title: "x", date: "tomorrow" });
      assert.deepStrictEqual(yield* use("list_tasks"), { tasks: [], more: 0 } as never);
    }).pipe(Effect.scoped),
  );
});
