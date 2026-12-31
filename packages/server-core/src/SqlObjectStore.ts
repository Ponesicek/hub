import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { ObjectStore, ObjectStoreError } from "./ObjectStore.ts";

/** A row can't hold a whole picture on Cloudflare, so each object is cut into parts. */
const PART_BYTES = 1_000_000;

/** Objects in the hub's own database, for a host without a file system. */
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS objects (key TEXT PRIMARY KEY, size INTEGER NOT NULL, modifiedAt INTEGER NOT NULL)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS object_parts (
      key TEXT NOT NULL,
      part INTEGER NOT NULL,
      bytes BLOB NOT NULL,
      PRIMARY KEY (key, part)
    ) WITHOUT ROWID`;
  const failed = (operation: ObjectStoreError["operation"], key: string) =>
    Effect.mapError((cause: unknown) => new ObjectStoreError({ operation, key, cause }));

  const remove = (key: string) =>
    Effect.andThen(sql`DELETE FROM object_parts WHERE key = ${key}`, sql`DELETE FROM objects WHERE key = ${key}`);

  return ObjectStore.of({
    get: (key) =>
      Effect.gen(function* () {
        const [found] = yield* sql<{ size: number }>`SELECT size FROM objects WHERE key = ${key}`;
        if (found === undefined) return Option.none();
        const parts = yield* sql<{ bytes: Uint8Array | ArrayBuffer }>`
          SELECT bytes FROM object_parts WHERE key = ${key} ORDER BY part`;
        const all = new Uint8Array(found.size);
        let at = 0;
        for (const { bytes } of parts) {
          // Node gives a Uint8Array, Cloudflare an ArrayBuffer.
          all.set(new Uint8Array(bytes), at);
          at += bytes.byteLength;
        }
        return Option.some(all);
      }).pipe(sql.withTransaction, failed("get", key)),
    put: (key, bytes) =>
      Effect.gen(function* () {
        const modifiedAt = yield* Clock.currentTimeMillis;
        yield* remove(key);
        yield* sql`INSERT INTO objects (key, size, modifiedAt) VALUES (${key}, ${bytes.byteLength}, ${modifiedAt})`;
        for (let part = 0; part * PART_BYTES < bytes.byteLength; part += 1) {
          const slice = bytes.slice(part * PART_BYTES, (part + 1) * PART_BYTES);
          yield* sql`INSERT INTO object_parts (key, part, bytes) VALUES (${key}, ${part}, ${slice})`;
        }
      }).pipe(sql.withTransaction, failed("put", key)),
    remove: (key) => remove(key).pipe(sql.withTransaction, Effect.asVoid, failed("remove", key)),
    list: (prefix) =>
      sql<{ key: string; size: number; modifiedAt: number }>`
        SELECT key, size, modifiedAt FROM objects WHERE substr(key, 1, ${prefix.length}) = ${prefix} ORDER BY key`.pipe(
        failed("list", prefix),
      ),
  });
});

export const layer = Layer.effect(ObjectStore, make);
