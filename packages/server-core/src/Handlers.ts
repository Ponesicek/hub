import { SCHEMA_VERSION } from "@hub/contracts/model";
import { CoreRpcs, DeviceRpcs, NotOnThisServer, ServerProblem } from "@hub/contracts/rpc";
import * as Effect from "effect/Effect";

import { Agents } from "./Agents.ts";
import { Identity } from "./Identity.ts";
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
    const identity = yield* Identity;
    const links = yield* Links;
    const agents = yield* Agents;
    const maintenance = yield* Maintenance;
    return CoreRpcs.of({
      ServerInfo: () =>
        // It can't fail, or an older client couldn't read the answer. Without its storage nothing else works either.
        Effect.all({ name: server.name, hubId: Effect.orDie(identity.current), formerHubIds: Effect.orDie(identity.former) }).pipe(
          Effect.map((found) => ({ schemaVersion: SCHEMA_VERSION, version: VERSION, kind: server.kind, deviceId: server.deviceId, ...found })),
        ),
      Pull: ({ hubId, ...options }) =>
        identity.check(hubId).pipe(
          Effect.andThen(Effect.all({ page: records.pull(options), hubId: identity.current })),
          Effect.map(({ page, hubId: current }) => ({ ...page, hubId: current })),
          Effect.catchTags({ SqlError: (error) => serverProblem("loading")(Effect.fail(error)) }),
        ),
      Push: ({ records: deltas, hubId }) =>
        identity.check(hubId).pipe(
          Effect.andThen(records.push(deltas)),
          Effect.map(({ before, head }) => ({ cursor: head, before })),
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
        maintenance.restore(name).pipe(
          Effect.map((restored) => ({ restored })),
          Effect.catchIf(
            (error) => error._tag !== "OtherHub",
            (error) => serverProblem("restoring a backup")(Effect.fail(error)),
          ),
        ),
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
      ChooseData: refuse("ChooseData"),
      DisconnectSync: refuse("DisconnectSync"),
      ListCloudflareAccounts: refuse("ListCloudflareAccounts"),
      SetUpCloudflare: refuse("SetUpCloudflare"),
      UpdateCloudflare: refuse("UpdateCloudflare"),
      GetPhoneLink: refuse("GetPhoneLink"),
      GetSetup: refuse("GetSetup"),
      FinishSetup: refuse("FinishSetup"),
      SetBackground: refuse("SetBackground"),
      SetLocalPort: refuse("SetLocalPort"),
      SetHosting: refuse("SetHosting"),
      ClosePlain: refuse("ClosePlain"),
    });
  }),
);
