import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as NodeOS from "node:os";

import { newId } from "@hub/domain/ids";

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
export const Running = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, port: Schema.Int }));

export class DeviceConfig extends Context.Service<
  DeviceConfig,
  {
    readonly directory: string;
    readonly databasePath: string;
    readonly objectsPath: string;
    readonly picturesPath: string;
    readonly runningPath: string;
    readonly deviceId: string;
    readonly accessKey: Redacted.Redacted<string>;
    readonly defaultName: string;
  }
>()("@hub/server/DeviceConfig") {}

export const defaultDirectory = (): string => process.env["HUB_HOME"] ?? `${NodeOS.homedir()}/.hub`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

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
  return DeviceConfig.of({
    directory,
    databasePath: path.join(directory, "hub.sqlite"),
    objectsPath: path.join(directory, "objects"),
    picturesPath: path.join(directory, "pictures"),
    runningPath: path.join(directory, "running.json"),
    deviceId: identity.deviceId,
    accessKey: Redacted.make(identity.accessKey),
    defaultName: NodeOS.hostname(),
  });
});

export const layer = (directory: string) => Layer.effect(DeviceConfig, make(directory));

const STARTUP_MS = 30_000;

/** Whether the hub that `running.json` describes still answers. */
const answers = (port: number) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal });
    return ((await response.json()) as { app?: string }).app === "hub";
  }).pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => false),
  );

/** Two servers on one database would both start the same T3 Code thread. */
export const layerLock = Layer.effectDiscard(
  Effect.gen(function* () {
    const { directory, runningPath } = yield* DeviceConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lockPath = path.join(directory, "server.lock");
    const claim = fs.writeFileString(lockPath, String(process.pid), { flag: "wx" });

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
      return Option.isSome(running) && (yield* answers(running.value.port));
    });

    yield* Effect.acquireRelease(
      claim.pipe(
        Effect.catch(() =>
          Effect.gen(function* () {
            const pid = Number(yield* fs.readFileString(lockPath));
            if (yield* isHeldBy(pid)) return yield* new HubAlreadyRunning({ pid, directory });
            yield* fs.remove(lockPath, { force: true });
            return yield* claim;
          }),
        ),
      ),
      () => Effect.ignore(fs.remove(lockPath, { force: true })),
    );
  }),
);
