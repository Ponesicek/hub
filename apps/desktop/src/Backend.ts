import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { app, session } from "electron";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import * as Endpoint from "../../server/src/Endpoint.ts";
import { Preferences } from "./Preferences.ts";
import { answerFrom, type Target } from "./transport.ts";
import * as Updates from "./Updates.ts";

export class BackendError extends Schema.TaggedError<BackendError>()("BackendError", {
  message: Schema.String,
  log: Schema.String,
}) {}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * The hub's service, which has the data. The app only shows it: it makes sure that the service runs,
 * and answers its own windows from the service's socket.
 */
export class Backend extends Context.Service<
  Backend,
  {
    /** What the windows open. Nothing listens there; `transport.ts` answers it. */
    readonly url: string;
    /** For your browser. It has the key in it, so the page never gets to see it. Opens the port that a browser needs. */
    readonly browserLink: Effect.Effect<string, BackendError>;
  }
>()("@hub/desktop/Backend") {}

const make = Effect.gen(function* () {
  const preferences = yield* Preferences;
  const directory = process.env["HUB_HOME"] ?? join(app.getPath("home"), ".hub");
  const program = app.isPackaged ? join(process.resourcesPath, "server/bin.mjs") : join(__dirname, "../../server/dist/bin.mjs");
  const read = <A>(file: string) => JSON.parse(readFileSync(join(directory, file), "utf8")) as A;
  const usualPort = (yield* preferences.get).port;

  /** The program knows how to start itself, also from an AppImage, so that isn't repeated here. */
  const ensure = Effect.callback<void, BackendError>((resume) => {
    const args = [program, "start", "--data", directory, "--usual-port", String(usualPort)];
    execFile(process.execPath, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true }, (error, stdout, stderr) => {
      const log = (stdout + stderr).trim();
      const message = log.split("\n").at(-1) || "The hub's service didn't start.";
      resume(error === null ? Effect.void : Effect.fail(new BackendError({ message, log })));
    });
  });

  /** Read each time, because the hub can get a new one at any moment. */
  const keyNow = () => read<{ accessKey: string }>("identity.json").accessKey;
  const connect = Effect.tryPromise({
    try: async (): Promise<Target & { readonly running: Endpoint.Running }> => {
      const running = read<Endpoint.Running>("running.json");
      const key = keyNow();
      const endpoint = Endpoint.endpointOf(running);
      if (endpoint === undefined || !(await Endpoint.hasKey(endpoint, key))) throw new Error("It doesn't have this hub's key.");
      const { headers } = await Endpoint.ask(endpoint, {
        path: "/api/session",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key }),
      });
      const cookie = headers["set-cookie"]?.[0]?.split(";")[0]?.split("=")[1];
      if (cookie === undefined) throw new Error("It didn't sign the app in.");
      return { endpoint, session: cookie, running };
    },
    catch: (error) => new BackendError({ message: "The hub's service started but didn't let the app in.", log: String(error) }),
  });

  let service = yield* Effect.andThen(ensure, connect);
  const url = `http://127.0.0.1:${usualPort}`;
  yield* Effect.promise(async () => {
    // From when the windows really connected there. Another program may use the port now.
    for (const { name } of await session.defaultSession.cookies.get({ url })) await session.defaultSession.cookies.remove(url, name);
  });
  let signingIn: Promise<boolean> | undefined;
  /** The hub has a new key, and the old cookie went with the old one. All windows ask at the same moment, so once is enough. */
  const signInAgain = (refused: string) => {
    if (service.session !== refused) return Promise.resolve(true);
    signingIn ??= Effect.runPromise(Effect.option(connect))
      .then((found) => {
        if (Option.isSome(found)) service = found.value;
        return Option.isSome(found);
      })
      .finally(() => (signingIn = undefined));
    return signingIn;
  };
  session.defaultSession.protocol.handle("http", answerFrom(url, () => service, signInAgain));

  const gone = Effect.sync(() => !isAlive(service.running.pid)).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (isGone) => isGone }),
  );
  yield* gone.pipe(
    Effect.andThen(Effect.logError("The hub's service stopped. Starting it again.")),
    Effect.andThen(
      Effect.andThen(ensure, connect).pipe(
        Effect.tap((found) => Effect.sync(() => (service = found))),
        Effect.tapError((error) => Effect.logError(error.message, error.log)),
        Effect.retry(Schedule.spaced("2 seconds")),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const { running, endpoint } = service;
      // Someone started this one by hand, and stops it there.
      if (running.background !== true) return;
      const stays = yield* Effect.promise(() =>
        Endpoint.call<{ background: { on: boolean } }>(endpoint, keyNow(), "GetSetup").then(({ background }) => background.on, () => true),
      );
      // Windows can't replace files that are in use, so an update needs all of the hub closed.
      if (stays && !(process.platform === "win32" && Updates.isInstalling())) return;
      // How the service is asked to close. See `untilReplaced` in the server's `Background.ts`.
      yield* Effect.sync(() => writeFileSync(join(directory, "background.pid"), ""));
      yield* Effect.sync(() => !isAlive(running.pid)).pipe(
        Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (isGone) => isGone }),
        Effect.timeoutOption("10 seconds"),
      );
    }),
  );

  const browserLink = Effect.tryPromise({
    try: async () => {
      const { endpoint } = service;
      const key = keyNow();
      const { local } = await Endpoint.call<{ local: { port: number } }>(endpoint, key, "SetLocalPort", { on: true });
      return `http://localhost:${local.port}/#key=${encodeURIComponent(key)}`;
    },
    catch: (error) => new BackendError({ message: error instanceof Error ? error.message : String(error), log: "" }),
  });
  return Backend.of({ url, browserLink });
});

export const layer = Layer.effect(Backend, make);
