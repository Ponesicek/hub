import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { createHash } from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

import { newId } from "@hub/domain/ids";

import { endpointOf, isHub } from "./Endpoint.ts";

export class HubAlreadyRunning extends Schema.TaggedError<HubAlreadyRunning>()("HubAlreadyRunning", {
  pid: Schema.Int,
  directory: Schema.String,
}) {
  override get message(): string {
    return `A hub is already using ${this.directory} (process ${this.pid}).`;
  }
}

/** Kept in the data folder. Whoever can read it can read the database next to it as well. */
const Identity = Schema.fromJsonString(Schema.Struct({ deviceId: Schema.String, accessKey: Schema.String }));

/** Where the running server is, for the desktop app and other programs on this computer. */
export const Running = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Int,
    /** Only of a server that was started by hand. 0.3.4 and older can't read a file without one. */
    port: Schema.optionalKey(Schema.Int),
    /** Where the service listens. */
    socket: Schema.optionalKey(Schema.String),
    /** Runs from login on, and not because an app or a terminal started it. */
    background: Schema.optionalKey(Schema.Boolean),
    /** Tells the desktop app whether this is the version it came with. */
    build: Schema.optionalKey(Schema.String),
  }),
);

export class DeviceConfig extends Context.Service<
  DeviceConfig,
  {
    readonly directory: string;
    readonly databasePath: string;
    readonly objectsPath: string;
    readonly picturesPath: string;
    readonly runningPath: string;
    /** Where the service listens: a file that only this user can open, or a named pipe on Windows. */
    readonly socketPath: string;
    readonly deviceId: string;
    /** The key at the start. `Auth` knows the one that counts now. */
    readonly accessKey: Redacted.Redacted<string>;
    readonly saveKey: (key: string) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly defaultName: string;
  }
>()("@hub/server/DeviceConfig") {}

export const defaultDirectory = (): string => process.env["HUB_HOME"] ?? `${NodeOS.homedir()}/.hub`;

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

export const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** The system allows about 107 bytes, and a data folder can be deeper than that. */
const LONGEST_SOCKET_PATH = 100;

export const socketPathFor = (directory: string): string => {
  // All users share these names, so nobody else may guess the next one. `running.json` has it.
  if (process.platform === "win32") return `\\\\.\\pipe\\hub-${randomKey()}`;
  const usual = NodePath.join(NodePath.resolve(directory), "hub.sock");
  if (Buffer.byteLength(usual) <= LONGEST_SOCKET_PATH) return usual;
  const name = createHash("sha256").update(NodePath.resolve(directory)).digest("hex").slice(0, 16);
  const shared = process.env["XDG_RUNTIME_DIR"];
  return shared === undefined ? NodePath.join(NodeOS.tmpdir(), `hub-${NodeOS.userInfo().uid}`, `${name}.sock`) : NodePath.join(shared, `hub-${name}.sock`);
};

/** Makes room for the socket. Only call it with the lock: a file that's still there is then from a service that was killed. */
export const layerSocket = Layer.effectDiscard(
  Effect.gen(function* () {
    const { socketPath, directory } = yield* DeviceConfig;
    if (process.platform === "win32") return;
    const fs = yield* FileSystem.FileSystem;
    const folder = NodePath.dirname(socketPath);
    // The folder's rights keep others out, also of a folder that existed before the hub used it.
    if (folder === NodePath.resolve(directory) || folder.startsWith(NodeOS.tmpdir())) {
      yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 });
      yield* fs.chmod(folder, 0o700);
    }
    yield* fs.remove(socketPath, { force: true });
  }),
);

const make = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });

  const identityPath = path.join(directory, "identity.json");
  const saved = yield* fs.readFileString(identityPath).pipe(
    Effect.flatMap(Schema.decodeEffect(Identity)),
    Effect.option,
  );
  const identity = Option.isSome(saved) ? saved.value : { deviceId: newId(), accessKey: randomKey() };
  if (Option.isNone(saved)) {
    yield* fs.writeFileString(identityPath, yield* Schema.encodeEffect(Identity)(identity), { mode: 0o600 });
  }
  /** Without this file the hub would make a new one, as another device. So there's always a whole one. */
  const saveKey = Effect.fnUntraced(function* (accessKey: string) {
    const next = `${identityPath}.new`;
    yield* fs.writeFileString(next, yield* Effect.orDie(Schema.encodeEffect(Identity)({ deviceId: identity.deviceId, accessKey })), { mode: 0o600 });
    yield* fs.rename(next, identityPath);
  });
  return DeviceConfig.of({
    directory,
    databasePath: path.join(directory, "hub.sqlite"),
    objectsPath: path.join(directory, "objects"),
    picturesPath: path.join(directory, "pictures"),
    runningPath: path.join(directory, "running.json"),
    socketPath: socketPathFor(directory),
    deviceId: identity.deviceId,
    accessKey: Redacted.make(identity.accessKey),
    saveKey,
    defaultName: NodeOS.hostname(),
  });
});

export const layer = (directory: string) => Layer.effect(DeviceConfig, make(directory));

const STARTUP_MS = 30_000;

/** Whether the hub that `running.json` describes still answers. */
const answers = (running: typeof Running.Type) => {
  const endpoint = endpointOf(running);
  return endpoint === undefined ? Effect.succeed(false) : Effect.promise(() => isHub(endpoint));
};

/**
 * Holds a file as long as this process lives. The system lets go of it after a crash, so nobody has
 * to guess from a process number whether a hub still runs.
 */
export const holdFile = (file: string): (() => void) | undefined => {
  const held = new DatabaseSync(file);
  try {
    held.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE");
    return () => held.close();
  } catch {
    held.close();
    return undefined;
  }
};
/** 0.3.4 and older take a lock whose file is older than `STARTUP_MS`, unless a port answers. */
const RENEW_LOCK = "10 seconds";

/**
 * Two servers on one database would both start the same T3 Code thread. With `waits`, a second one
 * stays ready and takes over once the first has closed.
 *
 * `server.lock` is how 0.3.4 and older did it. We respect it, and hold it too, so that none of them
 * starts beside us.
 */
export const layerLock = (waits = false) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const { directory, runningPath } = yield* DeviceConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const lockPath = path.join(directory, "server.lock");
      const holder = fs.readFileString(lockPath).pipe(Effect.map(Number), Effect.option);
      const isOurs = Effect.map(holder, (pid) => Option.isSome(pid) && pid.value === process.pid);

      /**
       * A killed server leaves its lock behind, and the system may have given its process number to
       * another program since. So a live process counts only if it answers, or has only just started.
       */
      const isHeldBy = Effect.fnUntraced(function* (pid: number) {
        if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !isAlive(pid)) return false;
        const lockedAt = Option.getOrUndefined((yield* fs.stat(lockPath)).mtime)?.getTime() ?? 0;
        if (Date.now() - lockedAt < STARTUP_MS) return true;
        const running = yield* fs.readFileString(runningPath).pipe(
          Effect.flatMap(Schema.decodeEffect(Running)),
          Effect.option,
        );
        return Option.isSome(running) && (yield* answers(running.value));
      });

      // While waiting, a hub that answered once counts for as long as it lives: it may just be busy.
      let known: number | undefined;
      const hold = Effect.sync(() => holdFile(path.join(directory, "service.lock")));
      const claimOld = Effect.gen(function* () {
        const pid = yield* holder;
        if (Option.isSome(pid)) {
          if ((pid.value === known && isAlive(pid.value)) || (yield* Effect.orElseSucceed(isHeldBy(pid.value), () => false))) {
            known = pid.value;
            return yield* new HubAlreadyRunning({ pid: pid.value, directory });
          }
          // Checking took a moment, and someone else may have cleared the old lock and taken it.
          const now = yield* holder;
          if (Option.isSome(now) && now.value === pid.value) yield* fs.remove(lockPath, { force: true });
        }
        const claimed = yield* fs.writeFileString(lockPath, String(process.pid), { flag: "wx" }).pipe(Effect.option);
        // Two that start together can both clear an old lock. The later one wins, so look again.
        if (Option.isSome(claimed)) yield* Effect.sleep("100 millis");
        if (yield* isOurs) return;
        return yield* new HubAlreadyRunning({ pid: Option.getOrElse(yield* holder, () => 0), directory });
      });

      const claim = Effect.gen(function* () {
        const release = yield* hold;
        if (release === undefined) return yield* new HubAlreadyRunning({ pid: Option.getOrElse(yield* holder, () => 0), directory });
        return yield* claimOld.pipe(Effect.as(release), Effect.onError(() => Effect.sync(release)));
      });

      yield* Effect.acquireRelease(
        waits
          ? claim.pipe(
              Effect.retry({ schedule: Schedule.spaced("1 second"), while: (error) => error._tag === "HubAlreadyRunning" }),
              Effect.interruptible,
            )
          : claim,
        (release) =>
          Effect.flatMap(isOurs, (ours) => (ours ? fs.remove(lockPath, { force: true }) : Effect.void)).pipe(
            Effect.ignore,
            Effect.andThen(Effect.sync(release)),
          ),
      );
      const now = Effect.sync(() => new Date());
      const renew = Effect.gen(function* () {
        const pid = yield* holder;
        // Only 0.3.4 and older take it from a hub that runs: after the computer slept, it looks old to
        // them. It's on our database now, so the newer of the two has to go.
        if (Option.isSome(pid) && Number.isInteger(pid.value) && pid.value > 0 && pid.value !== process.pid && isAlive(pid.value)) {
          yield* Effect.logError(`An older hub started on this data (process ${pid.value}), so this one closes.`);
          yield* Effect.sync(() => process.kill(process.pid, "SIGTERM"));
          return;
        }
        const at = yield* now;
        yield* fs.utimes(lockPath, at, at);
      });
      yield* renew.pipe(
        Effect.ignore,
        Effect.repeat(Schedule.spaced(RENEW_LOCK)),
        Effect.forkScoped,
      );
    }),
  );
