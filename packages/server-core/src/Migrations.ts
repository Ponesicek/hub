import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * One table holds every kind of record, so there's one merge and one sync rule for all of them.
 * `seq` grows with every change and is what clients pull from. `synced` is 1 when the cloud is known
 * to have the row as it is.
 */
const createRecords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE records (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      fields TEXT NOT NULL,
      clocks TEXT NOT NULL,
      seq INTEGER NOT NULL,
      synced INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (kind, id)
    )`;
  yield* sql`CREATE UNIQUE INDEX records_seq ON records (seq)`;
  yield* sql`CREATE INDEX records_unsynced ON records (seq) WHERE synced = 0`;
  yield* sql`
    CREATE INDEX records_versions ON records (json_extract(fields, '$.noteId')) WHERE kind = 'noteVersion'`;
  yield* sql`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
  yield* sql`INSERT INTO meta (key, value) VALUES ('head', '0')`;
});

/** Agents that you let in. Each hub has its own, so they aren't records and aren't synced. */
const createAgents = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      clientId TEXT NOT NULL,
      redirectUri TEXT NOT NULL,
      challenge TEXT NOT NULL,
      code TEXT NOT NULL,
      codeUntil INTEGER NOT NULL,
      codeUsed INTEGER NOT NULL,
      refresh TEXT,
      refreshBefore TEXT,
      renewedAt INTEGER NOT NULL,
      createdAt INTEGER NOT NULL,
      usedAt INTEGER NOT NULL
    )`;
});

/** What only the home hub knows; see `Home.ts`. None of it is synced or backed up. */
const createHome = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE machines (id TEXT PRIMARY KEY, version TEXT NOT NULL, t3 INTEGER NOT NULL, seenAt INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE claims (taskId TEXT NOT NULL, requestedAt INTEGER NOT NULL, deviceId TEXT NOT NULL, PRIMARY KEY (taskId, requestedAt))`;
  yield* sql`CREATE TABLE shares (noteId TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, createdAt INTEGER NOT NULL)`;
});

export const layer = Layer.effectDiscard(
  Migrator.make({})({ loader: Migrator.fromRecord({ "0001_records": createRecords, "0002_agents": createAgents, "0003_home": createHome }) }),
);
