import { SCHEMA_VERSION, type Delta } from "@hub/contracts/model";
import { mergeEntry } from "@hub/domain/merge";
import { entryKey } from "@hub/domain/state";

import type { Saved } from "./HubStore.ts";

/** Where a browser keeps its copy between visits. */
export interface Persistence {
  readonly load: () => Promise<Saved>;
  readonly save: (records: ReadonlyArray<Delta>, cursor: number) => Promise<void>;
  readonly saveHubId: (hubId: string) => Promise<void>;
  /** Replaces this tab's unsent changes. */
  readonly saveOutbox: (outbox: ReadonlyArray<Delta>) => Promise<void>;
  /** The unsent changes of every tab, also of closed ones. */
  readonly outbox: () => Promise<ReadonlyArray<Delta>>;
  readonly putFile: (hash: string, file: Blob) => Promise<void>;
  readonly files: () => Promise<ReadonlyArray<readonly [hash: string, file: Blob]>>;
  readonly removeFile: (hash: string) => Promise<void>;
  readonly clear: () => Promise<void>;
}

export const memoryPersistence = (): Persistence => {
  const files = new Map<string, Blob>();
  return {
    load: () => Promise.resolve({ records: [], outbox: [], cursor: 0 }),
    save: () => Promise.resolve(),
    saveHubId: () => Promise.resolve(),
    saveOutbox: () => Promise.resolve(),
    outbox: () => Promise.resolve([]),
    putFile: (hash, file) => Promise.resolve(void files.set(hash, file)),
    files: () => Promise.resolve([...files]),
    removeFile: (hash) => Promise.resolve(void files.delete(hash)),
    clear: () => Promise.resolve(files.clear()),
  };
};

const done = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("Saving was cancelled")));
    transaction.addEventListener("error", () => reject(transaction.error ?? new Error("Saving failed")));
  });

const result = <A>(request: IDBRequest<A>): Promise<A> =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error ?? new Error("Reading failed")));
  });

const STORES = ["records", "outbox", "meta", "files"] as const;

/**
 * An older version of the hub leaves out fields it doesn't know, and a tab with it may still be open.
 * So each version counts for itself what it has seen, and a new one asks for everything once.
 */
const CURSOR = `cursor:${SCHEMA_VERSION}`;
const HUB_ID = "hubId";

/** Several tabs share one database, so records are merged into what's there and never overwrite it. */
export const indexedDbPersistence = (tab: string): Persistence => {
  let opened: Promise<IDBDatabase> | undefined;
  const open = () => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("hub", 1);
      request.addEventListener("upgradeneeded", () => {
        for (const name of STORES) request.result.createObjectStore(name);
      });
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error ?? new Error("Couldn't open the saved copy")));
    });
    return opened;
  };
  let myKeys = new Set<string>();

  return {
    load: async () => {
      const transaction = (await open()).transaction(["records", "outbox", "meta"]);
      const [records, outbox, keys, cursor, hubId] = await Promise.all([
        result(transaction.objectStore("records").getAll() as IDBRequest<Array<Delta>>),
        result(transaction.objectStore("outbox").getAll() as IDBRequest<Array<Delta>>),
        result(transaction.objectStore("outbox").getAllKeys()),
        result(transaction.objectStore("meta").get(CURSOR) as IDBRequest<number | undefined>),
        result(transaction.objectStore("meta").get(HUB_ID) as IDBRequest<string | undefined>),
      ]);
      // Unsent changes from a closed tab are ours to send now.
      myKeys = new Set(keys.map(String));
      return { records, outbox, cursor: cursor ?? 0, hubId };
    },
    save: async (records, cursor) => {
      const transaction = (await open()).transaction(["records", "meta"], "readwrite");
      const store = transaction.objectStore("records");
      for (const record of records) {
        const key = entryKey(record.kind, record.id);
        const read = store.get(key) as IDBRequest<Delta | undefined>;
        read.addEventListener("success", () => {
          const merged = mergeEntry(read.result, record);
          const gone = record.kind === "noteVersion" && merged?.fields["superseded"] === true;
          if (gone) store.delete(key);
          else store.put({ kind: record.kind, id: record.id, ...merged }, key);
        });
      }
      const meta = transaction.objectStore("meta");
      const known = meta.get(CURSOR) as IDBRequest<number | undefined>;
      known.addEventListener("success", () => {
        if (cursor > (known.result ?? 0)) meta.put(cursor, CURSOR);
      });
      await done(transaction);
    },
    saveHubId: async (hubId) => {
      const transaction = (await open()).transaction("meta", "readwrite");
      transaction.objectStore("meta").put(hubId, HUB_ID);
      await done(transaction);
    },
    saveOutbox: async (outbox) => {
      const transaction = (await open()).transaction("outbox", "readwrite");
      const store = transaction.objectStore("outbox");
      const next = new Map(outbox.map((delta) => [`${tab}/${entryKey(delta.kind, delta.id)}`, delta]));
      for (const key of myKeys) if (!next.has(key)) store.delete(key);
      for (const [key, delta] of next) store.put(delta, key);
      myKeys = new Set(next.keys());
      // Without this the browser drops it when you leave the page right after a change.
      transaction.commit();
      await done(transaction);
    },
    outbox: async () => result((await open()).transaction("outbox").objectStore("outbox").getAll() as IDBRequest<Array<Delta>>),
    putFile: async (hash, file) => {
      const transaction = (await open()).transaction("files", "readwrite");
      transaction.objectStore("files").put(file, hash);
      await done(transaction);
    },
    files: async () => {
      const store = (await open()).transaction("files").objectStore("files");
      const [keys, files] = await Promise.all([result(store.getAllKeys()), result(store.getAll() as IDBRequest<Array<Blob>>)]);
      return keys.flatMap((key, index) => {
        const file = files[index];
        return file === undefined ? [] : [[String(key), file] as const];
      });
    },
    removeFile: async (hash) => {
      const transaction = (await open()).transaction("files", "readwrite");
      transaction.objectStore("files").delete(hash);
      await done(transaction);
    },
    clear: async () => {
      const transaction = (await open()).transaction([...STORES], "readwrite");
      for (const name of STORES) transaction.objectStore(name).clear();
      await done(transaction);
    },
  };
};
