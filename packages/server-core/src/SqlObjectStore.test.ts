import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ObjectStore } from "./ObjectStore.ts";
import * as SqlObjectStore from "./SqlObjectStore.ts";

const layer = SqlObjectStore.layer.pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:" })));

const pattern = (size: number, step: number) => Uint8Array.from({ length: size }, (_, index) => (index * step) % 251);

describe("objects in the database", () => {
  it.effect("gives back what it got, however many parts that took", () =>
    Effect.gen(function* () {
      const objects = yield* ObjectStore;
      for (const size of [0, 11, 1_000_000, 2_500_001]) {
        const bytes = pattern(size, 7);
        yield* objects.put("files/a", bytes);
        assert.deepStrictEqual(Option.getOrUndefined(yield* objects.get("files/a")), bytes);
      }
      // A shorter one leaves nothing of the longer one behind.
      yield* objects.put("files/a", pattern(3, 5));
      assert.deepStrictEqual(Option.getOrUndefined(yield* objects.get("files/a")), pattern(3, 5));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("lists by the start of the key, and removes", () =>
    Effect.gen(function* () {
      const objects = yield* ObjectStore;
      yield* objects.put("files/b", pattern(2, 1));
      yield* objects.put("files/a", pattern(1, 1));
      yield* objects.put("backups/x", pattern(3, 1));
      const files = yield* objects.list("files/");
      assert.deepStrictEqual(files.map(({ key, size }) => [key, size]), [["files/a", 1], ["files/b", 2]]);
      yield* objects.remove("files/a");
      yield* objects.remove("files/never");
      assert.isTrue(Option.isNone(yield* objects.get("files/a")));
      assert.strictEqual((yield* objects.list("files/")).length, 1);
    }).pipe(Effect.provide(layer)),
  );
});
