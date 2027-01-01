import { DeviceProblem } from "@hub/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { Background, endBackground, serviceArgs } from "./Background.ts";
import { holdFile, isAlive } from "./DeviceConfig.ts";
import * as Endpoint from "./Endpoint.ts";
import * as Program from "./Program.ts";

export interface Found {
  readonly running: Endpoint.Running;
  readonly endpoint: Endpoint.Endpoint;
  readonly key: string;
}

const read = <A>(directory: string, file: string): A | undefined => {
  try {
    return JSON.parse(NodeFS.readFileSync(NodePath.join(directory, file), "utf8")) as A;
  } catch {
    return undefined;
  }
};

/** The hub that runs on this folder and answers, whoever started it. */
export const find = (directory: string): Effect.Effect<Found | undefined> =>
  Effect.promise(async () => {
    const running = read<Endpoint.Running>(directory, "running.json");
    const endpoint = running === undefined ? undefined : Endpoint.endpointOf(running);
    const key = read<{ accessKey: string }>(directory, "identity.json")?.accessKey;
    if (running === undefined || endpoint === undefined || key === undefined || !isAlive(running.pid)) return undefined;
    return (await Endpoint.isHub(endpoint)) ? { running, endpoint, key } : undefined;
  });

const until = (test: () => boolean, seconds: number) =>
  Effect.sync(test).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (done) => done }),
    Effect.timeoutOrElse({ duration: `${seconds} seconds`, orElse: () => Effect.succeed(false) }),
  );

const problem = (message: string) => new DeviceProblem({ reason: "unreachable", message });

/**
 * Asks the service to close, which also works on Windows, and waits until its database is closed.
 * One that doesn't is ended, but only if it's ours for sure: a file from before a crash can have the
 * number of another program by now.
 */
export const stop = Effect.fnUntraced(function* (directory: string, { running, endpoint, key }: Found) {
  const isOurs = yield* Effect.promise(() => Endpoint.hasKey(endpoint, key));
  yield* Effect.sync(() => endBackground(directory));
  if (yield* until(() => !isAlive(running.pid), isOurs ? 10 : 20)) return;
  if (!isOurs) return yield* problem(`The hub that runs now (process ${running.pid}) doesn't close. Close it, then try again.`);
  yield* Effect.sync(() => process.kill(running.pid)).pipe(Effect.ignoreCause);
  yield* until(() => !isAlive(running.pid), 5);
});

/** Two that start the service at the same moment would start two, and the second ends the first. */
const oneAtATime = (directory: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
      return holdFile(NodePath.join(directory, "start.lock"));
    }).pipe(
      Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (release) => release !== undefined }),
      Effect.timeoutOrElse({ duration: "40 seconds", orElse: () => Effect.succeed(undefined) }),
    ),
    (release) => Effect.sync(() => release?.()),
  );

/**
 * Makes sure that this version of the service runs, and finds it. A hub that someone started by hand
 * is left alone and used as it is.
 */
export const ensure = Effect.fn("Service.ensure")(function* (directory: string, usualPort: number, options: { readonly again?: boolean } = {}) {
  yield* oneAtATime(directory);
  const background = yield* Background;
  const before = yield* find(directory);
  if (before !== undefined) {
    const isCurrent = before.running.build === Program.build();
    if (before.running.background !== true || (isCurrent && options.again !== true)) {
      if (!(yield* Effect.promise(() => Endpoint.hasKey(before.endpoint, before.key)))) {
        return yield* problem(`An older hub uses this computer's data (process ${before.running.pid}). Close it, then try again.`);
      }
      yield* Effect.ignore(background.refresh);
      return before;
    }
    yield* stop(directory, before);
  }
  if (!(yield* background.start)) yield* launch(directory, usualPort);
  const found = yield* find(directory).pipe(
    Effect.flatMap((service) =>
      Effect.map(
        Effect.promise(async () => service !== undefined && (await Endpoint.hasKey(service.endpoint, service.key))),
        (isOurs) => (isOurs ? service : undefined),
      ),
    ),
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (service) => service !== undefined }),
    Effect.timeoutOrElse({ duration: "25 seconds", orElse: () => Effect.succeed(undefined) }),
  );
  if (found !== undefined) return found;
  return yield* problem("The hub's service didn't start. Another hub may be using this computer's data without answering.");
}, Effect.scoped);

/** Starts the service by itself, so that it stays when what started it closes. */
const launch = Effect.fnUntraced(function* (directory: string, usualPort: number) {
  const from = Program.launch();
  if (from === undefined) return yield* problem("This hub runs from its source. Run `pnpm build`, and start the built one.");
  yield* Effect.sync(() => {
    const [file = "", ...first] = from.command;
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const log = NodeFS.openSync(NodePath.join(directory, "service.log"), "w", 0o600);
    NodeChildProcess.spawn(file, [...first, ...serviceArgs(directory, usualPort)], {
      env: { ...process.env, ...from.env },
      // Not the folder it was started in, which would then be in use.
      cwd: NodeOS.homedir(),
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
    }).unref();
    NodeFS.closeSync(log);
  });
});
