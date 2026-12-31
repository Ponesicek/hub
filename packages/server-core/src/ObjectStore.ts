import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class ObjectStoreError extends Schema.TaggedError<ObjectStoreError>()("ObjectStoreError", {
  operation: Schema.Literals(["get", "put", "remove", "list"]),
  key: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Object store: ${this.operation} ${this.key} failed`;
  }
}

export interface StoredObject {
  readonly key: string;
  readonly size: number;
  readonly modifiedAt: number;
}

/** Pictures and backups: a folder on a device, the database on Cloudflare. */
export class ObjectStore extends Context.Service<
  ObjectStore,
  {
    readonly get: (key: string) => Effect.Effect<Option.Option<Uint8Array<ArrayBuffer>>, ObjectStoreError>;
    readonly put: (key: string, bytes: Uint8Array<ArrayBuffer>) => Effect.Effect<void, ObjectStoreError>;
    readonly remove: (key: string) => Effect.Effect<void, ObjectStoreError>;
    readonly list: (prefix: string) => Effect.Effect<ReadonlyArray<StoredObject>, ObjectStoreError>;
  }
>()("@hub/server-core/ObjectStore") {}

export const layerMemory = Layer.sync(ObjectStore, () => {
  const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; at: number }>();
  return ObjectStore.of({
    get: (key) => Effect.sync(() => Option.fromNullishOr(objects.get(key)?.bytes)),
    put: (key, bytes) =>
      Effect.clockWith((clock) =>
        Effect.sync(() => void objects.set(key, { bytes, at: clock.currentTimeMillisUnsafe() })),
      ),
    remove: (key) => Effect.sync(() => void objects.delete(key)),
    list: (prefix) =>
      Effect.sync(() =>
        [...objects]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, { bytes, at }]) => ({ key, size: bytes.byteLength, modifiedAt: at })),
      ),
  });
});
