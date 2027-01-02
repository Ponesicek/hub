import { Delta, kinds, type Change, type Kind } from "@hub/contracts/model";
import { OtherHub, type Backup } from "@hub/contracts/rpc";
import { DAY_MS } from "@hub/domain/days";
import { currentVersions, noteVersions } from "@hub/domain/notes";
import { saveNote } from "@hub/domain/rules";
import { applyDeltas, emptyReplica, type HubState } from "@hub/domain/state";
import { keptPictures } from "@hub/domain/views";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";

import { Identity } from "./Identity.ts";
import { ObjectStore, type ObjectStoreError } from "./ObjectStore.ts";
import { Records } from "./Records.ts";
import { Server } from "./Server.ts";

const KEPT_BACKUPS = 30;
const PREFIX = "backups/";
const backupName = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json\.gz$/;

export class BackupUnreadable extends Schema.TaggedError<BackupUnreadable>()("BackupUnreadable", {
  name: Schema.String,
}) {
  override get message(): string {
    return `Backup ${this.name} is missing or damaged`;
  }
}

const BackupFile = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), hubId: Schema.optionalKey(Schema.NullOr(Schema.String)), records: Schema.Array(Delta) }),
);

/** What a backup brings back as it was. Every kind is here, so that a new one can't be forgotten. */
const restores: Record<Kind, boolean> = {
  project: true,
  task: true,
  note: true,
  // Restored as a new version on top, so that the text it replaces is kept.
  noteVersion: false,
  attachment: true,
  link: true,
  label: true,
  checkout: true,
  settings: true,
  // These say what happened outside the hub, and that's still true.
  device: false,
  commit: false,
};

type Failure = SqlError | ObjectStoreError;

export class Maintenance extends Context.Service<
  Maintenance,
  {
    readonly listBackups: Effect.Effect<ReadonlyArray<Backup>, Failure>;
    readonly backUp: Effect.Effect<Backup, Failure>;
    /** Brings back everything the backup has. Things added since then stay, so it has to be of this hub. */
    readonly restore: (name: string) => Effect.Effect<number, Failure | BackupUnreadable | OtherHub>;
    readonly removeBackups: Effect.Effect<void, Failure>;
    /** Backs up and cleans up, unless that already happened in the last day. */
    readonly nightly: Effect.Effect<void, Failure>;
  }
>()("@hub/server-core/Maintenance") {}

/** The changes that turn `state` back into what the backup held, leaving newer things alone. */
export const restoreChanges = (
  state: HubState,
  saved: HubState,
  author: string,
  now: number,
): ReadonlyArray<Change> => {
  const changes: Array<Change> = [];
  for (const kind of kinds.filter((item) => restores[item])) {
    for (const [id, record] of saved[kind]) {
      const current = state[kind].get(id) as Record<string, unknown> | undefined;
      const fields: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(record)) {
        // What's here keeps its short id, also when the backup is from before it had one.
        if (name === "id" || ((name === "numbers" || name === "keys") && current !== undefined)) continue;
        if (current === undefined || JSON.stringify(current[name]) !== JSON.stringify(value)) fields[name] = value;
      }
      if (Object.keys(fields).length > 0) changes.push({ kind, id, fields } as Change);
    }
  }
  // An old hand-over that was still waiting must not start a thread now.
  const safe = changes.map((change): Change => {
    if (change.kind !== "task") return change;
    const status = saved.task.get(change.id)?.handoff?.status;
    return status === "queued" || status === "starting"
      ? { ...change, fields: { ...change.fields, place: "next", handoff: null } }
      : change;
  });
  for (const noteId of saved.note.keys()) {
    const body = noteVersions(saved, noteId)[0]?.body;
    const current = currentVersions([...state.noteVersion.values()].filter((item) => item.noteId === noteId));
    if (body === undefined || (current.length === 1 && current[0]?.body === body)) continue;
    safe.push(...saveNote(noteId, current.map((item) => item.id), body, author, now));
  }
  return safe;
};

const make = Effect.gen(function* () {
  const records = yield* Records;
  const objects = yield* ObjectStore;
  const identity = yield* Identity;
  const server = yield* Server;

  const listBackups = objects.list(PREFIX).pipe(
    Effect.map((found) =>
      found
        .map(({ key, size, modifiedAt }) => ({ name: key.slice(PREFIX.length), size, at: modifiedAt }))
        .filter(({ name }) => backupName.test(name))
        .sort((a, b) => (a.name < b.name ? 1 : -1)),
    ),
  );

  const backUp = Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const all: Array<Delta> = [];
    let cursor = 0;
    let more = true;
    while (more) {
      const page = yield* records.pull({ since: cursor, withHistory: true });
      all.push(...page.records);
      ({ cursor, more } = page);
    }
    const name = `${new Date(at).toISOString().slice(0, 19).replaceAll(":", "-")}.json.gz`;
    const bytes = gzipSync(strToU8(JSON.stringify({ version: 1, hubId: yield* identity.current, records: all })));
    yield* objects.put(PREFIX + name, new Uint8Array(bytes));
    const old = (yield* listBackups).slice(KEPT_BACKUPS);
    yield* Effect.forEach(old, (backup) => objects.remove(PREFIX + backup.name), { discard: true });
    return { name, size: bytes.byteLength, at };
  }).pipe(Effect.withSpan("Maintenance.backUp"));

  const restore = Effect.fn("Maintenance.restore")(function* (name: string) {
    const bytes = backupName.test(name) ? yield* objects.get(PREFIX + name) : Option.none();
    if (Option.isNone(bytes)) return yield* new BackupUnreadable({ name });
    const text = yield* Effect.try({
      try: () => strFromU8(gunzipSync(bytes.value)),
      catch: () => new BackupUnreadable({ name }),
    });
    const file = yield* Schema.decodeEffect(BackupFile)(text).pipe(
      Effect.mapError(() => new BackupUnreadable({ name })),
    );
    yield* identity.check(file.hubId ?? undefined);
    const saved = applyDeltas(emptyReplica, file.records as ReadonlyArray<Delta>).state;
    const author = yield* server.name;
    let restored = 0;
    yield* records.act(kinds, (state, now) => {
      const changes = restoreChanges(state, saved, author, now);
      restored = changes.length;
      return changes;
    });
    return restored;
  });

  const removeUnusedFiles = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const used = keptPictures(yield* records.load(["attachment", "task", "note", "project"]), now);
    const unused = (yield* objects.list("files/")).filter(
      // A picture is uploaded just before its record is saved, so leave recent ones alone.
      ({ key, modifiedAt }) => !used.has(key.slice("files/".length)) && modifiedAt < now - DAY_MS,
    );
    yield* Effect.forEach(unused, ({ key }) => objects.remove(key), { discard: true });
  }).pipe(Effect.withSpan("Maintenance.removeUnusedFiles"));

  const nightly = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const last = Number(Option.getOrElse(yield* records.getMeta("nightly.at"), () => "0"));
    if (now - last < DAY_MS - 60 * 60 * 1000) return;
    const head = String(yield* records.head);
    const backedUp = Option.getOrUndefined(yield* records.getMeta("nightly.head"));
    if (head !== "0" && head !== backedUp) yield* backUp;
    // While a cloud is connected, a deletion it hasn't heard about has to stay until it has.
    const keepUnsynced = Option.getOrElse(yield* records.getMeta("sync.url"), () => "") !== "";
    const removed = yield* records.collectGarbage({ keepUnsynced });
    yield* removeUnusedFiles;
    yield* records.setMeta("nightly.head", head);
    yield* records.setMeta("nightly.at", String(now));
    yield* Effect.logInfo("Nightly maintenance finished").pipe(Effect.annotateLogs({ removed }));
  }).pipe(Effect.withSpan("Maintenance.nightly"));

  const removeBackups = Effect.flatMap(listBackups, Effect.forEach((backup) => objects.remove(PREFIX + backup.name), { discard: true }));

  return Maintenance.of({ listBackups, backUp, restore, removeBackups, nightly });
});

export const layer = Layer.effect(Maintenance, make);
