import { ObjectStore, ObjectStoreError, type StoredObject } from "@hub/server-core/ObjectStore";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { R2Bucket } from "@cloudflare/workers-types";

export const layer = (bucket: R2Bucket) => {
  const attempt = <A>(operation: ObjectStoreError["operation"], key: string, run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new ObjectStoreError({ operation, key, cause }) });

  return Layer.succeed(
    ObjectStore,
    ObjectStore.of({
      get: (key) =>
        attempt("get", key, async () => {
          const found = await bucket.get(key);
          return found === null ? Option.none() : Option.some(new Uint8Array(await found.arrayBuffer()));
        }),
      put: (key, bytes) => Effect.asVoid(attempt("put", key, () => bucket.put(key, bytes))),
      remove: (key) => attempt("remove", key, () => bucket.delete(key)),
      list: (prefix) =>
        attempt("list", prefix, async () => {
          const all: Array<StoredObject> = [];
          let cursor: string | undefined;
          do {
            const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
            all.push(...page.objects.map(({ key, size, uploaded }) => ({ key, size, modifiedAt: uploaded.getTime() })));
            cursor = page.truncated ? page.cursor : undefined;
          } while (cursor !== undefined);
          return all;
        }),
    }),
  );
};
