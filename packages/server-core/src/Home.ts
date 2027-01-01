import { HomeProblem, type Machine, type Share } from "@hub/contracts/rpc";
import { newId } from "@hub/domain/ids";
import { updateHandoff } from "@hub/domain/rules";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { Records } from "./Records.ts";

/** A machine says every minute that it's on. Missing one of those doesn't mean much yet. */
const ON_FOR_MS = 150_000;
/** Longer than any machine is likely to keep a task that it was given. */
const CLAIMS_KEPT_MS = 400 * 86_400_000;

export interface Claim {
  readonly taskId: string;
  readonly deviceId: string;
  readonly requestedAt: number;
}

/** Where the home hub is. `fallback` always leads to it too, also when your domain doesn't work. */
export interface PublicAddress {
  readonly url: string | null;
  readonly fallback: string | null;
}

type Failure = HomeProblem | SqlError;

/**
 * What only one hub can know, so it isn't synced: which machines are on, who may start a task, where
 * the hub is, and what you share. A connected computer asks its home hub for all of it.
 */
export interface HomeService {
  readonly checkIn: (machine: Pick<Machine, "id" | "version" | "t3">) => Effect.Effect<void, Failure>;
  readonly machines: Effect.Effect<ReadonlyArray<Machine>, Failure>;
  /** True for one machine only, whatever else happens to the task at the same moment. */
  readonly claim: (claim: Claim) => Effect.Effect<boolean, Failure>;
  /** Gives a task that still waits to another machine. */
  readonly move: (claim: Claim & { readonly to: string }) => Effect.Effect<void, Failure>;
  readonly address: Effect.Effect<PublicAddress, Failure>;
  readonly setAddress: (address: PublicAddress) => Effect.Effect<void, Failure>;
  readonly share: (noteId: string) => Effect.Effect<Share, Failure>;
  readonly unshare: (noteId: string) => Effect.Effect<void, Failure>;
  readonly shares: Effect.Effect<ReadonlyArray<Share>, Failure>;
  /** Gives the home hub a new key if that's another server, and keeps this one connected to it. This server's own key is `Auth`'s. */
  readonly replaceKey: Effect.Effect<void, Failure>;
}

/** The home hub, which may be another server. */
export class Home extends Context.Service<Home, HomeService>()("@hub/server-core/Home") {}
/** What this server knows if it is the home hub itself. */
export class LocalHome extends Context.Service<
  LocalHome,
  HomeService & { readonly sharedNote: (token: string) => Effect.Effect<string | undefined, SqlError> }
>()("@hub/server-core/LocalHome") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const records = yield* Records;

  const checkIn: HomeService["checkIn"] = Effect.fn("Home.checkIn")(function* ({ id, version, t3 }) {
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO machines (id, version, t3, seenAt) VALUES (${id}, ${version}, ${t3 ? 1 : 0}, ${now})
      ON CONFLICT (id) DO UPDATE SET version = excluded.version, t3 = excluded.t3, seenAt = excluded.seenAt`;
  });

  const machines = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<{ id: string; version: string; t3: number; seenAt: number }>`SELECT * FROM machines`;
    return rows.map(({ id, version, t3, seenAt }) => ({ id, version, t3: t3 === 1, seenAt, isOn: now - seenAt < ON_FOR_MS }));
  });

  /** The hand-over as it is now, if it's still the one that was meant. */
  const waiting = Effect.fnUntraced(function* ({ taskId, deviceId, requestedAt }: Claim) {
    const task = (yield* records.load(["task"])).task.get(taskId);
    const isMeant = task?.place === "t3" && task.deletedAt === null && task.handoff?.deviceId === deviceId && task.handoff.requestedAt === requestedAt;
    return isMeant ? task : undefined;
  });
  const claimedBy = ({ taskId, requestedAt }: Claim) =>
    Effect.map(
      sql<{ deviceId: string }>`SELECT deviceId FROM claims WHERE taskId = ${taskId} AND requestedAt = ${requestedAt}`,
      (rows) => rows[0]?.deviceId,
    );
  const write = ({ taskId, requestedAt }: Claim, deviceId: string) =>
    sql`INSERT INTO claims (taskId, requestedAt, deviceId) VALUES (${taskId}, ${requestedAt}, ${deviceId})`;

  const claim: HomeService["claim"] = (wanted) =>
    Effect.gen(function* () {
      const by = yield* claimedBy(wanted);
      // It asked before, and didn't hear the answer.
      if (by !== undefined) return by === wanted.deviceId;
      const task = yield* waiting(wanted);
      if (task?.handoff?.status !== "queued") return false;
      yield* sql`DELETE FROM claims WHERE requestedAt < ${(yield* Clock.currentTimeMillis) - CLAIMS_KEPT_MS}`;
      yield* write(wanted, wanted.deviceId);
      return true;
    }).pipe(sql.withTransaction, Effect.withSpan("Home.claim"));

  const move: HomeService["move"] = ({ to, ...from }) =>
    Effect.gen(function* () {
      const task = yield* waiting(from);
      if (task?.handoff?.status !== "queued" || (yield* claimedBy(from)) !== undefined) {
        return yield* new HomeProblem({ message: "That machine has started it already." });
      }
      const known = yield* sql`SELECT 1 FROM machines WHERE id = ${from.deviceId}`;
      // It starts what it's given without asking anyone, so it may do that at any moment.
      if (known.length === 0 || task.handoff.from === from.deviceId) {
        return yield* new HomeProblem({ message: "That machine could still start it too. Put the task back in Next first, or update Hub there." });
      }
      yield* write(from, "");
      const now = yield* Clock.currentTimeMillis;
      yield* records.act(["task"], (state) => {
        const current = state.task.get(from.taskId);
        return current === undefined ? [] : updateHandoff(current, { deviceId: to, requestedAt: Math.max(now, from.requestedAt + 1) });
      });
    }).pipe(sql.withTransaction, Effect.withSpan("Home.move"));

  const read = (key: string) => Effect.map(records.getMeta(key), (value) => Option.getOrNull(Option.filter(value, (text) => text !== "")));
  const address = Effect.all({ url: read("public.url"), fallback: read("public.fallback") });
  const setAddress: HomeService["setAddress"] = Effect.fn("Home.setAddress")(function* ({ url, fallback }) {
    yield* records.setMeta("public.url", url ?? "");
    yield* records.setMeta("public.fallback", fallback ?? "");
  });

  const shares = sql<Share>`SELECT noteId, token, createdAt FROM shares ORDER BY createdAt DESC`;
  const share: HomeService["share"] = (noteId) =>
    Effect.gen(function* () {
      const [known] = yield* sql<Share>`SELECT noteId, token, createdAt FROM shares WHERE noteId = ${noteId}`;
      if (known !== undefined) return known;
      const note = (yield* records.load(["note"])).note.get(noteId);
      if (note === undefined || note.deletedAt !== null) return yield* new HomeProblem({ message: "Your hub doesn't have this document yet. Try again in a moment." });
      const made = { noteId, token: newId() + newId(), createdAt: yield* Clock.currentTimeMillis };
      yield* sql`INSERT INTO shares (noteId, token, createdAt) VALUES (${made.noteId}, ${made.token}, ${made.createdAt})`;
      return made;
    }).pipe(sql.withTransaction, Effect.withSpan("Home.share"));
  const unshare: HomeService["unshare"] = (noteId) => Effect.asVoid(sql`DELETE FROM shares WHERE noteId = ${noteId}`);
  const sharedNote = (token: string) => Effect.map(sql<{ noteId: string }>`SELECT noteId FROM shares WHERE token = ${token}`, (rows) => rows[0]?.noteId);

  return LocalHome.of({ checkIn, machines, claim, move, address, setAddress, share, unshare, shares, replaceKey: Effect.void, sharedNote });
});

export const layerLocal = Layer.effect(LocalHome, make);
/** For a server that is always the home hub. */
export const layerItself = Layer.effect(Home, Effect.map(LocalHome, (local) => Home.of(local)));
