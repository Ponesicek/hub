import { laterFields, type Change, type Delta, type DeltaOf, type Kind, type Models } from "@hub/contracts/model";

import type { ClockSource } from "./clock.ts";
import { isComplete, mergeEntry, type Entry } from "./merge.ts";

export type Rec<K extends Kind> = Models[K] & { readonly id: string };

/** Everything the hub knows, as immutable maps. A kind's map is replaced only when it changes. */
export type HubState = { readonly [K in Kind]: ReadonlyMap<string, Rec<K>> };

/** You decided not to do it. It isn't open any more, as if it were done, but it doesn't count as work. */
export const isCanceled = (task: Rec<"task">): boolean => task.place === "done" && task.canceledAt !== null && task.canceledAt === task.doneAt;

export const emptyState: HubState = {
  project: new Map(),
  task: new Map(),
  note: new Map(),
  noteVersion: new Map(),
  attachment: new Map(),
  link: new Map(),
  label: new Map(),
  device: new Map(),
  checkout: new Map(),
  commit: new Map(),
  settings: new Map(),
};

export const entryKey = (kind: Kind, id: string): string => `${kind}:${id}`;

/** The state plus the clocks needed to merge into it. */
export interface Replica {
  readonly state: HubState;
  readonly entries: ReadonlyMap<string, Entry>;
}
export const emptyReplica: Replica = { state: emptyState, entries: new Map() };

export const applyDeltas = (replica: Replica, deltas: ReadonlyArray<Delta>): Replica => {
  const entries = new Map(replica.entries);
  let changed = false;
  const touched: Partial<Record<Kind, Map<string, unknown>>> = {};
  for (const delta of deltas) {
    const key = entryKey(delta.kind, delta.id);
    const before = entries.get(key);
    const after = mergeEntry(before, delta);
    if (after === undefined || after === before) continue;
    entries.set(key, after);
    changed = true;
    if (!isComplete(delta.kind, after.fields)) continue;
    const map = (touched[delta.kind] ??= new Map<string, unknown>(replica.state[delta.kind]));
    map.set(delta.id, { id: delta.id, ...laterFields[delta.kind], ...after.fields });
  }
  if (!changed) return replica;
  return { state: { ...replica.state, ...touched } as HubState, entries };
};

/**
 * Gives a rule's changes their clocks. One clock covers the whole action, so changes to the same
 * record become one: with equal clocks the first value of a field would win instead of the last.
 */
export const stamp = (
  changes: ReadonlyArray<Change>,
  clock: ClockSource,
  now: number,
): ReadonlyArray<Delta> => {
  const at = clock.next(now);
  const byRecord = new Map<string, Change>();
  for (const change of changes) {
    const key = entryKey(change.kind, change.id);
    byRecord.set(key, { ...change, fields: { ...byRecord.get(key)?.fields, ...change.fields } } as Change);
  }
  return [...byRecord.values()].map((change) => ({
    ...change,
    clocks: Object.fromEntries(Object.keys(change.fields).map((name) => [name, at])),
  })) as ReadonlyArray<DeltaOf<Kind>>;
};
