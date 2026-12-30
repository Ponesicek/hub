import { ObjectStore, ObjectStoreError } from "@hub/server-core/ObjectStore";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { DeviceConfig } from "./DeviceConfig.ts";

/** Objects as plain files. Keys come from our own code: a fixed prefix and a checked name. */
const make = Effect.gen(function* () {
  const { objectsPath: root } = yield* DeviceConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const failed = (operation: ObjectStoreError["operation"], key: string) =>
    Effect.mapError((cause: unknown) => new ObjectStoreError({ operation, key, cause }));

  return ObjectStore.of({
    get: (key) =>
      fs.readFile(path.join(root, key)).pipe(
        Effect.map((bytes) => Option.some(new Uint8Array(bytes))),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none())),
        failed("get", key),
      ),
    // Written next to its place and renamed, so a crash can't leave half a file behind.
    put: (key, bytes) =>
      Effect.gen(function* () {
        const target = path.join(root, key);
        const partial = `${target}.${crypto.randomUUID()}.partial`;
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFile(partial, bytes);
        yield* fs.rename(partial, target);
      }).pipe(failed("put", key)),
    remove: (key) => fs.remove(path.join(root, key), { force: true }).pipe(failed("remove", key)),
    list: (prefix) =>
      Effect.gen(function* () {
        const folder = path.join(root, prefix);
        if (!(yield* fs.exists(folder))) return [];
        const names = (yield* fs.readDirectory(folder)).filter((name) => !name.endsWith(".partial"));
        return yield* Effect.forEach(
          names,
          (name) =>
            Effect.map(fs.stat(path.join(folder, name)), (info) => ({
              key: prefix + name,
              size: Number(info.size),
              modifiedAt: Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() }),
            })),
          { concurrency: 16 },
        );
      }).pipe(failed("list", prefix)),
  });
});

export const layer = Layer.effect(ObjectStore, make);
