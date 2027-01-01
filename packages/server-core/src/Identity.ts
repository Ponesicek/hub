import { OtherHub } from "@hub/contracts/rpc";
import { newId } from "@hub/domain/ids";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { Records } from "./Records.ts";

export const HUB_ID = "hub.id";
export const FORMER_IDS = "hub.formerIds";
/** Set once another hub's data took the place of this one's. */
export const REPLACED = "hub.replaced";

/**
 * Which set of data this is, on every server that has a copy of it. An address can't say that: the
 * same hub can move, and another one can take its place.
 */
export class Identity extends Context.Service<
  Identity,
  {
    /** Null while there's no data, or while a connected computer hasn't heard it from the other hub yet. */
    readonly current: Effect.Effect<string | null, SqlError>;
    readonly former: Effect.Effect<ReadonlyArray<string>, SqlError>;
    readonly replaced: Effect.Effect<boolean, SqlError>;
    /**
     * Lets a client go on only if it has a copy of this hub. Older clients don't say what they have,
     * so once the data here was replaced, they can't go on.
     */
    readonly check: (expected: string | undefined) => Effect.Effect<void, OtherHub | SqlError>;
    /** Takes the id of the hub this one belongs to. */
    readonly become: (id: string) => Effect.Effect<void, SqlError>;
    /** Lets in who has a copy of a hub that was combined with this one, here or on another server of it. */
    readonly adopt: (ids: ReadonlyArray<string>) => Effect.Effect<void, SqlError>;
  }
>()("@hub/server-core/Identity") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const records = yield* Records;

  const saved = Effect.map(records.getMeta(HUB_ID), (value) => Option.getOrNull(Option.filter(value, (id) => id !== "")));
  const isConnected = Effect.map(records.getMeta("sync.url"), (url) => Option.getOrElse(url, () => "") !== "");
  /** Two requests may both find none, so the first one to write decides. */
  const keepFirst = (id: string) =>
    sql`INSERT INTO meta (key, value) VALUES (${HUB_ID}, ${id}) ON CONFLICT (key) DO NOTHING`.pipe(Effect.andThen(saved));

  const current = Effect.gen(function* () {
    const known = yield* saved;
    // A connected computer never makes one up: its data is the other hub's, which has or gets one.
    if (known !== null || (yield* isConnected) || !(yield* records.hasContent)) return known;
    return yield* keepFirst(newId());
  });

  const former = Effect.map(records.getMeta(FORMER_IDS), (value) => JSON.parse(Option.getOrElse(value, () => "[]")) as ReadonlyArray<string>);

  const adopt = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
    const known = yield* former;
    const id = yield* saved;
    const added = [...new Set(ids)].filter((other) => other !== id && !known.includes(other));
    if (added.length > 0) yield* records.setMeta(FORMER_IDS, JSON.stringify([...known, ...added]));
  });

  const replaced = Effect.map(records.getMeta(REPLACED), (value) => Option.getOrElse(value, () => "") === "1");

  const check = Effect.fnUntraced(function* (expected: string | undefined) {
    if (expected === undefined) {
      if (yield* replaced) return yield* new OtherHub();
      return;
    }
    const known = yield* current;
    if (known === expected) return;
    if (known === null) {
      // An empty hub becomes the one that the first computer brings.
      if (!(yield* isConnected)) yield* keepFirst(expected);
      return;
    }
    if (!(yield* former).includes(expected)) return yield* new OtherHub();
  });

  return Identity.of({ current, former, replaced, check, adopt, become: (id) => records.setMeta(HUB_ID, id) });
});

export const layer = Layer.effect(Identity, make);
