import type { Change, Delta, DeltaOf, Kind } from "@hub/contracts/model";
import { makeClock, type ClockSource } from "@hub/domain/clock";
import { DAY_MS } from "@hub/domain/days";
import { mergeEntry, type Entry } from "@hub/domain/merge";
import { BIN_DAYS, inverse, type Changes } from "@hub/domain/rules";
import { applyDeltas, emptyReplica, entryKey, stamp, type HubState, type Replica } from "@hub/domain/state";

const MAX_UNDO = 50;

export type Connection = "starting" | "online" | "offline" | "signed-out" | "other-hub";

export interface Snapshot {
  readonly state: HubState;
  readonly connection: Connection;
  /** Changes this browser has that the server doesn't. */
  readonly unsent: number;
  /** False until the saved copy or the server has filled the state for the first time. */
  readonly loaded: boolean;
}

export interface Saved {
  readonly records: ReadonlyArray<Delta>;
  readonly outbox: ReadonlyArray<Delta>;
  readonly cursor: number;
  /** The hub that this is a copy of. Undefined in a copy from before hubs had an id. */
  readonly hubId?: string | undefined;
}

interface UndoStep {
  readonly label: string;
  readonly changes: Changes;
  /** Per field: the clock this action gave it, and the one it had before. */
  readonly clocks: Map<string, { ours: string; readonly before: string | undefined }>;
}

const fieldKey = (kind: Kind, id: string, field: string): string => `${entryKey(kind, id)}.${field}`;

export type UndoResult =
  | { readonly type: "nothing" }
  | { readonly type: "too-late" }
  | { readonly type: "undone"; readonly label: string };

const toDelta = (kind: Kind, id: string, entry: Entry): Delta => ({ kind, id, ...entry }) as unknown as DeltaOf<Kind>;

/**
 * The browser's copy of everything. A change shows at once and waits in the outbox until the server
 * has it. This class never waits for anything; `HubSync` moves data in and out of it.
 */
export class HubStore {
  readonly #clock: ClockSource;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #outbox = new Map<string, Delta>();
  #replica: Replica = emptyReplica;
  #undo: Array<UndoStep> = [];
  #snapshot: Snapshot;
  #cursor = 0;
  hubId: string | undefined;
  /** Whether it started from a copy that was saved before, and not from nothing. */
  hadCopy = false;
  /** Called with what changed, so it can be saved and sent. */
  onChange: (change: { readonly records: ReadonlyArray<Delta>; readonly local: boolean }) => void = () => undefined;

  constructor(node: string, now: () => number = Date.now) {
    this.#clock = makeClock(node);
    this.#now = now;
    this.#snapshot = { state: this.#replica.state, connection: "starting", unsent: 0, loaded: false };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly getSnapshot = (): Snapshot => this.#snapshot;

  get cursor(): number {
    return this.#cursor;
  }
  get state(): HubState {
    return this.#replica.state;
  }

  #publish(change: Partial<Snapshot> = {}): void {
    const next = { ...this.#snapshot, ...change, state: this.#replica.state, unsent: this.#outbox.size };
    const same = (Object.keys(next) as Array<keyof Snapshot>).every((key) => next[key] === this.#snapshot[key]);
    if (same) return;
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }

  /** Starts from the copy saved in this browser. */
  restore(saved: Saved): void {
    this.#merge(saved.records);
    this.#merge(saved.outbox);
    for (const delta of saved.outbox) this.#enqueue(delta);
    this.#cursor = saved.cursor;
    this.hubId = saved.hubId;
    this.hadCopy = saved.records.length > 0 || saved.outbox.length > 0;
    this.#publish({ loaded: this.#snapshot.loaded || saved.cursor > 0 || saved.records.length > 0 });
  }

  /** Runs an action. With a label it can be undone. */
  readonly act = (changes: Changes, label?: string): void => {
    if (changes.length === 0) return;
    const before = this.#replica;
    const now = this.#now();
    const deltas = this.#apply(changes, now);
    if (label === undefined) return;
    const clocks: UndoStep["clocks"] = new Map();
    for (const { kind, id, clocks: given } of deltas) {
      const known = before.entries.get(entryKey(kind, id))?.clocks;
      for (const [field, ours] of Object.entries(given)) clocks.set(fieldKey(kind, id, field), { ours, before: known?.[field] });
    }
    this.#undo.push({ label, changes: inverse(before.state, changes, now), clocks });
    this.#undo = this.#undo.slice(-MAX_UNDO);
  };

  #apply(changes: Changes, now: number): ReadonlyArray<Delta> {
    const deltas = stamp(changes, this.#clock, now);
    this.#merge(deltas);
    for (const delta of deltas) this.#enqueue(delta);
    this.#publish();
    this.onChange({ records: deltas, local: true });
    return deltas;
  }

  /** Takes back the last action, except for anything that has changed again since. */
  readonly undo = (): UndoResult => {
    const step = this.#undo.pop();
    if (step === undefined) return { type: "nothing" };
    const isOurs = (change: Change, field: string) => {
      const current = this.#replica.entries.get(entryKey(change.kind, change.id))?.clocks[field];
      return current !== undefined && current === step.clocks.get(fieldKey(change.kind, change.id, field))?.ours;
    };
    // The device has already picked up the hand-over, and a started thread can't be unstarted.
    if (step.changes.some((change) => "handoff" in change.fields && !isOurs(change, "handoff"))) {
      return { type: "too-late" };
    }
    const changes = step.changes.flatMap((change) => {
      const fields = Object.fromEntries(Object.entries(change.fields).filter(([field]) => isOurs(change, field)));
      return Object.keys(fields).length === 0 ? [] : [{ ...change, fields } as Change];
    });
    if (changes.length === 0) return this.undo();
    for (const { kind, id, clocks } of this.#apply(changes, this.#now())) {
      for (const [field, clock] of Object.entries(clocks)) {
        // The field has its earlier value again, so the action that wrote that value can be undone next.
        const key = fieldKey(kind, id, field);
        const before = step.clocks.get(key)?.before;
        for (const earlier of this.#undo) {
          const written = earlier.clocks.get(key);
          if (written !== undefined && written.ours === before) written.ours = clock;
        }
      }
    }
    return { type: "undone", label: step.label };
  };

  // ---- For HubSync --------------------------------------------------------------------------------

  receive(records: ReadonlyArray<Delta>, cursor: number): void {
    this.#merge(records);
    this.#cursor = cursor;
    this.#publish();
    if (records.length > 0) this.onChange({ records, local: false });
  }

  setConnection(connection: Connection): void {
    this.#publish({ connection, loaded: this.#snapshot.loaded || connection === "online" });
  }

  unsent(limit: number): ReadonlyArray<Delta> {
    return [...this.#outbox.values()].slice(0, limit);
  }

  /** Forgets what the server confirmed. A field changed again in the meantime stays. */
  confirm(sent: ReadonlyArray<Delta>): void {
    for (const delta of sent) {
      const key = entryKey(delta.kind, delta.id);
      const waiting = this.#outbox.get(key);
      if (waiting === undefined) continue;
      const left = Object.keys(waiting.clocks).filter((field) => waiting.clocks[field] !== delta.clocks[field]);
      if (left.length === 0) {
        this.#outbox.delete(key);
        continue;
      }
      const fields = waiting.fields as Readonly<Record<string, unknown>>;
      this.#outbox.set(
        key,
        toDelta(delta.kind, delta.id, {
          fields: Object.fromEntries(left.map((field) => [field, fields[field]])),
          clocks: Object.fromEntries(left.map((field) => [field, waiting.clocks[field] ?? ""])),
        }),
      );
    }
    this.#publish();
  }

  #enqueue(delta: Delta): void {
    const key = entryKey(delta.kind, delta.id);
    const waiting = this.#outbox.get(key) as Entry | undefined;
    const merged = mergeEntry(waiting, delta);
    if (merged !== undefined) this.#outbox.set(key, toDelta(delta.kind, delta.id, merged));
  }

  #merge(deltas: ReadonlyArray<Delta>): void {
    for (const delta of deltas) for (const clock of Object.values(delta.clocks)) this.#clock.observe(clock);
    this.#replica = forgetOld(applyDeltas(this.#replica, deltas), deltas, this.#now() - (BIN_DAYS + 1) * DAY_MS);
  }
}

/** Without the record that says it's gone, what belongs to it would look as if it weren't. */
const owns: ReadonlySet<Kind> = new Set(["project", "note", "task"]);

/** Drops replaced note texts and things long gone from the bin; the server does the same. */
const forgetOld = (replica: Replica, touched: ReadonlyArray<Delta>, before: number): Replica => {
  const old = touched.filter(({ kind, id }) => {
    const fields = replica.entries.get(entryKey(kind, id))?.fields;
    if (fields === undefined) return false;
    if (kind === "noteVersion") return fields["superseded"] === true;
    return !owns.has(kind) && typeof fields["deletedAt"] === "number" && fields["deletedAt"] < before;
  });
  if (old.length === 0) return replica;
  const entries = new Map(replica.entries);
  const state: Record<string, Map<string, unknown>> = {};
  for (const { kind, id } of old) {
    entries.delete(entryKey(kind, id));
    (state[kind] ??= new Map<string, unknown>(replica.state[kind])).delete(id);
  }
  return { entries, state: { ...replica.state, ...state } as HubState };
};
