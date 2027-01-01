import { DeviceProblem } from "@hub/contracts/rpc";
import { Maintenance } from "@hub/server-core/Maintenance";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { DeviceConfig } from "./DeviceConfig.ts";

/**
 * Keeps all of this computer's data when another hub's takes its place. It isn't one of the backups:
 * restoring one of those adds to what is there, which would mix the two hubs.
 */
export class Aside extends Context.Service<
  Aside,
  {
    /** A whole data folder: a hub that is started with `--data` and this folder has everything. */
    readonly keep: Effect.Effect<string, DeviceProblem>;
    /** Removes a copy that turned out to be too old. */
    readonly drop: (folder: string) => Effect.Effect<void>;
    /** False when some are left. */
    readonly clearBackups: Effect.Effect<boolean>;
  }
>()("@hub/server/Aside") {}

const make = Effect.gen(function* () {
  const { directory, databasePath, objectsPath } = yield* DeviceConfig;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const maintenance = yield* Maintenance;

  const keep = Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 19).replaceAll(":", "-");
    const folder = path.join(directory, "set-aside", at);
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 });
    const database = path.join(folder, path.basename(databasePath));
    yield* sql`VACUUM INTO ${database}`;
    yield* fs.chmod(database, 0o600);
    if (yield* fs.exists(objectsPath)) yield* fs.copy(objectsPath, path.join(folder, path.basename(objectsPath)));
    yield* Effect.logInfo("This computer's data was set aside").pipe(Effect.annotateLogs({ folder }));
    return folder;
  }).pipe(
    Effect.tapError((error) => Effect.logError("Setting the data aside failed", error)),
    Effect.mapError(
      () => new DeviceProblem({ reason: "command-failed", message: "Couldn't set this computer's data aside, so nothing was changed. Is the disk full?" }),
    ),
  );

  return Aside.of({
    keep,
    drop: (folder) => Effect.ignore(fs.remove(folder, { recursive: true, force: true })),
    clearBackups: maintenance.removeBackups.pipe(
      Effect.as(true),
      Effect.catch((error) => Effect.as(Effect.logWarning("Old backups are still there", error), false)),
    ),
  });
});

export const layer = Layer.effect(Aside, make);
