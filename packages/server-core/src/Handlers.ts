import { SCHEMA_VERSION } from "@hub/contracts/model";
import { CoreRpcs, DeviceRpcs, NotOnThisServer, ServerProblem } from "@hub/contracts/rpc";
import * as Effect from "effect/Effect";

import { Agents } from "./Agents.ts";
import { Links } from "./Links.ts";
import { Maintenance } from "./Maintenance.ts";
import { Records } from "./Records.ts";
import { Server } from "./Server.ts";
import { VERSION } from "./Version.ts";

/** Clients learn which operation failed. The cause goes to the log. */
export const serverProblem =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ServerProblem, R> =>
    effect.pipe(
      Effect.tapCause((cause) => Effect.logError(`${operation} failed`, cause)),
      Effect.mapError(() => new ServerProblem({ operation })),
    );

export const layerCore = CoreRpcs.toLayer(
  Effect.gen(function* () {
    const server = yield* Server;
    const records = yield* Records;
    const links = yield* Links;
    const agents = yield* Agents;
    const maintenance = yield* Maintenance;
    return CoreRpcs.of({
      ServerInfo: () =>
        Effect.map(server.name, (name) => ({
          schemaVersion: SCHEMA_VERSION,
          version: VERSION,
          kind: server.kind,
          deviceId: server.deviceId,
          name,
        })),
      Pull: (options) => serverProblem("loading")(records.pull(options)),
      Push: ({ records: deltas }) =>
        records.push(deltas).pipe(
          Effect.map((cursor) => ({ cursor })),
          Effect.catchTags({
            SqlError: (error) => serverProblem("saving")(Effect.fail(error)),
          }),
        ),
      NameLink: ({ taskId }) => serverProblem("naming a link")(links.nameTask(taskId)),
      NoteHistory: ({ noteId }) => serverProblem("loading older versions")(records.noteHistory(noteId)),
      DescribeAgent: (question) => agents.describe(question),
      AllowAgent: (question) =>
        agents.allow(question).pipe(
          Effect.map((url) => ({ url })),
          Effect.catchTags({ SqlError: (error) => serverProblem("letting an agent in")(Effect.fail(error)) }),
        ),
      ListAgents: () => serverProblem("listing agents")(agents.list),
      RemoveAgent: ({ id }) => serverProblem("removing an agent")(agents.remove(id)),
      ListBackups: () => serverProblem("listing backups")(maintenance.listBackups),
      BackUpNow: () => serverProblem("backing up")(maintenance.backUp),
      RestoreBackup: ({ name }) =>
        serverProblem("restoring a backup")(Effect.map(maintenance.restore(name), (restored) => ({ restored }))),
    });
  }),
);

/** On Cloudflare there are no folders, programs or git to work with. */
export const layerNoDevice = DeviceRpcs.toLayer(
  Effect.sync(() => {
    const refuse = (operation: string) => () => Effect.fail(new NotOnThisServer({ operation }));
    return DeviceRpcs.of({
      OpenProject: refuse("OpenProject"),
      CheckFolder: refuse("CheckFolder"),
      LastCommit: refuse("LastCommit"),
      SendPrompt: refuse("SendPrompt"),
      GetDeviceSettings: refuse("GetDeviceSettings"),
      SaveDeviceSettings: refuse("SaveDeviceSettings"),
      CheckT3: refuse("CheckT3"),
      CheckGitHub: refuse("CheckGitHub"),
      GetSyncStatus: refuse("GetSyncStatus"),
      ConnectSync: refuse("ConnectSync"),
      DisconnectSync: refuse("DisconnectSync"),
      ListCloudflareAccounts: refuse("ListCloudflareAccounts"),
      SetUpCloudflare: refuse("SetUpCloudflare"),
      UpdateCloudflare: refuse("UpdateCloudflare"),
      GetPhoneLink: refuse("GetPhoneLink"),
      GetSetup: refuse("GetSetup"),
      FinishSetup: refuse("FinishSetup"),
      SetBackground: refuse("SetBackground"),
      SetSharing: refuse("SetSharing"),
    });
  }),
);
