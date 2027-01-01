import type { ServerInfo } from "@hub/contracts/rpc";
import type { Delta } from "@hub/contracts/model";
import { newId, newKey } from "@hub/domain/ids";
import { mergeEntry } from "@hub/domain/merge";
import { entryKey } from "@hub/domain/state";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";

import { HubStore, type UndoResult } from "./HubStore.ts";
import * as HubSync from "./HubSync.ts";
import type { Persistence } from "./Persistence.ts";

/** The hub as the user interface sees it: a store to read, actions, and calls that return promises. */
export interface Hub {
  readonly store: HubStore;
  readonly act: HubStore["act"];
  readonly undo: () => UndoResult;
  /** Calls the server. Rejects with an `Error` whose message can be shown as it is. */
  readonly call: <A, E>(run: (rpc: HubSync.Rpc) => Effect.Effect<A, E>) => Promise<A>;
  readonly serverInfo: () => Promise<ServerInfo>;
  /** Saves a picture here first, so it also works offline, and returns its hash. */
  readonly addPicture: (picture: Blob) => Promise<string>;
  /** A picture's address, or a local one while it waits to be sent. */
  readonly pictureUrl: (hash: string) => string;
  readonly signIn: (key: string) => Promise<"ok" | "wrong-key" | "unreachable">;
  /** Gives the hub a new key and returns it. Everyone else is signed out. Rejects like `call`. */
  readonly rotateKey: () => Promise<string>;
  readonly signOut: () => Promise<void>;
  /** Changes that wait to be sent, of this tab and of every other one in this browser. */
  readonly unsentChanges: () => Promise<ReadonlyArray<Delta>>;
  /** Pictures that wait to be sent. */
  readonly unsentPictures: () => Promise<ReadonlyArray<Blob>>;
  /** Deletes this browser's copy. The page has to load again after that. */
  readonly forgetCopy: () => Promise<void>;
  /** Syncs now instead of at the next change, for example after the phone wakes up. */
  readonly wake: () => void;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export interface HubOptions {
  readonly origin: string;
  readonly persistence: (tab: string) => Persistence;
  readonly live?: HubSync.HubSyncOptions["live"];
}

const messageOf = (cause: Cause.Cause<unknown>): Error => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  const known = typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "";
  // Our own errors carry a sentence for people. The rest are about the connection.
  return error instanceof Error && !known.startsWith("RpcClient") && known !== "TimeoutError"
    ? new Error(error.message, { cause: error })
    : new Error("The hub didn't answer. Check the connection and try again.", { cause: error });
};

export const makeHub = ({ origin, persistence: makePersistence, live = "socket" }: HubOptions): Hub => {
  const tab = newId();
  const persistence = makePersistence(tab);
  const store = new HubStore(`web${tab.slice(0, 12)}`);
  const runtime = ManagedRuntime.make(HubSync.layer({ store, persistence, origin, live }));
  const local = new Map<string, string>();
  const wake = () => void runtime.runFork(Effect.flatMap(HubSync.HubSync, (sync) => sync.wake));

  store.onChange = ({ records, local: mine }) => {
    if (!mine) return;
    void persistence.saveOutbox(store.unsent(Number.POSITIVE_INFINITY)).catch(() => undefined);
    void persistence.save(records, 0).catch(() => undefined);
    wake();
  };

  const call: Hub["call"] = async (run) => {
    const exit = await runtime.runPromiseExit(Effect.flatMap(HubSync.HubSync, (sync) => run(sync.rpc)));
    if (Exit.isSuccess(exit)) return exit.value;
    throw messageOf(exit.cause);
  };

  const signIn: Hub["signIn"] = async (key) => {
    try {
      const response = await fetch(`${origin}/api/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key }),
      });
      return response.ok ? "ok" : response.status === 401 ? "wrong-key" : "unreachable";
    } catch {
      return "unreachable";
    }
  };

  return {
    store,
    act: store.act,
    undo: store.undo,
    call,
    wake,
    serverInfo: () => call((rpc) => rpc.ServerInfo()),
    addPicture: async (picture) => {
      const digest = await crypto.subtle.digest("SHA-256", await picture.arrayBuffer());
      const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      if (!local.has(hash)) local.set(hash, URL.createObjectURL(picture));
      await persistence.putFile(hash, picture);
      wake();
      return hash;
    },
    pictureUrl: (hash) => local.get(hash) ?? `${origin}/api/files/${hash}`,
    signIn,
    rotateKey: async () => {
      const key = newKey();
      const response = await fetch(`${origin}/api/rotate-key`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key }),
        // Also when you close the page now. Otherwise the cookie could get lost, and nobody would have the key.
        keepalive: true,
      }).catch(() => undefined);
      if (response?.ok === true) return key;
      // Only its answer may have got lost, and then the key is the way back in.
      if (response === undefined && (await signIn(key)) === "ok") return key;
      const { message } = ((await response?.json().catch(() => undefined)) ?? {}) as { message?: string };
      throw new Error(message ?? "The hub didn't answer. Check the connection and try again.");
    },
    signOut: async () => {
      await fetch(`${origin}/api/session`, { method: "DELETE" }).catch(() => undefined);
      await persistence.clear();
    },
    unsentChanges: async () => {
      const all = new Map<string, Delta>();
      for (const delta of [...(await persistence.outbox().catch(() => [])), ...store.unsent(Number.POSITIVE_INFINITY)]) {
        const key = entryKey(delta.kind, delta.id);
        all.set(key, { kind: delta.kind, id: delta.id, ...mergeEntry(all.get(key), delta) } as Delta);
      }
      return [...all.values()];
    },
    unsentPictures: async () => (await persistence.files()).map(([, file]) => file),
    forgetCopy: () => persistence.clear(),
    start: async () => {
      // A browser that can't keep a copy, such as a private window, still works while online.
      const saved = await persistence.load().catch(() => undefined);
      if (saved !== undefined) store.restore(saved);
      for (const [hash, file] of await persistence.files().catch(() => [])) local.set(hash, URL.createObjectURL(file));
      runtime.runFork(Effect.flatMap(HubSync.HubSync, (sync) => sync.run));
    },
    stop: async () => {
      for (const url of local.values()) URL.revokeObjectURL(url);
      await runtime.dispose();
    },
  };
};
