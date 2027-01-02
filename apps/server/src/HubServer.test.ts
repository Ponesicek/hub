import type { Delta } from "@hub/contracts/model";
import { HubRpcs } from "@hub/contracts/rpc";
import { makeClock } from "@hub/domain/clock";
import { currentVersions } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { applyDeltas, emptyReplica, emptyState, stamp, type HubState } from "@hub/domain/state";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

import { nameFor, unitFor } from "./Background.ts";
import * as Endpoint from "./Endpoint.ts";
import { parseLog, webAddress } from "./Git.ts";
import * as HubServer from "./HubServer.ts";
import { commandFor, splitCommand } from "./Programs.ts";
import { privateAddresses } from "./Doors.ts";
import { parseAddress } from "./Sync.ts";
import { mainPullRequest } from "./T3Code.ts";

const temporaryFolder = Effect.acquireRelease(
  Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hub-test-"))),
  (folder) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })),
);

/** A real hub on its own folder and port, with a client signed in to it. */
const makeHub = (name: string, github = "no-gh-in-tests", tailscale = "no-tailscale-in-tests", t3Home = "/no/t3/in/tests") =>
  Effect.gen(function* () {
    const directory = yield* temporaryFolder;
    yield* Layer.build(
      HubServer.layer({ directory, host: "127.0.0.1", port: 0, webRoot: null, github, tailscale, t3Home }).pipe(Layer.provide(NodeServices.layer)),
    );
    const read = (file: string) => JSON.parse(NodeFS.readFileSync(NodePath.join(directory, file), "utf8"));
    const { accessKey, deviceId } = read("identity.json") as { accessKey: string; deviceId: string };
    const url = `http://127.0.0.1:${(read("running.json") as { port: number }).port}`;
    const client = yield* RpcClient.make(HubRpcs).pipe(
      Effect.provide(
        RpcClient.layerProtocolHttp({
          url: `${url}/api/rpc`,
          transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(accessKey)),
        }).pipe(Layer.provide(RpcSerialization.layerJson), Layer.provide(FetchHttpClient.layer)),
      ),
    );
    const clock = makeClock(name);
    const state = Effect.gen(function* () {
      const { records } = yield* client.Pull({ since: 0, withHistory: false });
      for (const record of records) for (const at of Object.values(record.clocks)) clock.observe(at);
      return applyDeltas(emptyReplica, records as ReadonlyArray<Delta>).state;
    });
    const act = (changes: Rules.Changes) => client.Push({ records: stamp(changes, clock, Date.now()) });
    /** Waits until the background work has led to what we expect. */
    const until = (what: string, test: (current: HubState) => boolean) =>
      state.pipe(
        Effect.filterOrFail(test, () => new Error(`${name} never got: ${what}`)),
        Effect.retry(Schedule.spaced("50 millis")),
        Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.die(new Error(`${name} never got: ${what}`)) }),
      );
    const file = (hash: string, init: RequestInit = {}) =>
      Effect.promise(() =>
        fetch(`${url}/api/files/${hash}`, { ...init, headers: { authorization: `Bearer ${accessKey}` } }),
      );
    return { directory, deviceId, accessKey, url, client, state, act, until, file };
  });

/** Stands in for GitHub's program: knows the states in a file, and writes down what it was asked. */
const fakeGh = (folder: string) => {
  const script = NodePath.join(folder, "gh.mjs");
  const file = NodePath.join(folder, "gh.json");
  const log = NodePath.join(folder, "gh.log");
  NodeFS.writeFileSync(
    script,
    `import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
if (args[0] === "api") { console.log("me"); process.exit(0); }
const state = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"))[args[2]];
if (state === undefined) { console.error("GraphQL: Could not resolve to a PullRequest"); process.exit(1); }
console.log(state);
`,
  );
  return {
    command: `"${process.execPath}" "${script}"`,
    states: (states: Record<string, string>) => NodeFS.writeFileSync(file, JSON.stringify(states)),
    asked: () => NodeFS.readFileSync(log, "utf8"),
  };
};

/** Stands in for Tailscale: keeps what it serves in a file, and can refuse like the real one. */
const fakeTailscale = (folder: string) => {
  const script = NodePath.join(folder, "tailscale.mjs");
  const file = NodePath.join(folder, "tailscale.json");
  const write = (state: { served: Record<string, unknown>; refuses?: string; certificates?: boolean }) => NodeFS.writeFileSync(file, JSON.stringify(state));
  write({ served: {} });
  NodeFS.writeFileSync(
    script,
    `import fs from "node:fs";
const state = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "status") console.log(JSON.stringify({ BackendState: "Running", Self: { DNSName: "pc.tail.ts.net." }, CertDomains: state.certificates === false ? null : ["pc.tail.ts.net"] }));
else if (args[1] === "status") console.log(JSON.stringify({ TCP: Object.fromEntries(Object.keys(state.served).map((port) => [port, { HTTPS: true }])), Web: Object.fromEntries(Object.entries(state.served).map(([port, Proxy]) => ["pc.tail.ts.net:" + port, { Handlers: { "/": { Proxy } } }])) }));
else if (state.refuses) { console.error(state.refuses); process.exit(1); }
else {
  const port = args.find((arg) => arg.startsWith("--https=")).slice(8);
  if (args.at(-1) === "off") delete state.served[port]; else state.served[port] = args.at(-1);
  fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(state));
}
`,
  );
  return { command: `"${process.execPath}" "${script}"`, write, served: () => (JSON.parse(NodeFS.readFileSync(file, "utf8")) as { served: Record<string, string> }).served };
};

/** Stands in for T3 Code: keeps its threads and messages in a file, and knows only added folders. */
const fakeT3 = (folder: string, needsModel = false) => {
  const script = NodePath.join(folder, "t3.mjs");
  NodeFS.writeFileSync(
    script,
    `import fs from "node:fs";
const file = ${JSON.stringify(NodePath.join(folder, "t3.json"))};
const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { projects: [], threads: [] };
const save = () => fs.writeFileSync(file, JSON.stringify(db));
const [a, b] = process.argv.slice(2);
if (a === "project") { db.projects.push(process.cwd()); save(); process.exit(0); }
if (!db.projects.includes(process.cwd())) {
  console.error("No T3 Code project matches '.'. Pass a project id or a path inside a project.");
  process.exit(1);
}
if (b === "start") {
  const model = process.argv.indexOf("--model");
  if (${needsModel} && model === -1) {
    console.error("Pass modelSelection: the project has no default model.");
    process.exit(1);
  }
  const threadId = "thread-" + (db.threads.length + 1);
  db.threads.push({ threadId, link: "https://app.t3.codes/threads/x/" + threadId, message: fs.readFileSync(0, "utf8"), model: process.argv[model + 1], args: process.argv.slice(4), pullRequests: [] });
  save();
  console.log(JSON.stringify({ threadId, projectId: "p", runId: "r" }));
} else console.log(JSON.stringify(db.threads));
`,
  );
  return {
    command: `"${process.execPath}" "${script}"`,
    threads: () =>
      (JSON.parse(NodeFS.readFileSync(NodePath.join(folder, "t3.json"), "utf8")) as { threads: Array<{ message: string; model: string; args: Array<string> }> })
        .threads,
  };
};

/** Passes everything on to a hub, and writes down what was asked. */
const countRequests = (to: string, asked: Array<string>, { asHost, keys = [] }: { asHost?: string; keys?: Array<string> } = {}) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const { port } = new URL(to);
      const server = NodeHttp.createServer((request, response) => {
        asked.push(`${request.method} ${request.url}`);
        if (request.headers.authorization !== undefined) keys.push(request.headers.authorization);
        request.pipe(
          NodeHttp.request({ host: "127.0.0.1", port, method: request.method, path: request.url, headers: { ...request.headers, ...(asHost === undefined ? {} : { host: asHost }) } }, (answer) => {
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          }),
        );
      });
      server.on("upgrade", (request, socket) => {
        const onward = NodeNet.connect(Number(port), "127.0.0.1", () => {
          const headers = Object.entries(request.headers).map(([name, value]) => `${name}: ${String(value)}`);
          onward.write(`GET ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
          socket.pipe(onward).pipe(socket);
        });
        for (const [one, other] of [[socket, onward], [onward, socket]] as const) one.on("error", () => other.destroy()).on("close", () => other.destroy());
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  ).pipe(Effect.map((server) => `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`));

type Trouble = "refuses" | "loses the answer" | undefined;
/** Passes everything on to a hub, except for what it has trouble with. */
const troubled = (to: string, troubleWith: (path: string, body: Buffer) => Trouble) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const { port } = new URL(to);
      const server = NodeHttp.createServer((request, response) => {
        const chunks: Array<Buffer> = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = Buffer.concat(chunks);
          const trouble = troubleWith(request.url ?? "", body);
          if (trouble === "refuses") return response.writeHead(503).end();
          NodeHttp.request({ host: "127.0.0.1", port, method: request.method, path: request.url, headers: request.headers }, (answer) => {
            if (trouble === "loses the answer") return void answer.resume().on("end", () => response.destroy());
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          }).end(body);
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  ).pipe(Effect.map((server) => `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("a hub on a computer", () => {
  it.live(
    "syncs two computers through a third, with pictures and a note edited on both",
    () =>
      Effect.gen(function* () {
        const [pc, laptop, cloud] = yield* Effect.all([makeHub("pcpc"), makeHub("laptop"), makeHub("cloud")]);
        yield* pc.act(Rules.createProject(emptyState, { name: "Cave game", color: "coral" }, Date.now(), "cave"));
        yield* pc.act(Rules.createNote("cave", "Ideas", "start", "PC", Date.now(), "note"));

        const refused = yield* Effect.flip(pc.client.ConnectSync({ url: cloud.url, key: "nope" }));
        assert.strictEqual(refused._tag === "DeviceProblem" ? refused.reason : "", "wrong-key");
        yield* pc.client.ConnectSync({ url: cloud.url, key: cloud.accessKey });
        yield* laptop.client.ConnectSync({ url: cloud.url, key: cloud.accessKey });
        yield* laptop.until("the project", (state) => state.project.has("cave") && state.note.has("note"));

        const hash = Buffer.from(yield* Effect.promise(() => crypto.subtle.digest("SHA-256", PNG))).toString("hex");
        assert.strictEqual((yield* laptop.file(hash, { method: "PUT", body: PNG })).status, 204);
        yield* laptop.act([
          ...Rules.createTask(emptyState, { title: "Bats", projectId: "cave" }, Date.now(), "bats"),
          {
            kind: "attachment",
            id: "picture",
            fields: { taskId: "bats", hash, name: "x.png", mime: "image/png", size: 11, createdAt: 1, deletedAt: null },
          },
        ]);
        yield* pc.until("the task", (state) => state.task.has("bats") && state.attachment.has("picture"));
        yield* pc.file(hash).pipe(
          Effect.filterOrFail((response) => response.status === 200),
          Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 }),
        );

        // Both edit the same text before hearing of each other.
        yield* pc.client.DisconnectSync();
        const texts = (state: HubState) => currentVersions(state.noteVersion.values()).map((version) => version.body);
        const parents = [...(yield* pc.state).noteVersion.keys()];
        yield* pc.act(Rules.saveNote("note", parents, "from the PC", "PC", Date.now()));
        yield* laptop.act(Rules.saveNote("note", parents, "from the laptop", "Laptop", Date.now()));
        yield* pc.client.ConnectSync({ url: cloud.url, key: cloud.accessKey });
        for (const hub of [pc, laptop]) {
          const state = yield* hub.until("both texts", (current) => texts(current).length === 2);
          assert.deepStrictEqual([...texts(state)].sort(), ["from the PC", "from the laptop"]);
        }
        yield* pc.client.GetSyncStatus().pipe(
          Effect.filterOrFail((status) => status.state === "synced" && status.waiting === 0),
          Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 }),
        );
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "hands a task to T3 Code once, adding the folder there if it's new",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeHub("pcpc");
        const folder = yield* temporaryFolder;
        const t3 = fakeT3(folder);
        yield* hub.client.SaveDeviceSettings({ name: "PC", editorCommand: "true", t3Command: t3.command, t3Model: "" });
        yield* hub.act(
          Rules.createProject(emptyState, { name: "Cave", color: "coral", asksForPullRequest: true }, Date.now(), "cave"),
        );
        yield* hub.act(Rules.createTask(emptyState, { title: "Bats", details: 'say "hi" & <go>\n%PATH%', projectId: "cave" }, Date.now(), "bats"));

        yield* hub.act(Rules.handOver("bats", hub.deviceId, Date.now()));
        const failed = yield* hub.until("a reason", (state) => state.task.get("bats")?.handoff?.status === "failed");
        assert.include(failed.task.get("bats")?.handoff?.problem, "no code folder");

        yield* hub.act(Rules.chooseFolder("cave", hub.deviceId, folder, Date.now()));
        yield* hub.act(Rules.handOver("bats", hub.deviceId, Date.now()));
        const started = yield* hub.until("a thread", (state) => state.task.get("bats")?.handoff?.threadUrl != null);
        assert.strictEqual(started.task.get("bats")?.handoff?.threadId, "thread-1");
        // Later changes wake the worker again and must not start a second thread.
        yield* hub.act(Rules.editTask("bats", { details: "changed" }));
        yield* Effect.sleep("400 millis");
        assert.deepStrictEqual(t3.threads().map((thread) => thread.message), [
          'Bats\n\nsay "hi" & <go>\n%PATH%\n\nThis task was sent from Hub, the app where I keep the tasks and documents for my projects. It\'s part of the project "Cave".\n\nWhen you\'re finished, open a pull request.',
        ]);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "gives folders to their projects, and takes over those of T3 Code once",
    () =>
      Effect.gen(function* () {
        const root = yield* temporaryFolder;
        const folder = (name: string, origin?: string) => {
          const path = NodePath.join(root, name);
          NodeFS.mkdirSync(path, { recursive: true });
          if (origin !== undefined) {
            NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: path });
            NodeChildProcess.execFileSync("git", ["remote", "add", "origin", origin], { cwd: path });
          }
          return path;
        };
        const t3Home = folder("t3");
        const database = new DatabaseSync(NodePath.join(folder("t3/userdata"), "statev2.sqlite"));
        database.exec("CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, deleted_at TEXT, archived_at TEXT)");
        const inT3 = (id: string, path: string, deletedAt: string | null = null) =>
          database.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, NULL)").run(id, NodePath.basename(path), path, deletedAt);
        yield* Effect.addFinalizer(() => Effect.sync(() => database.close()));

        const hub = yield* makeHub("pcpc", undefined, undefined, t3Home);
        yield* hub.act(Rules.createProject(emptyState, { name: "Cave game", color: "coral", repoUrl: "https://github.com/me/caves" }, Date.now(), "cave"));
        const names = Effect.map(hub.state, (state) => [...state.project.values()].filter((item) => item.deletedAt === null).map((item) => item.name).sort());

        const missing = yield* Effect.flip(hub.client.AddFolder({ path: NodePath.join(root, "nothing") }));
        assert.strictEqual(missing._tag === "DeviceProblem" ? missing.reason : "", "folder-missing");
        assert.deepStrictEqual(yield* hub.client.AddFolder({ path: folder("tools") }), { name: "tools", outcome: "added" });

        inT3("1", folder("caves", "git@github.com:me/caves.git"));
        inT3("2", folder("site"));
        inT3("3", folder("old"), "2027-01-01");
        inT3("4", folder("t3/scratch"));
        inT3("5", NodePath.join(root, "gone"));
        inT3("6", NodeOS.homedir());
        inT3("7", folder("tools"));
        assert.deepStrictEqual(yield* hub.client.ImportT3Projects(), { added: ["site"], linked: ["Cave game"] });
        assert.deepStrictEqual(yield* names, ["Cave game", "site", "tools"]);
        assert.strictEqual((yield* hub.state).checkout.get(`cave:${hub.deviceId}`)?.path, NodePath.join(root, "caves"));

        // What you delete stays away. A new one comes, also when nobody asks.
        const site = [...(yield* hub.state).project.values()].find((item) => item.name === "site");
        yield* hub.act(Rules.editProject(site?.id ?? "", { deletedAt: Date.now() }));
        inT3("8", folder("game"));
        assert.deepStrictEqual(yield* hub.client.ImportT3Projects(), { added: ["game"], linked: [] });
        assert.deepStrictEqual(yield* names, ["Cave game", "game", "tools"]);
        assert.isTrue((yield* hub.client.FollowT3({ on: true })).followsT3);
        assert.isFalse((yield* hub.client.FollowT3({ on: false })).followsT3);

        const without = yield* makeHub("laptop");
        assert.include((yield* Effect.flip(without.client.ImportT3Projects())).message, "Couldn't read T3 Code's projects");
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "sends a prompt to T3 Code as it is, without making a task",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeHub("pcpc");
        const folder = yield* temporaryFolder;
        const t3 = fakeT3(folder);
        yield* hub.client.SaveDeviceSettings({ name: "PC", editorCommand: "true", t3Command: t3.command, t3Model: "" });
        yield* hub.act(Rules.createProject(emptyState, { name: "Cave", color: "coral", asksForPullRequest: true }, Date.now(), "cave"));
        const prompt = { projectId: "cave", text: 'Merge all "open" PRs\n%PATH%' };
        const refused = yield* Effect.flip(hub.client.SendPrompt(prompt));
        assert.strictEqual(refused._tag === "DeviceProblem" ? refused.reason : "", "no-folder");

        yield* hub.act(Rules.chooseFolder("cave", hub.deviceId, folder, Date.now()));
        assert.deepStrictEqual(yield* hub.client.SendPrompt(prompt), { threadUrl: "https://app.t3.codes/threads/x/thread-1" });
        assert.deepStrictEqual(t3.threads().map((thread) => thread.message), [prompt.text]);
        assert.strictEqual((yield* hub.state).task.size, 0);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "starts a thread in a worktree from the remote's main branch, and as a full send, when you ask for it",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeHub("pcpc");
        const folder = yield* temporaryFolder;
        const t3 = fakeT3(folder);
        const git = (...args: ReadonlyArray<string>) => NodeChildProcess.execFileSync("git", args, { cwd: folder });
        yield* hub.client.SaveDeviceSettings({ name: "PC", editorCommand: "true", t3Command: t3.command, t3Model: "" });
        yield* hub.act(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, Date.now(), "cave"));
        yield* hub.act(Rules.chooseFolder("cave", hub.deviceId, folder, Date.now()));
        const give = Effect.fnUntraced(function* (id: string, wishes?: Rules.HandoffWishes) {
          yield* hub.act(Rules.createTask(emptyState, { title: id, projectId: "cave" }, Date.now(), id));
          yield* hub.act(Rules.handOver(id, hub.deviceId, Date.now(), wishes));
          yield* hub.until("a thread", (state) => state.task.get(id)?.handoff?.threadUrl != null);
          const { args, message } = t3.threads().at(-1)!;
          return { args: args.slice(3), isFullSend: message.includes("Full send") };
        });

        git("init", "-b", "feature");
        assert.deepStrictEqual(yield* give("plain"), { args: [], isFullSend: false });
        assert.deepStrictEqual(yield* give("no-remote", { worktree: true }), { args: ["--worktree", "HEAD"], isFullSend: false });
        git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
        assert.deepStrictEqual(yield* give("worktree", { worktree: true }), { args: ["--worktree", "origin/trunk"], isFullSend: false });
        assert.deepStrictEqual(yield* give("full", { until: "merged" }), { args: [], isFullSend: true });
        assert.deepStrictEqual(yield* give("both", { worktree: true, until: "merged" }), { args: ["--worktree", "origin/trunk"], isFullSend: true });
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "asks for a model when T3 Code has no default, and uses the chosen one",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeHub("pcpc");
        const folder = yield* temporaryFolder;
        const t3 = fakeT3(folder, true);
        const settings = { name: "PC", editorCommand: "true", t3Command: t3.command };
        yield* hub.client.SaveDeviceSettings({ ...settings, t3Model: "" });
        yield* hub.act(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, Date.now(), "cave"));
        yield* hub.act(Rules.chooseFolder("cave", hub.deviceId, folder, Date.now()));
        yield* hub.act(Rules.createTask(emptyState, { title: "Bats", projectId: "cave" }, Date.now(), "bats"));
        yield* hub.act(Rules.handOver("bats", hub.deviceId, Date.now()));
        const failed = yield* hub.until("a reason", (state) => state.task.get("bats")?.handoff?.status === "failed");
        assert.include(failed.task.get("bats")?.handoff?.problem, "which model");
        yield* hub.client.SaveDeviceSettings({ ...settings, t3Model: "claudeAgent/some-model" });
        yield* hub.act(Rules.handOver("bats", hub.deviceId, Date.now()));
        yield* hub.until("a thread", (state) => state.task.get("bats")?.handoff?.status === "started");
        assert.strictEqual(t3.threads()[0]?.model, "some-model");
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "adds your commits to the project's history once",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeHub("pcpc");
        const folder = yield* temporaryFolder;
        const git = (...args: ReadonlyArray<string>) => NodeChildProcess.execFileSync("git", args, { cwd: folder, stdio: "ignore" });
        git("init", "-q");
        git("config", "user.email", "me@hub.test");
        git("config", "user.name", "Me");
        git("remote", "add", "origin", "git@github.com:me/cave.git");
        git("commit", "--allow-empty", "-m", "Add bats");
        git("commit", "--allow-empty", "-m", "Not mine", "--author", "Other <other@hub.test>");
        yield* hub.act(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, Date.now(), "cave"));
        yield* hub.act(Rules.chooseFolder("cave", hub.deviceId, folder, Date.now()));
        assert.deepStrictEqual(yield* hub.client.CheckFolder({ path: folder }), {
          exists: true,
          isGitRepo: true,
          repoUrl: "https://github.com/me/cave",
        });
        assert.strictEqual(yield* hub.client.LastCommit({ projectId: "cave" }), "Add bats");
        const state = yield* hub.until("a commit", (current) => current.commit.size > 0);
        assert.deepStrictEqual([...state.commit.values()].map((commit) => commit.subject), ["Add bats"]);
      }).pipe(Effect.scoped),
    30_000,
  );
});

describe("pull requests you linked", () => {
  it.live(
    "looks at them on GitHub, and does to the task what happened there",
    () =>
      Effect.gen(function* () {
        const gh = fakeGh(yield* temporaryFolder);
        const url = (number: number) => `https://github.com/me/cave/pull/${number}`;
        gh.states({ [url(1)]: "MERGED", [url(2)]: "CLOSED", [url(3)]: "OPEN" });
        const hub = yield* makeHub("pcpc", gh.command);
        assert.deepStrictEqual(yield* hub.client.CheckGitHub(), { login: "me" });
        yield* hub.act(Rules.createProject(emptyState, { name: "Cave", color: "coral" }, Date.now(), "cave"));
        // The last one isn't there, or isn't for you to see.
        for (const number of [1, 2, 3, 4]) {
          const id = `task${number}`;
          yield* hub.act(Rules.createTask(emptyState, { title: id, projectId: "cave" }, Date.now(), id));
          const state = yield* hub.state;
          yield* hub.act([...Rules.start(state, id), ...Rules.linkPullRequest(state, id, { url: url(number), repository: "me/cave", number })]);
        }
        const state = yield* hub.until("what happened", ({ task }) => task.get("task1")?.place === "done" && task.get("task2")?.place === "next");
        assert.strictEqual(state.task.get("task1")?.pullRequest?.state, "merged");
        assert.strictEqual(state.task.get("task2")?.pullRequest?.state, "closed");
        for (const id of ["task3", "task4"]) assert.deepInclude(state.task.get(id), { place: "t3" });
        assert.include(gh.asked(), `pr view ${url(1)} --json state`);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live("says what's missing when there's no gh", () =>
    Effect.gen(function* () {
      const hub = yield* makeHub("pcpc");
      const problem = yield* Effect.flip(hub.client.CheckGitHub());
      assert.include(problem.message, "isn't installed");
    }).pipe(Effect.scoped),
  );
});

describe("letting someone in", () => {
  it.live("needs the key, however the address is written", () =>
    Effect.gen(function* () {
      const { url, accessKey } = yield* makeHub("pcpc");
      const status = (path: string, headers: Record<string, string> = {}) => Effect.promise(async () => (await fetch(url + path, { headers })).status);
      for (const path of ["/api/live", "/API/live", "/%61pi/live", "/API/export", "/mcp", "/MCP"]) {
        assert.strictEqual(yield* status(path), 401, path);
      }
      assert.strictEqual(yield* status("/API/export", { authorization: `Bearer ${accessKey}` }), 200);
    }).pipe(Effect.scoped),
  );
});

describe("starting on one data folder", () => {
  it.live("refuses a second hub, but not a lock left by a killed one", () =>
    Effect.gen(function* () {
      const hub = yield* makeHub("pcpc");
      const again = HubServer.layer({ directory: hub.directory, host: "127.0.0.1", port: 0, webRoot: null }).pipe(
        Layer.provide(NodeServices.layer),
      );
      // This test runs in the same process, so give the lock another live one.
      const other = NodeChildProcess.spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"]);
      yield* Effect.addFinalizer(() => Effect.sync(() => void other.kill()));
      const lock = NodePath.join(hub.directory, "server.lock");
      const old = new Date(Date.now() - 3_600_000);
      NodeFS.writeFileSync(lock, String(other.pid));
      NodeFS.utimesSync(lock, old, old);
      const refused = yield* Effect.flip(Effect.scoped(Layer.build(again)));
      assert.strictEqual(refused._tag, "HubAlreadyRunning");

      // A process that lives, but isn't a hub: the system gave it the number of one that was killed.
      const directory = yield* temporaryFolder;
      NodeFS.writeFileSync(NodePath.join(directory, "server.lock"), String(other.pid));
      NodeFS.utimesSync(NodePath.join(directory, "server.lock"), old, old);
      NodeFS.writeFileSync(NodePath.join(directory, "running.json"), JSON.stringify({ pid: other.pid, port: 9 }));
      yield* Effect.scoped(
        Layer.build(HubServer.layer({ directory, host: "127.0.0.1", port: 0, webRoot: null }).pipe(Layer.provide(NodeServices.layer))),
      );
    }).pipe(Effect.scoped),
  );
});

describe("the first start", () => {
  it.live(
    "never mixes two hubs without being asked",
    () =>
      Effect.gen(function* () {
        const [pc, home, other] = yield* Effect.all([makeHub("pcpc"), makeHub("home"), makeHub("other")]);
        const task = (hub: typeof pc, title: string) => hub.act(Rules.createTask(emptyState, { title, projectId: null }, Date.now(), title));
        const titles = (hub: typeof pc) => Effect.map(hub.state, (state) => [...state.task.keys()].sort());
        const to = (hub: typeof pc) => ({ url: hub.url, key: hub.accessKey });
        yield* task(pc, "mine");
        // An empty hub becomes this one, so nobody has to choose.
        yield* pc.client.ConnectSync(to(home));
        yield* home.until("the task", (state) => state.task.has("mine"));
        const { hubId } = yield* pc.client.ServerInfo();
        assert.isString(hubId);
        assert.strictEqual((yield* home.client.ServerInfo()).hubId, hubId);

        yield* task(other, "private");
        const asked = yield* Effect.flip(pc.client.ConnectSync(to(other)));
        assert.strictEqual(asked._tag === "DeviceProblem" ? asked.reason : "", "other-hub");
        assert.strictEqual((yield* pc.client.GetSyncStatus()).url, home.url);
        assert.deepStrictEqual(yield* titles(other), ["private"]);

        yield* pc.client.BackUpNow();
        yield* pc.client.ConnectSync({ ...to(other), choice: "replace" });
        yield* pc.until("the other hub's data", (state) => state.task.has("private") && state.device.has(pc.deviceId));
        assert.deepStrictEqual(yield* titles(pc), ["private"]);
        assert.deepStrictEqual(yield* titles(other), ["private"]);
        assert.deepStrictEqual(yield* pc.client.ListBackups(), []);
        // A window that still has the old copy.
        const stale = yield* Effect.flip(pc.client.Push({ records: [], ...(hubId == null ? {} : { hubId }) }));
        assert.strictEqual(stale._tag, "OtherHub");
        // One from 0.3.4 can't say what it has, so nothing of it gets in. Whoever starts with nothing can.
        const late = Rules.createTask(emptyState, { title: "late", projectId: null }, Date.now(), "late");
        assert.strictEqual((yield* Effect.flip(pc.act(late)))._tag, "OtherHub");
        assert.strictEqual((yield* Effect.flip(pc.client.Pull({ since: 1, withHistory: false })))._tag, "OtherHub");
        assert.isTrue((yield* pc.client.ServerInfo()).replaced);
        // All of it is still there, as a hub of its own.
        const aside = NodePath.join(pc.directory, "set-aside");
        const [folder = ""] = NodeFS.readdirSync(aside);
        const old = new DatabaseSync(NodePath.join(aside, folder, "hub.sqlite"));
        assert.strictEqual(old.prepare("SELECT count(*) AS count FROM records WHERE id = 'mine'").get()?.["count"], 1);
        old.close();

        // A laptop has synced with this computer, and hears from it that it's part of another hub now.
        const laptop = yield* makeHub("laptop");
        yield* laptop.client.ConnectSync(to(pc));
        yield* laptop.until("the data", (state) => state.task.has("private"));
        const before = (yield* laptop.client.ServerInfo()).hubId ?? "";
        assert.isNotEmpty(before);
        yield* pc.client.ConnectSync({ ...to(home), choice: "combine" });
        yield* home.until("both", (state) => state.task.has("private") && state.task.has("mine"));
        assert.deepStrictEqual(yield* titles(other), ["private"]);
        yield* laptop.until("both", (state) => state.task.has("private") && state.task.has("mine"));
        assert.strictEqual((yield* laptop.client.ServerInfo()).hubId, hubId);
        // Windows with the copy from before go on, wherever they are.
        for (const hub of [pc, home, laptop]) yield* hub.client.Pull({ since: 1, withHistory: false, hubId: before }).pipe(Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 }));
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "follows the hub to another computer, and sends and reads everything there",
    () =>
      Effect.gen(function* () {
        const [laptop, first, second] = yield* Effect.all([makeHub("laptop"), makeHub("first"), makeHub("second")]);
        const task = (hub: typeof laptop, title: string) => hub.act(Rules.createTask(emptyState, { title, projectId: null }, Date.now(), title));
        yield* task(laptop, "a");
        yield* laptop.client.ConnectSync({ url: first.url, key: first.accessKey });
        yield* second.client.ConnectSync({ url: first.url, key: first.accessKey });
        yield* second.until("a", (state) => state.task.has("a"));
        yield* second.client.DisconnectSync();
        // Each has something that the other never got, and they count their changes apart.
        yield* task(laptop, "b");
        yield* first.until("b", (state) => state.task.has("b"));
        yield* task(second, "c");
        yield* laptop.client.ConnectSync({ url: second.url, key: second.accessKey });
        for (const hub of [laptop, second]) yield* hub.until("all three", (state) => ["a", "b", "c"].every((id) => state.task.has(id)));
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "asks also when what's here hasn't got its id yet",
    () =>
      Effect.gen(function* () {
        const [pc, home, other] = yield* Effect.all([makeHub("pcpc"), makeHub("home"), makeHub("other")]);
        const task = (hub: typeof pc, title: string) => hub.act(Rules.createTask(emptyState, { title, projectId: null }, Date.now(), title));
        yield* task(other, "private");
        yield* pc.client.ConnectSync({ url: home.url, key: home.accessKey });
        yield* task(pc, "mine");
        const asked = yield* Effect.flip(pc.client.ConnectSync({ url: other.url, key: other.accessKey }));
        assert.strictEqual(asked._tag === "DeviceProblem" ? asked.reason : "", "other-hub");
        yield* home.until("the task", (state) => state.task.has("mine"));
        assert.isFalse((yield* other.state).task.has("mine"));
        assert.isString((yield* home.client.ServerInfo()).hubId);
        assert.strictEqual((yield* pc.client.ServerInfo()).hubId, (yield* home.client.ServerInfo()).hubId);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "sends everything again when the home hub's database is a new or an older one",
    () =>
      Effect.gen(function* () {
        const [pc, home] = yield* Effect.all([makeHub("pcpc"), makeHub("home")]);
        const task = (hub: typeof pc, title: string) => hub.act(Rules.createTask(emptyState, { title, projectId: null }, Date.now(), title));
        const change = (sql: string) =>
          Effect.sync(() => {
            const database = new DatabaseSync(NodePath.join(home.directory, "hub.sqlite"));
            database.exec(sql);
            database.close();
          });
        const all = (...ids: ReadonlyArray<string>) => home.until(ids.join(), (state) => ids.every((id) => state.task.has(id)));
        yield* pc.client.ConnectSync({ url: home.url, key: home.accessKey });
        for (const id of ["one", "two", "three"]) yield* task(pc, id);
        yield* all("one", "two", "three");
        // An older one: it's behind what we have read of it.
        yield* change("DELETE FROM records; UPDATE meta SET value = '0' WHERE key = 'head'; DELETE FROM meta WHERE key = 'hub.id'");
        yield* task(pc, "four");
        yield* all("one", "two", "three", "four");
        // A new one that's already further.
        yield* change("DELETE FROM records; UPDATE meta SET value = '5000' WHERE key = 'head'");
        const known = new DatabaseSync(NodePath.join(pc.directory, "hub.sqlite"));
        known.exec("UPDATE meta SET value = 'another' WHERE key = 'sync.database'");
        known.close();
        yield* task(pc, "five");
        yield* all("one", "two", "three", "four", "five");
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "asks the other hub only once for a change of its own",
    () =>
      Effect.gen(function* () {
        const [pc, home] = yield* Effect.all([makeHub("pcpc"), makeHub("home")]);
        const asked: Array<string> = [];
        const counter = yield* countRequests(home.url, asked);
        yield* pc.client.ConnectSync({ url: counter, key: home.accessKey });
        const synced = pc.client.GetSyncStatus().pipe(
          Effect.filterOrFail((status) => status.state === "synced" && status.waiting === 0),
          Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }),
        );
        yield* synced;
        yield* Effect.sleep("1 second");
        asked.length = 0;
        yield* pc.act(Rules.createTask(emptyState, { title: "Bats", projectId: null }, Date.now(), "bats"));
        yield* home.until("the task", (state) => state.task.has("bats"));
        yield* Effect.sleep("1500 millis");
        assert.strictEqual(asked.length, 4, asked.join(", "));
        // Something from elsewhere still arrives by itself.
        yield* home.act(Rules.createTask(emptyState, { title: "Caves", projectId: null }, Date.now(), "caves"));
        yield* pc.until("the other task", (state) => state.task.has("caves"));
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "goes to the hub's own address by itself, and never gives the key to a stranger there",
    () =>
      Effect.gen(function* () {
        const [pc, home] = yield* Effect.all([makeHub("pcpc"), makeHub("home")]);
        yield* pc.client.ConnectSync({ url: home.url, key: home.accessKey });
        const [right, wrong]: [Array<string>, Array<string>] = [[], []];
        const own = yield* countRequests(home.url, right);
        const keys: Array<string> = [];
        // It passes on what it's asked to the real hub, so it has every answer that the hub gives.
        const stranger = yield* countRequests(home.url, wrong, { asHost: new URL(home.url).host, keys });
        const status = (test: (now: { url: string | null; usesFallback: boolean; state: string }) => boolean) =>
          pc.client.GetSyncStatus().pipe(Effect.filterOrFail(test), Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 120 }));
        const nudge = (id: string) => home.act(Rules.createTask(emptyState, { title: id, projectId: null }, Date.now(), id));

        yield* home.client.SetPublicAddress({ url: own, fallback: home.url });
        yield* nudge("one");
        yield* status(({ url, usesFallback, state }) => url === own && !usesFallback && state === "synced");
        yield* nudge("two");
        yield* pc.until("a change", (state) => state.task.has("two"));
        assert.isAbove(right.length, 2);
        assert.include((yield* pc.client.GetPhoneLink()) ?? "", `${own}/#key=`);

        yield* home.client.SetPublicAddress({ url: stranger, fallback: home.url });
        yield* nudge("three");
        yield* status(({ url, usesFallback, state }) => url === stranger && usesFallback && state === "synced");
        yield* nudge("four");
        yield* pc.until("a change all the same", (state) => state.task.has("four"));
        assert.isAbove(wrong.length, 0);
        assert.deepStrictEqual(keys, []);
        // A phone would give it the key.
        assert.include((yield* pc.client.GetPhoneLink()) ?? "", `${home.url}/#key=`);

        yield* home.client.SetPublicAddress({ url: null, fallback: null });
        yield* nudge("five");
        yield* status(({ url, usesFallback }) => url === home.url && !usesFallback);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "starts a task on one machine only, also when it moves at the last moment",
    () =>
      Effect.gen(function* () {
        const [home, pc, laptop] = yield* Effect.all([makeHub("home"), makeHub("pcpc"), makeHub("laptop")]);
        const machines = yield* Effect.forEach([pc, laptop], (hub) =>
          Effect.gen(function* () {
            const folder = yield* temporaryFolder;
            const t3 = fakeT3(folder);
            yield* hub.client.SaveDeviceSettings({ name: NodePath.basename(folder), editorCommand: "", t3Command: t3.command, t3Model: "" });
            yield* hub.client.ConnectSync({ url: home.url, key: home.accessKey });
            yield* home.act(Rules.chooseFolder("cave", hub.deviceId, folder, Date.now()));
            return { folder, threads: () => (NodeFS.existsSync(NodePath.join(folder, "t3.json")) ? t3.threads().map(({ message }) => message.split("\n")[0]) : []) };
          }),
        );
        yield* home.act(Rules.createProject(emptyState, { name: "Cave game", color: "coral" }, Date.now(), "cave"));
        for (const hub of [pc, laptop]) yield* hub.until("its folder", (state) => state.project.has("cave") && state.checkout.has(`cave:${hub.deviceId}`));
        const known = yield* home.client.ListMachines().pipe(
          Effect.filterOrFail((found) => [pc, laptop].every(({ deviceId }) => found.some(({ id, isOn }) => id === deviceId && isOn))),
          Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 }),
        );
        assert.sameMembers((yield* laptop.client.ListMachines()).map(({ id }) => id), known.map(({ id }) => id));

        const ids = Array.from({ length: 10 }, (_, index) => `task${index}`);
        const moved = yield* Effect.forEach(
          ids,
          (id, index) =>
            Effect.gen(function* () {
              const requestedAt = Date.now();
              yield* home.act([...Rules.createTask(emptyState, { title: id, projectId: "cave" }, requestedAt, id), ...Rules.handOver(id, pc.deviceId, requestedAt)]);
              // The PC hears of it within some milliseconds, and somewhere in between it's taken away again.
              yield* Effect.sleep(`${index * 6} millis`);
              return yield* home.client.MoveHandoff({ taskId: id, deviceId: pc.deviceId, requestedAt, to: laptop.deviceId }).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }));
            }),
          { concurrency: 1 },
        );
        yield* home.until("every thread", (state) => ids.every((id) => state.task.get(id)?.handoff?.status === "started"));
        yield* Effect.sleep("500 millis");
        const [onPc = [], onLaptop = []] = machines.map(({ threads }) => threads());
        assert.sameMembers([...onPc, ...onLaptop], ids);
        assert.sameMembers(onLaptop, ids.filter((_, index) => moved[index]));
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "starts at once what you press on the machine itself, and asks about everything else",
    () =>
      Effect.gen(function* () {
        const folder = yield* temporaryFolder;
        const t3 = fakeT3(folder);
        const pc = yield* makeHub("pcpc");
        const homeScope = yield* Scope.make();
        const home = yield* makeHub("home").pipe(Effect.provideService(Scope.Scope, homeScope));
        yield* pc.client.SaveDeviceSettings({ name: "PC", editorCommand: "", t3Command: t3.command, t3Model: "" });
        yield* pc.client.ConnectSync({ url: home.url, key: home.accessKey });
        yield* home.until("the PC", (state) => state.device.has(pc.deviceId));
        yield* Scope.close(homeScope, Exit.void);
        const now = Date.now();
        const give = (id: string, from: string | null) =>
          pc.act([...Rules.createTask(emptyState, { title: id, projectId: "cave" }, now, id), ...Rules.handOver(id, pc.deviceId, now, {}, from)]);
        yield* pc.act([...Rules.createProject(emptyState, { name: "Cave game", color: "coral" }, now, "cave"), ...Rules.chooseFolder("cave", pc.deviceId, folder, now)]);
        yield* give("elsewhere", null);
        yield* give("here", pc.deviceId);
        yield* pc.until("the thread of its own", (state) => state.task.get("here")?.handoff?.status === "started");
        yield* Effect.sleep("500 millis");
        // Another machine may have it by now, and the home hub can't say.
        assert.strictEqual((yield* pc.state).task.get("elsewhere")?.handoff?.status, "queued");
        assert.strictEqual(t3.threads().length, 1);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "leaves a task that waits to the hub it came from, also after disconnecting",
    () =>
      Effect.gen(function* () {
        const folder = yield* temporaryFolder;
        const t3 = fakeT3(folder);
        const [pc, home] = yield* Effect.all([makeHub("pcpc"), makeHub("home")]);
        yield* pc.client.SaveDeviceSettings({ name: "PC", editorCommand: "", t3Command: t3.command, t3Model: "" });
        // Everything works there, except that it never says whether a task may start.
        const url = yield* troubled(home.url, (_path, body) => (body.includes("ClaimHandoff") ? "refuses" : undefined));
        yield* pc.client.ConnectSync({ url, key: home.accessKey });
        const give = (hub: typeof pc, id: string, from: string | null) =>
          Effect.suspend(() => hub.act([...Rules.createTask(emptyState, { title: id, projectId: "cave" }, Date.now(), id), ...Rules.handOver(id, pc.deviceId, Date.now(), {}, from)]));
        yield* home.act([...Rules.createProject(emptyState, { name: "Cave game", color: "coral" }, Date.now(), "cave"), ...Rules.chooseFolder("cave", pc.deviceId, folder, Date.now())]);
        yield* give(home, "waits", null);
        yield* pc.until("the task", (state) => state.task.has("waits"));
        yield* pc.client.DisconnectSync();
        // This computer is the home hub now, for what it gets from here on.
        yield* give(pc, "later", null);
        yield* pc.until("the new one", (state) => state.task.get("later")?.handoff?.status === "started");
        yield* Effect.sleep("500 millis");
        assert.strictEqual((yield* pc.state).task.get("waits")?.handoff?.status, "queued");
        assert.strictEqual(t3.threads().length, 1);
        // Back with the hub that knows, and this time it answers.
        yield* pc.client.ConnectSync({ url: home.url, key: home.accessKey, choice: "combine" });
        // Any change makes it look again. Without one it does so every 20 seconds.
        yield* home.act(Rules.createTask(emptyState, { title: "news", projectId: null }, Date.now(), "news"));
        yield* pc.until("its thread", (state) => state.task.get("waits")?.handoff?.status === "started");
        assert.strictEqual(t3.threads().length, 2);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "gives its home hub a new key, and the other computers go on once they have it",
    () =>
      Effect.gen(function* () {
        const [pc, laptop, home] = yield* Effect.all([makeHub("pcpc"), makeHub("laptop"), makeHub("home")]);
        let trouble: Trouble = "refuses";
        const url = yield* troubled(home.url, (path) => (path === "/api/rotate-key" ? trouble : undefined));
        yield* pc.client.ConnectSync({ url, key: home.accessKey });
        yield* laptop.client.ConnectSync({ url: home.url, key: home.accessKey });
        // The client that each hub came with stops working along with its first key.
        const keyOf = (hub: typeof pc) => (JSON.parse(NodeFS.readFileSync(NodePath.join(hub.directory, "identity.json"), "utf8")) as { accessKey: string }).accessKey;
        const at = (hub: typeof pc) => ({ port: Number(new URL(hub.url).port) });
        const ask = <A>(hub: typeof pc, tag: string, payload: unknown = null) => Effect.promise(() => Endpoint.call<A>(at(hub), keyOf(hub), tag, payload));
        const rotate = (key: string, hub = pc) =>
          Effect.promise(() =>
            Endpoint.ask(at(hub), { path: "/api/rotate-key", method: "POST", headers: { authorization: `Bearer ${keyOf(hub)}`, "content-type": "application/json" }, body: JSON.stringify({ key }) }),
          );
        interface Status { readonly state: string; readonly asksForKey: boolean }
        const waitFor = (hub: typeof pc, test: (status: Status) => boolean) =>
          Effect.suspend(() => ask<Status>(hub, "GetSyncStatus")).pipe(
            Effect.filterOrFail(test, (status) => new Error(JSON.stringify(status))),
            Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 80 }),
          );

        // When the home hub can't be asked, nothing changes anywhere.
        const refused = yield* rotate("x".repeat(43));
        assert.strictEqual(refused.status, 502);
        assert.include((JSON.parse(refused.text) as { message: string }).message, "Couldn't reach your hub");
        assert.deepStrictEqual([keyOf(pc), keyOf(home)], [pc.accessKey, home.accessKey]);

        // It did change, and only its answer got lost.
        trouble = "loses the answer";
        assert.strictEqual((yield* rotate("x".repeat(43))).status, 204);
        assert.strictEqual(keyOf(pc), "x".repeat(43));
        assert.notStrictEqual(keyOf(home), home.accessKey);
        assert.strictEqual(yield* ask(pc, "GetPhoneLink"), `${url}/#key=${keyOf(home)}`);
        yield* ask(pc, "Push", { records: stamp(Rules.createTask(emptyState, { title: "Bats", projectId: null }, Date.now(), "bats"), makeClock("test"), Date.now()) });
        yield* Effect.suspend(() => ask(home, "Pull", { since: 0, withHistory: false })).pipe(
          Effect.filterOrFail((page) => JSON.stringify(page).includes("Bats")),
          Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 80 }),
        );

        // Saving something makes the laptop look, and it isn't let in any more.
        yield* laptop.act(Rules.createTask(emptyState, { title: "Waits", projectId: null }, Date.now(), "waits"));
        yield* waitFor(laptop, ({ asksForKey }) => asksForKey);
        assert.isFalse((yield* laptop.state).task.has("bats"));
        const signedOut = yield* rotate("y".repeat(43), laptop);
        assert.include((JSON.parse(signedOut.text) as { message: string }).message, "has another key by now");
        assert.strictEqual(keyOf(laptop), laptop.accessKey);
        assert.strictEqual((yield* Effect.flip(laptop.client.EnterKey({ key: home.accessKey }))).message, "Your hub didn't accept this key.");
        yield* laptop.client.EnterKey({ key: ` ${keyOf(home)} ` });
        yield* laptop.until("what it missed", (state) => state.task.has("bats"));
        yield* waitFor(laptop, ({ state, asksForKey }) => state === "synced" && !asksForKey);
        assert.include(JSON.stringify(yield* ask(home, "Pull", { since: 0, withHistory: false })), "Waits");
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "asks once, and not when the hub has been used before",
    () =>
      Effect.gen(function* () {
        const [fresh, used] = yield* Effect.all([makeHub("fresh"), makeHub("used")]);
        assert.isFalse((yield* fresh.client.GetSetup()).done);
        yield* fresh.client.FinishSetup();
        assert.isTrue((yield* fresh.client.GetSetup()).done);
        yield* used.act(Rules.createTask(emptyState, { title: "Bats", projectId: null }, Date.now(), "bats"));
        assert.isTrue((yield* used.client.GetSetup()).done);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "keeps the old way in for other devices open until you close it",
    () =>
      Effect.gen(function* () {
        const hub = yield* makeHub("pcpc");
        const isOpen = (address: string) =>
          Effect.promise(() => fetch(`${address}/api/health`).then((response) => response.ok, () => false));
        assert.deepStrictEqual((yield* hub.client.GetSetup()).plain, { on: false, addresses: [], key: null });
        // It was turned on before this version, which can only turn it off.
        const database = new DatabaseSync(NodePath.join(hub.directory, "hub.sqlite"));
        database.exec("INSERT INTO meta (key, value) VALUES ('sharing.on', '1')");
        database.close();
        yield* hub.client.SetHosting({ on: false });
        const { plain: sharing } = yield* hub.client.GetSetup();
        assert.strictEqual(sharing.key, hub.accessKey);
        // A computer without a network has no addresses to test.
        for (const address of sharing.addresses) {
          assert.isTrue(yield* isOpen(address), address);
          const stranger = yield* Effect.promise(() => fetch(`${address}/api/whoami`));
          assert.strictEqual(stranger.status, 401);
        }
        assert.isFalse((yield* hub.client.ClosePlain()).plain.on);
        for (const address of sharing.addresses) assert.isFalse(yield* isOpen(address), address);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "hosts through Tailscale, beside what else is served there",
    () =>
      Effect.gen(function* () {
        const tailscale = fakeTailscale(yield* temporaryFolder);
        const hub = yield* makeHub("pcpc", undefined, tailscale.command);
        const port = Number(new URL(hub.url).port);
        const refusal = Effect.map(Effect.flip(hub.client.SetHosting({ on: true })), (error) => error.message);
        tailscale.write({ served: {}, refuses: "sending serve config: Access denied: serve config denied" });
        assert.include(yield* refusal, "sudo tailscale set --operator=");
        tailscale.write({ served: {}, certificates: false });
        assert.include(yield* refusal, "https://login.tailscale.com/admin/dns");
        assert.isFalse((yield* hub.client.GetSetup()).hosting.on);

        tailscale.write({ served: { [port]: "http://127.0.0.1:1" } });
        const { hosting } = yield* hub.client.SetHosting({ on: true });
        assert.deepStrictEqual(hosting, { on: true, address: `https://pc.tail.ts.net:${port + 1}`, problem: null, key: hub.accessKey });
        assert.deepStrictEqual(tailscale.served(), { [port]: "http://127.0.0.1:1", [port + 1]: hub.url });
        assert.deepStrictEqual((yield* hub.client.SetHosting({ on: false })).hosting, { on: false, address: null, problem: null, key: null });
        assert.deepStrictEqual(tailscale.served(), { [port]: "http://127.0.0.1:1" });

        const without = yield* makeHub("laptop");
        assert.include((yield* Effect.flip(without.client.SetHosting({ on: true }))).message, "This needs Tailscale.");
      }).pipe(Effect.scoped),
    30_000,
  );

  it.live(
    "never hosts another program that has the hub's port",
    () =>
      Effect.gen(function* () {
        const tailscale = fakeTailscale(yield* temporaryFolder);
        const other = yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const server = NodeHttp.createServer((_request, response) => response.end("other"));
            await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
            return server;
          }),
          (server) => Effect.sync(() => server.close()),
        );
        const usualPort = (other.address() as NodeNet.AddressInfo).port;
        const directory = yield* temporaryFolder;
        yield* Layer.build(
          HubServer.layer({ directory, host: "127.0.0.1", port: 0, usualPort, background: true, webRoot: null, tailscale: tailscale.command }).pipe(Layer.provide(NodeServices.layer)),
        );
        const read = <A>(file: string) => JSON.parse(NodeFS.readFileSync(NodePath.join(directory, file), "utf8")) as A;
        const { accessKey } = read<{ accessKey: string }>("identity.json");
        const endpoint = Endpoint.endpointOf(read<Endpoint.Running>("running.json"));
        if (endpoint === undefined) return assert.fail("The service has no socket");
        const host = (on: boolean) => Effect.promise(() => Endpoint.call(endpoint, accessKey, "SetHosting", { on }));
        yield* host(true);
        const [target = ""] = Object.values(tailscale.served());
        assert.notStrictEqual(target, `http://127.0.0.1:${usualPort}`);
        const health = yield* Effect.promise(() => fetch(`${target}/api/health`).then((response) => response.json() as Promise<{ app: string }>));
        assert.strictEqual(health.app, "hub");
        // You serve something else there by now.
        const [port = ""] = Object.keys(tailscale.served());
        tailscale.write({ served: { [port]: "http://127.0.0.1:1" } });
        yield* host(false);
        assert.deepStrictEqual(tailscale.served(), { [port]: "http://127.0.0.1:1" });
      }).pipe(Effect.scoped),
    30_000,
  );

  it("offers private addresses, with Tailscale first", () => {
    const at = (address: string, internal = false) => [
      { address, internal, family: "IPv4" as const, netmask: "", mac: "", cidr: null },
    ];
    assert.deepStrictEqual(
      privateAddresses({ lo: at("127.0.0.1", true), wlan0: at("192.168.1.5"), tailscale0: at("100.100.1.2"), docker0: at("172.17.0.1"), eth0: at("8.8.8.8") }),
      ["100.100.1.2", "192.168.1.5"],
    );
  });
});

describe("closing", () => {
  it.live(
    "doesn't wait for a connection whose request was still being answered",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const hub = yield* makeHub("pcpc").pipe(Effect.provideService(Scope.Scope, scope));
        // Like a browser, this keeps its connection open for the next request.
        const agent = new NodeHttp.Agent({ keepAlive: true });
        const answered = new Promise<void>((resolve) => {
          // A wrong key takes half a second to answer.
          const body = JSON.stringify({ key: "wrong key" });
          const headers = { "content-type": "application/json", "content-length": body.length };
          const request = NodeHttp.request(`${hub.url}/api/session`, { agent, method: "POST", headers }, (response) => {
            response.resume();
            response.once("end", resolve);
          });
          request.end(body);
        });
        yield* Effect.sleep("150 millis");
        const start = Date.now();
        yield* Scope.close(scope, Exit.void);
        yield* Effect.promise(() => answered);
        assert.isBelow(Date.now() - start, 2000);
        agent.destroy();
      }),
    30_000,
  );
});

describe("the hub in the background", () => {
  it("writes a systemd unit that survives odd names", () => {
    const unit = unitFor({ command: ["/opt/My $Hub/100%.AppImage", `say "hi"`], env: { PATH: "/a b:/c%$" } });
    assert.include(unit, String.raw`ExecStart="/opt/My $$Hub/100%%.AppImage" "say \"hi\""`);
    assert.include(unit, 'Environment="PATH=/a b:/c%%$"');
  });

  it("has a name of its own for each data folder", () => {
    assert.strictEqual(nameFor(NodePath.join(NodeOS.homedir(), ".hub")), "hub-background");
    assert.notStrictEqual(nameFor("/one"), nameFor("/two"));
  });

  it.live(
    "waits while another hub uses the folder, then takes over",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporaryFolder;
        const lock = NodePath.join(directory, "server.lock");
        const other = NodeChildProcess.spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
        yield* Effect.addFinalizer(() => Effect.sync(() => void other.kill()));
        NodeFS.writeFileSync(lock, String(other.pid));
        const running = NodePath.join(directory, "running.json");
        yield* Layer.build(
          HubServer.layer({ directory, host: "127.0.0.1", port: 0, webRoot: null, background: true }).pipe(Layer.provide(NodeServices.layer)),
        ).pipe(Effect.forkScoped);
        yield* Effect.sleep("1500 millis");
        assert.isFalse(NodeFS.existsSync(running));
        other.kill();
        yield* Effect.sync(() => NodeFS.existsSync(running)).pipe(
          Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (exists) => exists }),
          Effect.timeout("8 seconds"),
        );
        assert.strictEqual(NodeFS.readFileSync(lock, "utf8"), String(process.pid));
        assert.isTrue((JSON.parse(NodeFS.readFileSync(running, "utf8")) as { background: boolean }).background);
      }).pipe(Effect.scoped),
    30_000,
  );
});

describe("reading what other programs say", () => {
  it("picks the pull request that decides", () => {
    const pr = (number: number, state: "open" | "closed" | "merged" | null) => ({
      number,
      state,
      repository: "me/cave",
      url: `https://github.com/me/cave/pull/${number}`,
    });
    assert.isNull(mainPullRequest([]));
    assert.isNull(mainPullRequest([pr(1, null)]));
    assert.strictEqual(mainPullRequest([pr(1, "closed"), pr(2, "merged")])?.number, 2);
    assert.strictEqual(mainPullRequest([pr(1, "open"), pr(2, "merged")])?.number, 1);
    assert.isNull(mainPullRequest([{ ...pr(1, "open"), url: "javascript:alert(1)" }]));
  });

  it("turns git remotes into web addresses", () => {
    for (const remote of [
      "git@github.com:me/cave.git",
      "https://github.com/me/cave.git",
      "https://token@github.com/me/cave",
      "ssh://git@github.com:22/me/cave.git",
    ]) {
      assert.strictEqual(webAddress(remote), "https://github.com/me/cave", remote);
    }
    assert.isNull(webAddress("/srv/git/cave.git"));
    assert.deepStrictEqual(parseLog("garbage\n"), []);
  });

  it("only sends the key where nobody can listen", () => {
    assert.strictEqual(parseAddress("hub.me.workers.dev"), "https://hub.me.workers.dev");
    assert.strictEqual(parseAddress("https://hub.test/some/page"), "https://hub.test");
    assert.strictEqual(parseAddress("http://box.tail1234.ts.net:4790"), "http://box.tail1234.ts.net:4790");
    assert.strictEqual(parseAddress("http://100.100.1.2:4790"), "http://100.100.1.2:4790");
    for (const bad of ["http://hub.test", "http://8.8.8.8", "ftp://x", ""]) assert.isUndefined(parseAddress(bad), bad);
  });

  it("splits commands from settings", () => {
    assert.deepStrictEqual(splitCommand(`"C:/Program Files/x.exe" --new 'a b'`), ["C:/Program Files/x.exe", "--new", "a b"]);
    assert.deepStrictEqual(commandFor(true, "t3", ["thread", "."]).args, ["/d", "/c", "t3", "thread", "."]);
    assert.deepStrictEqual(commandFor(true, "C:/Program Files/t3.cmd", ["."]).args.at(-1), '""C:/Program Files/t3.cmd" ."');
    assert.isFalse(commandFor(true, "git.exe", ["log"]).verbatim);
    assert.deepStrictEqual(commandFor(false, "t3", ["."]), { program: "t3", args: ["."], verbatim: false });
  });
});
