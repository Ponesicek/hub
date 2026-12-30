import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { app, session, utilityProcess, type UtilityProcess } from "electron";

import { Preferences } from "./Preferences.ts";

export class BackendError extends Schema.TaggedError<BackendError>()("BackendError", {
  reason: Schema.Literals(["no-port", "stopped", "sign-in"]),
  log: Schema.String,
}) {
  override get message(): string {
    return {
      "no-port": "The hub couldn't find a free port on this computer.",
      stopped: "The hub's server stopped while it was starting.",
      "sign-in": "The hub's server started but didn't let the app in.",
    }[this.reason];
  }
}

const Running = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, port: Schema.Int }));
const Identity = Schema.fromJsonString(Schema.Struct({ accessKey: Schema.String }));
const PORTS_TO_TRY = 10;

/** The hub's server, in a process of its own so its work can't make a window stutter. */
export class Backend extends Context.Service<Backend, { readonly url: string }>()("@hub/desktop/Backend") {}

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

  /** Starts a server and waits until it answers. It stops together with the app. */
  const start = (port: number) =>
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
        const reason = /EADDRINUSE/.test(log) ? "no-port" : "stopped";
        Effect.runFork(Deferred.fail(stopped, new BackendError({ reason, log })));
      });
      const ready = readRunning.pipe(
        Effect.map((running) => Option.isSome(running) && running.value.pid === child.pid),
        Effect.repeat({ schedule: Schedule.spaced("40 millis"), until: (isReady) => isReady }),
      );
      yield* Effect.raceFirst(ready, Deferred.await(stopped));
      return { port, stopped: Deferred.await(stopped) };
    });

  const startOnFreePort = (first: number): Effect.Effect<Effect.Success<ReturnType<typeof start>>, BackendError, Scope.Scope> => {
    const attempt = (offset: number): ReturnType<typeof start> =>
      start(first + offset).pipe(
        Effect.catchIf(
          (error) => error.reason === "no-port" && offset + 1 < PORTS_TO_TRY,
          () => attempt(offset + 1),
        ),
      );
    return attempt(0);
  };

  // A server someone started by hand already has the data, so use that one.
  const running = yield* readRunning;
  const existing = Option.isSome(running) && (yield* isHub(running.value.port)) ? running.value.port : undefined;
  let port = existing;
  if (port === undefined) {
    // The browser keeps its data per address, so use the same port every time.
    const started = yield* startOnFreePort((yield* preferences.get).port);
    port = started.port;
    yield* preferences.update({ port });
    const fixed = port;
    const runAgain = Effect.scoped(Effect.flatMap(start(fixed), (again) => again.stopped));
    yield* Effect.ignore(started.stopped).pipe(
      Effect.andThen(
        Effect.logError("The hub's server stopped. Starting it again.").pipe(
          Effect.andThen(Effect.sleep("1 second")),
          Effect.andThen(Effect.ignore(runAgain)),
          Effect.forever,
        ),
      ),
      Effect.forkScoped,
    );
  }

  const url = `http://127.0.0.1:${port}`;
  yield* Effect.gen(function* () {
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
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(error instanceof BackendError ? error : new BackendError({ reason: "sign-in", log: String(error) })),
    ),
  );
  return Backend.of({ url });
});

export const layer = Layer.effect(Backend, make);
