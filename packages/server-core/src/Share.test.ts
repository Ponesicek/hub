import type { Delta } from "@hub/contracts/model";
import { makeClock } from "@hub/domain/clock";
import * as Rules from "@hub/domain/rules";
import { emptyState, stamp } from "@hub/domain/state";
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
import * as Handlers from "./Handlers.ts";
import * as Home from "./Home.ts";
import * as ObjectStore from "./ObjectStore.ts";
import { Records } from "./Records.ts";
import { Announcer, Server } from "./Server.ts";
import { toHtml } from "./Share.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const AT = "https://hub.test";
const [SHOWN, OLD] = ["a".repeat(64), "b".repeat(64)];

const services = Home.layerItself.pipe(
  Layer.provideMerge(App.layerServices),
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.succeed(Server, { kind: "cloud", deviceId: null, name: Effect.succeed("Test"), accessKey: Redacted.make("test-key-that-is-long-enough") }),
      Layer.succeed(Announcer, { announce: () => Effect.void, hangUp: Effect.void }),
      Layer.orDie(SqliteClient.layer({ filename: ":memory:" })),
      ObjectStore.layerMemory,
      FetchHttpClient.layer,
    ),
  ),
);

describe("a shared document", () => {
  it.live("shows that document and its pictures, and nothing else", () =>
    Effect.gen(function* () {
      const memoMap = Layer.makeMemoMapUnsafe();
      const runtime = ManagedRuntime.make(services, { memoMap });
      const { handler, dispose } = HttpRouter.toWebHandler(
        App.layerRoutes.pipe(Layer.provide(Handlers.layerNoDevice), Layer.provide(services), Layer.provideMerge(HttpServer.layerServices)),
        { memoMap, disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(async () => { await dispose(); await runtime.dispose(); }));
      const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof services>>) => Effect.promise(() => runtime.runPromise(effect));
      const get = (path: string) =>
        Effect.promise(async () => {
          const response = await handler(new Request(AT + path));
          return { status: response.status, headers: response.headers, text: await response.text() };
        });
      const clock = makeClock("test");
      const now = Date.now();
      const push = (changes: Rules.Changes) => run(Effect.flatMap(Records, (records) => records.push(stamp(changes, clock, Date.now()) as ReadonlyArray<Delta>)));

      yield* run(Effect.flatMap(ObjectStore.ObjectStore, (objects) => Effect.all([objects.put(`files/${SHOWN}`, PNG), objects.put(`files/${OLD}`, PNG)])));
      yield* push([
        ...Rules.createProject(emptyState, { name: "Secret project", color: "coral" }, now, "cave"),
        ...Rules.createTask(emptyState, { title: "Renamed since", projectId: "cave" }, now, "taskwithsixteen1"),
        ...Rules.createNote("cave", "Private", "nobody reads this", "PC", now, "private"),
      ]);
      const made = Rules.createNote("cave", "Plan & <b>", `![old](/api/files/${OLD})`, "PC", now, "plan");
      yield* push(made);
      const text = `Hello **you**\n\n![bat](/api/files/${SHOWN})\n\n- [ ] Old name ^taskwithsixteen1\n\nSee [[private|The other one]] and [[task:taskwithsixteen1|a task]].\n\n<script>alert(1)</script>\n\n[click](javascript:alert(1))`;
      yield* push(Rules.saveNote("plan", [made.find(({ kind }) => kind === "noteVersion")!.id], text, "PC", now + 1));

      const share = yield* run(Effect.flatMap(Home.Home, (home) => home.share("plan")));
      assert.match(share.token, /^[0-9a-z]{32}$/);
      assert.strictEqual((yield* run(Effect.flatMap(Home.Home, (home) => home.share("plan")))).token, share.token);
      const link = `/s/${share.token}`;
      const page = yield* get(link);
      assert.strictEqual(page.status, 200);
      for (const part of ["<strong>you</strong>", "Plan &#38; &#60;b&#62;", `src="${link}/${SHOWN}"`, "Old name", "See The other one and a task.", "&lt;script&gt;"]) assert.include(page.text, part);
      for (const secret of ["<script", "javascript:", "Renamed since", "Secret project", "nobody reads this", "private", "taskwithsixteen1", OLD]) assert.notInclude(page.text, secret);
      assert.match(page.headers.get("content-security-policy") ?? "", /^sandbox(?!.*allow-(scripts|same-origin)).*default-src 'none'/);
      assert.deepStrictEqual(["cache-control", "referrer-policy", "x-robots-tag"].map((name) => page.headers.get(name)), ["no-store", "no-referrer", "noindex"]);

      assert.strictEqual((yield* get(`${link}/${SHOWN}`)).headers.get("content-type"), "image/png");
      // It was in an older version, and it's still stored.
      assert.strictEqual((yield* get(`${link}/${OLD}`)).status, 404);
      for (const path of [`/s/${"0".repeat(32)}`, "/s/private", "/s/plan", `${link}0`, `/s/${share.token.toUpperCase()}`, `/s/${"0".repeat(32)}/${SHOWN}`]) {
        assert.strictEqual((yield* get(path)).status, 404, path);
      }
      for (const path of ["/api/export", `/api/files/${SHOWN}`]) assert.strictEqual((yield* get(path)).status, 401, path);

      yield* push(Rules.createNote("cave", "Map & <b>", "<html lang=cs><h1 onclick=go()>Hi</h1><script>go()</script>", "PC", now, "map", { format: "html" }));
      const map = yield* get(`/s/${(yield* run(Effect.flatMap(Home.Home, (home) => home.share("map")))).token}`);
      assert.strictEqual(
        map.text,
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Map &#38; &#60;b&#62;</title><html lang=cs><h1 onclick=go()>Hi</h1><script>go()</script>',
      );
      // Its scripts run, but never as the hub, and they reach nothing.
      const policy = map.headers.get("content-security-policy") ?? "";
      assert.match(policy, /^sandbox allow-scripts (?!.*allow-same-origin).*default-src 'none'/);
      for (const source of ["'self'", "connect-src", "http", "*"]) assert.notInclude(policy, source);

      yield* push([{ kind: "note", id: "plan", fields: { deletedAt: now } }]);
      assert.strictEqual((yield* get(link)).status, 404);
      yield* push([{ kind: "note", id: "plan", fields: { deletedAt: null } }]);
      assert.strictEqual((yield* get(link)).status, 200);
      yield* run(Effect.flatMap(Home.Home, (home) => home.unshare("plan")));
      assert.strictEqual((yield* get(link)).status, 404);
      assert.strictEqual((yield* get(`${link}/${SHOWN}`)).status, 404);
    }).pipe(Effect.scoped),
  );

  it("shows what the editor can write", () => {
    const html = toHtml("<details>\n<summary>More &amp; <i>more</i></summary>\n\nInside **it**\n\n</details>\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- [x] done\n\n~~gone~~\n\n```\n<details>\n```\n\n<img src=x onerror=alert(1)>");
    for (const part of ["<details open>", "<summary>More", "Inside <strong>it</strong>", "</details>", "<td>1</td>", 'checked=""', "<del>gone</del>", "<pre><code>&lt;details&gt;"]) assert.include(html, part);
    for (const danger of ["<i>", "<img"]) assert.notInclude(html, danger);
  });
});
