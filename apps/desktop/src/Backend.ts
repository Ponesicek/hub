import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { app, session, utilityProcess, type UtilityProcess } from "electron";
import { createHash } from "node:crypto";

import { Preferences } from "./Preferences.ts";

export class BackendError extends Schema.TaggedError<BackendError>()("BackendError", {
  reason: Schema.Literals(["no-port", "taken", "stopped", "sign-in"]),
  log: Schema.String,
}) {
  override get message(): string {
    return {
      "no-port": "The hub couldn't find a free port on this computer.",
      taken: "Another hub uses this computer's data, but it doesn't answer.",
      stopped: "The hub's server stopped while it was starting.",
      "sign-in": "The hub's server started but didn't let the app in.",
    }[this.reason];
  }
}

const Running = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Int,
    port: Schema.Int,
    background: Schema.optionalKey(Schema.Boolean),
    build: Schema.optionalKey(Schema.String),
  }),
);
const Identity = Schema.fromJsonString(Schema.Struct({ accessKey: Schema.String }));
const PORTS_TO_TRY = 10;

interface Server {
  readonly port: number;
  /** Ends when the server is gone. */
  readonly gone: Effect.Effect<unknown>;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The hub's server: the one that runs in the background, or else one of our own in another process. */
export class Backend extends Context.Service<
  Backend,
  {
    readonly url: string;
    /** For your browser. It has the key in it, so the page never gets to see it. */
    readonly browserLink: string;
  }
>()("@hub/desktop/Backend") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preferences = yield* Preferences;
  const directory = process.env["HUB_HOME"] ?? path.join(app.getPath("home"), ".hub");
  const resources = app.isPackaged
    ? { server: path.join(process.resourcesPath, "server/bin.mjs"), web: path.join(process.resourcesPath, "web") }
    : { server: path.join(__dirname, "../../server/dist/bin.mjs"), web: path.join(__dirname, "../../web/dist") };

  const isHub = (port: number) =>
    Effect.tryPromise(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      return ((await response.json()) as { app?: string }).app === "hub";
    }).pipe(Effect.orElseSucceed(() => false));

  const readRunning = fs.readFileString(path.join(directory, "running.json")).pipe(
    Effect.flatMap(Schema.decodeEffect(Running)),
    Effect.option,
  );

  /** `apps/server/src/Program.ts` calculates the same for a running server. */
  const ourBuild = Effect.gen(function* () {
    const hash = createHash("sha256");
    for (const file of [resources.server, path.join(resources.web, "index.html")]) hash.update(yield* fs.readFile(file));
    return hash.digest("hex");
  }).pipe(Effect.orElseSucceed(() => undefined));

  /** A server that already has the data: one in the background, or one that someone started by hand. */
  const findRunning = Effect.gen(function* () {
    const running = Option.getOrUndefined(yield* readRunning);
    if (running === undefined || !(yield* isHub(running.port))) return undefined;
    const gone = Effect.sync(() => !isAlive(running.pid)).pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (isGone) => isGone }),
    );
    if (running.background === true && running.build !== (yield* ourBuild)) {
      // It's from before an update. Ours takes its place, and renews what starts at login.
      yield* Effect.logInfo("Replacing the background hub, which is another version");
      yield* Effect.sync(() => process.kill(running.pid)).pipe(Effect.ignoreCause);
      yield* Effect.timeoutOption(gone, "10 seconds");
      return undefined;
    }
    return { port: running.port, gone } satisfies Server;
  });

  /** Starts a server and waits until it answers. It stops together with the app. */
  const start = (port: number): Effect.Effect<Server, BackendError, Scope.Scope> =>
    Effect.gen(function* () {
      const stopped = yield* Deferred.make<never, BackendError>();
      let log = "";
      const child: UtilityProcess = yield* Effect.acquireRelease(
        Effect.sync(() =>
          utilityProcess.fork(resources.server, ["--data", directory, "--port", String(port), "--web", resources.web], {
            stdio: "pipe",
            serviceName: "Hub server",
          }),
        ),
        (process_) =>
          Effect.callback<void>((resume) => {
            if (process_.pid === undefined) return resume(Effect.void);
            process_.once("exit", () => resume(Effect.void));
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- That is for windows; this is a process.
            process_.postMessage("stop");
          }).pipe(
            Effect.timeoutOption("3 seconds"),
            Effect.andThen(Effect.sync(() => process_.kill())),
          ),
      );
      const collect = (chunk: Buffer) => {
        log = (log + chunk.toString("utf8")).slice(-4000);
        if (!app.isPackaged) process.stdout.write(chunk);
      };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
      child.once("exit", () => {
        const reason = /EADDRINUSE/.test(log) ? "no-port" : /is already using/.test(log) ? "taken" : "stopped";
        Effect.runFork(Deferred.fail(stopped, new BackendError({ reason, log })));
      });
      const ready = readRunning.pipe(
        Effect.map((running) => Option.isSome(running) && running.value.pid === child.pid),
        Effect.repeat({ schedule: Schedule.spaced("40 millis"), until: (isReady) => isReady }),
      );
      yield* Effect.raceFirst(ready, Deferred.await(stopped));
      return { port, gone: Effect.ignore(Deferred.await(stopped)) };
    });

  const startOnFreePort = (first: number): ReturnType<typeof start> => {
    const attempt = (offset: number): ReturnType<typeof start> =>
      start(first + offset).pipe(
        Effect.catchIf(
          (error) => error.reason === "no-port" && offset + 1 < PORTS_TO_TRY,
          () => attempt(offset + 1),
        ),
      );
    return attempt(0);
  };

  /** At login the app and the background hub start together, so the other may only just be starting. */
  const findOrStart = (startOurs: ReturnType<typeof start>) =>
    Effect.flatMap(findRunning, (running) => (running === undefined ? startOurs : Effect.succeed<Server>(running))).pipe(
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 30, while: (error) => error.reason === "taken" }),
    );

  // The browser keeps its data per address, so use the same port every time.
  const preferred = (yield* preferences.get).port;
  const scope = yield* Effect.scope;
  const firstScope = yield* Scope.fork(scope);
  const server = yield* findOrStart(
    Effect.tap(startOnFreePort(preferred), (ours) => preferences.update({ port: ours.port })),
  ).pipe(Effect.provideService(Scope.Scope, firstScope));
  const { port } = server;

  const next = Effect.scoped(Effect.flatMap(findOrStart(start(port)), (again) => again.gone));
  yield* server.gone.pipe(
    Effect.andThen(Scope.close(firstScope, Exit.void)),
    Effect.andThen(
      Effect.logError("The hub's server stopped. Starting it again.").pipe(
        // If it ran in the background, the system may be starting it again already.
        Effect.andThen(Effect.sleep("1 second")),
        Effect.andThen(Effect.ignore(next)),
        Effect.forever,
      ),
    ),
    Effect.forkScoped,
  );

  const url = `http://127.0.0.1:${port}`;
  const browserLink = yield* Effect.gen(function* () {
    const { accessKey } = yield* fs
      .readFileString(path.join(directory, "identity.json"))
      .pipe(Effect.flatMap(Schema.decodeEffect(Identity)));
    // Signs the app's own browser session in. The page never sees the key.
    const response = yield* Effect.tryPromise(() =>
      session.defaultSession.fetch(`${url}/api/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: accessKey }),
      }),
    );
    if (!response.ok) return yield* new BackendError({ reason: "sign-in", log: `status ${response.status}` });
    return `http://localhost:${port}/#key=${encodeURIComponent(accessKey)}`;
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(error instanceof BackendError ? error : new BackendError({ reason: "sign-in", log: String(error) })),
    ),
  );
  return Backend.of({ url, browserLink });
});

export const layer = Layer.effect(Backend, make);
