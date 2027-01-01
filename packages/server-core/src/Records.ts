import type { Delta, DeltaOf, Kind, NoteVersion } from "@hub/contracts/model";
import { ClockAhead } from "@hub/contracts/rpc";
import { clockMs, makeClock } from "@hub/domain/clock";
import { DAY_MS, dayOf } from "@hub/domain/days";
import { isComplete, mergeEntry, sameClocks, type Entry } from "@hub/domain/merge";
import { newId } from "@hub/domain/ids";
import { BIN_DAYS, type Changes } from "@hub/domain/rules";
import { applyDeltas, emptyReplica, stamp, type HubState } from "@hub/domain/state";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { Announcer } from "./Server.ts";

const PAGE_ROWS = 500;
const PAGE_BYTES = 2_000_000;
/**
 * How long a deleted record is still known. A computer that was away for longer than that brings back
 * what it has of it, so this is a long time. Its texts and pictures go after `BIN_DAYS`.
 */
export const REMEMBER_DAYS = 365;
/** Longer than any time zone mistake, short enough to stop a clock set to the wrong year. */
const MAX_AHEAD_MS = 26 * 60 * 60 * 1000;

interface Row {
  readonly kind: Kind;
  readonly id: string;
  readonly fields: string;
  readonly clocks: string;
  readonly seq: number;
}

export interface PushOptions {
  /** The rows come from the cloud, so rows that end up equal to them need no upload. */
  readonly fromCloud?: boolean;
}
/** Runs first, in the same transaction, and stops it all by failing. */
export interface Guarded<E> {
  readonly guard?: Effect.Effect<void, E>;
}

export interface Page {
  readonly records: ReadonlyArray<Delta>;
  readonly cursor: number;
  readonly more: boolean;
}

export class Records extends Context.Service<
  Records,
  {
    /** Another database has another one, also when it has the same data. */
    readonly database: string;
    readonly head: Effect.Effect<number, SqlError>;
    readonly pull: (options: { since: number; withHistory: boolean; withDeleted?: boolean }) => Effect.Effect<Page, SqlError>;
    /** Merges the records in one transaction and returns the new head. */
    readonly push: <E = never>(
      records: ReadonlyArray<Delta>,
      options?: PushOptions & Guarded<E>,
    ) => Effect.Effect<{ readonly before: number; readonly head: number }, SqlError | ClockAhead | E>;
    /** Runs a domain rule on the current state and saves what it changes. */
    readonly act: (
      kinds: ReadonlyArray<Kind>,
      rule: (state: HubState, now: number) => Changes,
    ) => Effect.Effect<HubState, SqlError>;
    readonly load: (kinds: ReadonlyArray<Kind>) => Effect.Effect<HubState, SqlError>;
    readonly noteHistory: (
      noteId: string,
    ) => Effect.Effect<ReadonlyArray<NoteVersion & { readonly id: string }>, SqlError>;
    readonly unsynced: Effect.Effect<Page & { readonly seqs: ReadonlyArray<number> }, SqlError>;
    readonly countUnsynced: Effect.Effect<number, SqlError>;
    readonly markSynced: (seqs: ReadonlyArray<number>) => Effect.Effect<void, SqlError>;
    /** Whether anything was ever made here. A computer's own name and the settings don't count. */
    readonly hasContent: Effect.Effect<boolean, SqlError>;
    /**
     * For another server to sync with, all in one step: it may have none of what the last one had, so
     * everything counts as unsent. With `empty`, nothing of what was here stays. With `ifHead`, it does
     * nothing and returns false when something changed since then.
     */
    readonly startOver: (options: {
      empty: boolean;
      meta: Readonly<Record<string, string>>;
      ifHead?: number;
    }) => Effect.Effect<boolean, SqlError>;
    /** Removes old texts of notes, and what was deleted so long ago that no device can still have it. */
    readonly collectGarbage: (options: { keepUnsynced: boolean }) => Effect.Effect<number, SqlError>;
    readonly getMeta: (key: string) => Effect.Effect<Option.Option<string>, SqlError>;
    readonly setMeta: (key: string, value: string) => Effect.Effect<void, SqlError>;
  }
>()("@hub/server-core/Records") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const announcer = yield* Announcer;

  const getMeta = Effect.fn("Records.getMeta")(function* (key: string) {
    const rows = yield* sql<{ value: string }>`SELECT value FROM meta WHERE key = ${key}`;
    return Option.fromNullishOr(rows[0]?.value);
  });
  const setMeta = Effect.fn("Records.setMeta")(function* (key: string, value: string) {
    yield* sql`INSERT INTO meta (key, value) VALUES (${key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  });
  const head = getMeta("head").pipe(Effect.map((value) => Number(Option.getOrElse(value, () => "0"))));

  yield* sql`INSERT INTO meta (key, value) VALUES ('database.id', ${newId()}) ON CONFLICT (key) DO NOTHING`;
  const database = Option.getOrElse(yield* getMeta("database.id"), () => "");

  const node = `srv${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const clock = makeClock(node);
  for (const row of yield* sql<{ clocks: string }>`SELECT clocks FROM records ORDER BY seq DESC LIMIT 200`) {
    for (const at of Object.values(JSON.parse(row.clocks) as Entry["clocks"])) clock.observe(at);
  }

  const toDelta = (row: Row): Delta =>
    ({ kind: row.kind, id: row.id, fields: JSON.parse(row.fields), clocks: JSON.parse(row.clocks) }) as DeltaOf<Kind>;

  const readEntry = Effect.fnUntraced(function* (kind: Kind, id: string) {
    const rows = yield* sql<Row>`SELECT * FROM records WHERE kind = ${kind} AND id = ${id}`;
    const row = rows[0];
    return row === undefined
      ? undefined
      : { fields: JSON.parse(row.fields) as Entry["fields"], clocks: JSON.parse(row.clocks) as Entry["clocks"] };
  });

  const write = Effect.fnUntraced(function* (kind: Kind, id: string, entry: Entry, seq: number, synced: boolean) {
    yield* sql`INSERT INTO records (kind, id, fields, clocks, seq, synced)
      VALUES (${kind}, ${id}, ${JSON.stringify(entry.fields)}, ${JSON.stringify(entry.clocks)}, ${seq}, ${synced ? 1 : 0})
      ON CONFLICT (kind, id) DO UPDATE SET
        fields = excluded.fields, clocks = excluded.clocks, seq = excluded.seq, synced = excluded.synced`;
  });

  /** A replaced version is marked, so clients that load later never need to fetch it. */
  const supersede = Effect.fnUntraced(function* (id: string, by: string) {
    const entry = yield* readEntry("noteVersion", id);
    if (entry === undefined || entry.fields["superseded"] === true) return undefined;
    return {
      fields: { ...entry.fields, superseded: true },
      clocks: { ...entry.clocks, superseded: by },
    } satisfies Entry;
  });

  const push = Effect.fn("Records.push")(function* <E = never>(records: ReadonlyArray<Delta>, options: PushOptions & Guarded<E> = {}) {
    yield* Effect.annotateCurrentSpan({ count: records.length });
    const now = yield* Clock.currentTimeMillis;
    let newest = "";
    for (const record of records) {
      for (const at of Object.values(record.clocks)) if (at > newest) newest = at;
    }
    if (newest !== "") {
      const aheadMs = clockMs(newest) - now;
      if (aheadMs > MAX_AHEAD_MS) return yield* new ClockAhead({ aheadMs });
      clock.observe(newest);
    }
    const [before, after] = yield* Effect.gen(function* () {
      if (options.guard !== undefined) yield* options.guard;
      const start = yield* head;
      let seq = start;
      for (const record of records) {
        const current = yield* readEntry(record.kind, record.id);
        let merged = mergeEntry(current, record);
        // Part of a record we don't have: it was emptied from the bin here, so there's nothing to add to.
        if (merged === undefined || merged === current || !isComplete(record.kind, merged.fields)) continue;
        if (record.kind === "noteVersion") {
          const version = merged.fields as NoteVersion;
          const by = merged.clocks["parents"] ?? newest;
          for (const parent of version.parents) {
            const replaced = yield* supersede(parent, by);
            if (replaced !== undefined) yield* write("noteVersion", parent, replaced, (seq += 1), false);
          }
          const children = yield* sql<{ clocks: string }>`
            SELECT records.clocks FROM records, json_each(json_extract(records.fields, '$.parents')) AS parent
            WHERE records.kind = 'noteVersion' AND json_extract(records.fields, '$.noteId') = ${version.noteId}
              AND parent.value = ${record.id} LIMIT 1`;
          if (children[0] !== undefined && !version.superseded) {
            merged = { fields: { ...merged.fields, superseded: true }, clocks: { ...merged.clocks, superseded: by } };
          }
        }
        const synced = options.fromCloud === true && sameClocks(merged.clocks, record.clocks);
        yield* write(record.kind, record.id, merged, (seq += 1), synced);
      }
      if (seq !== start) yield* setMeta("head", String(seq));
      return [start, seq] as const;
    }).pipe(sql.withTransaction);
    if (after !== before) yield* announcer.announce(after);
    return { before, head: after };
  });

  const load = Effect.fn("Records.load")(function* (wanted: ReadonlyArray<Kind>) {
    const rows = yield* sql<Row>`SELECT * FROM records WHERE ${sql.in("kind", wanted)}`;
    return applyDeltas(emptyReplica, rows.map(toDelta)).state;
  });

  const act = Effect.fn("Records.act")(function* (
    wanted: ReadonlyArray<Kind>,
    rule: (state: HubState, now: number) => Changes,
  ) {
    const state = yield* load(wanted);
    const now = yield* Clock.currentTimeMillis;
    const changes = rule(state, now);
    if (changes.length > 0) {
      // Our own clock follows the ones we accepted, so it can't be too far ahead.
      yield* push(stamp(changes, clock, now)).pipe(Effect.catchTags({ ClockAhead: Effect.die }));
    }
    return state;
  });

  const takePage = (rows: ReadonlyArray<Row>) => {
    let bytes = 0;
    let count = 0;
    for (const row of rows) {
      bytes += row.fields.length + row.clocks.length;
      if (count > 0 && bytes > PAGE_BYTES) break;
      count += 1;
    }
    return rows.slice(0, count);
  };

  const pull = Effect.fn("Records.pull")(function* (options: { since: number; withHistory: boolean; withDeleted?: boolean }) {
    // Read the head first: a change that lands in between is then pulled again instead of missed.
    const current = yield* head;
    // A cursor from before the database was replaced means nothing here, so start over.
    const since = options.since > current ? 0 : options.since;
    const skipOld = since === 0 && !options.withHistory ? 1 : 0;
    // What belongs to a deleted project isn't deleted itself, so a client has to know of the project.
    const skipDeleted = skipOld === 1 && options.withDeleted !== true ? 1 : 0;
    const longGone = (yield* Clock.currentTimeMillis) - (BIN_DAYS + 1) * DAY_MS;
    const rows = yield* sql<Row>`
      SELECT * FROM records WHERE seq > ${since}
        AND NOT (${skipOld} = 1 AND kind = 'noteVersion' AND json_extract(fields, '$.superseded') = 1)
        AND NOT (${skipDeleted} = 1 AND kind NOT IN ('project', 'note', 'task') AND coalesce(json_extract(fields, '$.deletedAt'), ${longGone}) < ${longGone})
      ORDER BY seq LIMIT ${PAGE_ROWS}`;
    const page = takePage(rows);
    const more = page.length < rows.length || rows.length === PAGE_ROWS;
    return {
      records: page.map(toDelta),
      cursor: more ? (page.at(-1)?.seq ?? current) : Math.max(current, page.at(-1)?.seq ?? 0),
      more,
    };
  });

  const noteHistory = Effect.fn("Records.noteHistory")(function* (noteId: string) {
    const rows = yield* sql<Row>`
      SELECT * FROM records WHERE kind = 'noteVersion' AND json_extract(fields, '$.noteId') = ${noteId}
      ORDER BY json_extract(fields, '$.createdAt') DESC LIMIT 200`;
    return rows.map((row) => ({ ...(JSON.parse(row.fields) as NoteVersion), id: row.id }));
  });

  const unsynced = Effect.gen(function* () {
    const rows = yield* sql<Row>`SELECT * FROM records WHERE synced = 0 ORDER BY seq LIMIT ${PAGE_ROWS}`;
    const page = takePage(rows);
    return {
      records: page.map(toDelta),
      seqs: page.map((row) => row.seq),
      cursor: page.at(-1)?.seq ?? 0,
      more: page.length < rows.length || rows.length === PAGE_ROWS,
    };
  }).pipe(Effect.withSpan("Records.unsynced"));

  const countUnsynced = sql<{ count: number }>`SELECT count(*) AS count FROM records WHERE synced = 0`.pipe(
    Effect.map((rows) => rows[0]?.count ?? 0),
  );

  // A row that changed during the upload has a new seq, so it isn't marked and goes out again.
  const markSynced = Effect.fn("Records.markSynced")(function* (seqs: ReadonlyArray<number>) {
    yield* Effect.forEach(seqs, (seq) => sql`UPDATE records SET synced = 1 WHERE seq = ${seq}`, {
      discard: true,
    }).pipe(sql.withTransaction);
  });

  const hasContent = sql`SELECT 1 FROM records WHERE kind NOT IN ('device', 'settings') LIMIT 1`.pipe(Effect.map((rows) => rows.length > 0));

  const startOver = Effect.fn("Records.startOver")(function* (options: Parameters<Records["Service"]["startOver"]>[0]) {
    const after = yield* Effect.gen(function* () {
      if (options.ifHead !== undefined && options.ifHead !== (yield* head)) return undefined;
      if (options.empty) {
        yield* sql`DELETE FROM records`;
        // Further than any client is, so that each of them asks, and hears that this is another hub.
        yield* setMeta("head", String((yield* head) + 1));
      } else yield* sql`UPDATE records SET synced = 0`;
      for (const [key, value] of Object.entries(options.meta)) yield* setMeta(key, value);
      return yield* head;
    }).pipe(sql.withTransaction);
    if (after === undefined) return false;
    if (options.empty) yield* announcer.announce(after);
    return true;
  });

  const collectGarbage = Effect.fn("Records.collectGarbage")(function* (options: { keepUnsynced: boolean }) {
    const now = yield* Clock.currentTimeMillis;
    const cutoff = now - BIN_DAYS * DAY_MS;
    const old = yield* sql<Row & { synced: number }>`
      SELECT * FROM records WHERE kind NOT IN ('device', 'settings')`;
    const parsed = old.map((row) => ({ row, fields: JSON.parse(row.fields) as Record<string, unknown> }));
    const forgotten = now - REMEMBER_DAYS * DAY_MS;
    const gone = new Set<string>();
    /** Gone from the bin, but other devices may not have heard of it yet. */
    const remembered = new Set<string>();
    for (const { row, fields } of parsed) {
      const { deletedAt } = fields;
      if (typeof deletedAt !== "number" || deletedAt >= cutoff) continue;
      gone.add(`${row.kind}:${row.id}`);
      if (deletedAt >= forgotten) remembered.add(`${row.kind}:${row.id}`);
    }
    // What belongs to something removed goes with it. Two rounds: project → note → version.
    const owners = [["projectId", "project"], ["noteId", "note"], ["taskId", "task"]] as const;
    for (let round = 0; round < 2; round += 1) {
      for (const { row, fields } of parsed) {
        // A task that came from a note outlives the note.
        const owned = owners.some(
          ([field, kind]) => !(row.kind === "task" && field === "noteId") && gone.has(`${kind}:${String(fields[field])}`),
        );
        if (!owned) continue;
        gone.add(`${row.kind}:${row.id}`);
        const isRemembered = owners.some(([field, kind]) => remembered.has(`${kind}:${String(fields[field])}`));
        if (isRemembered && row.kind !== "noteVersion") remembered.add(`${row.kind}:${row.id}`);
      }
    }
    // Old texts: all from two days, then one per day for 30 days.
    const seenDays = new Set<string>();
    for (const { row, fields } of parsed.sort((a, b) => Number(b.fields["createdAt"]) - Number(a.fields["createdAt"]))) {
      if (row.kind !== "noteVersion" || fields["superseded"] !== true) continue;
      const createdAt = Number(fields["createdAt"]);
      if (createdAt > now - 2 * DAY_MS) continue;
      const day = `${String(fields["noteId"])}:${dayOf(createdAt)}`;
      if (createdAt < cutoff || seenDays.has(day)) gone.add(`noteVersion:${row.id}`);
      seenDays.add(day);
    }
    const removable = parsed.filter(
      ({ row }) => gone.has(`${row.kind}:${row.id}`) && !remembered.has(`${row.kind}:${row.id}`) && !(options.keepUnsynced && row.synced === 0),
    );
    yield* Effect.forEach(
      removable,
      ({ row }) => sql`DELETE FROM records WHERE kind = ${row.kind} AND id = ${row.id} AND seq = ${row.seq}`,
      { discard: true },
    ).pipe(sql.withTransaction);
    return removable.length;
  });

  return Records.of({
    database,
    head,
    pull,
    push,
    act,
    load,
    noteHistory,
    unsynced,
    countUnsynced,
    markSynced,
    hasContent,
    startOver,
    collectGarbage,
    getMeta,
    setMeta,
  });
});

export const layer = Layer.effect(Records, make);
