import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { Delta, Id, Instant, NoteVersion } from "./model.ts";

/** The server's own storage or network failed. Details stay in its log. */
export class ServerProblem extends Schema.TaggedError<ServerProblem>()("ServerProblem", {
  operation: Schema.String,
}) {
  override get message(): string {
    return `The server couldn't finish this (${this.operation}).`;
  }
}

/** A change was stamped far in the future, which would beat every later edit. */
export class ClockAhead extends Schema.TaggedError<ClockAhead>()("ClockAhead", {
  aheadMs: Schema.Int,
}) {
  override get message(): string {
    return "This device's clock is far ahead. Set the right time, then try again.";
  }
}

/** The server has other data than the client expects: another hub answers at this address now. */
export class OtherHub extends Schema.TaggedError<OtherHub>()("OtherHub", {}) {
  override get message(): string {
    return "Another hub answers at this address now.";
  }
}

/** The home hub can't do it, or can't be reached. The message says which. */
export class HomeProblem extends Schema.TaggedError<HomeProblem>()("HomeProblem", { message: Schema.String }) {}

/** Asked of a server that can't do it, such as opening a folder on Cloudflare. */
export class NotOnThisServer extends Schema.TaggedError<NotOnThisServer>()("NotOnThisServer", {
  operation: Schema.String,
}) {
  override get message(): string {
    return "Only the hub on your computer can do this.";
  }
}

export class DeviceProblem extends Schema.TaggedError<DeviceProblem>()("DeviceProblem", {
  reason: Schema.Literals([
    "no-folder",
    "folder-missing",
    "command-failed",
    "command-missing",
    "bad-address",
    "wrong-key",
    "unreachable",
    "server-too-old",
    "cloudflare",
    "other-hub",
  ]),
  message: Schema.String,
}) {}

export const ServerInfo = Schema.Struct({
  schemaVersion: Schema.Int,
  /** The release it comes from, such as "0.2.0". */
  version: Schema.String,
  kind: Schema.Literals(["device", "cloud"]),
  deviceId: Schema.NullOr(Id),
  name: Schema.String,
  /**
   * Which set of data it has, whatever its address is. Null while it has none, and missing from a
   * server that's older than this.
   */
  hubId: Schema.optionalKey(Schema.NullOr(Id)),
  /** Sets of data that became part of this one. */
  formerHubIds: Schema.optionalKey(Schema.Array(Id)),
  /** Another hub's data took the place of what was here, so a copy that can't say whose it is may be the old one's. */
  replaced: Schema.optionalKey(Schema.Boolean),
  /** Which database has the data. A new one has to be told everything again, also under the same id. */
  database: Schema.optionalKey(Id),
  /** Where this hub wants to be found, such as your own domain. */
  address: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Another address of this same server, for when that one doesn't work. */
  fallback: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ServerInfo = typeof ServerInfo.Type;

export const PullResult = Schema.Struct({
  records: Schema.Array(Delta),
  cursor: Schema.Int,
  more: Schema.Boolean,
  hubId: Schema.optionalKey(Schema.NullOr(Id)),
});
export type PullResult = typeof PullResult.Type;

export const Backup = Schema.Struct({ name: Schema.String, size: Schema.Int, at: Instant });
export type Backup = typeof Backup.Type;

export const SyncStatus = Schema.Struct({
  state: Schema.Literals(["off", "updating", "syncing", "synced", "offline", "problem"]),
  url: Schema.NullOr(Schema.String),
  lastSyncedAt: Schema.NullOr(Instant),
  waiting: Schema.Int,
  problem: Schema.NullOr(Schema.String),
  /** The other hub's version, once it has answered. */
  version: Schema.NullOr(Schema.String),
  /** This computer has a Cloudflare token for that hub, and puts new versions on it. */
  updates: Schema.Boolean,
  /** That hub has other data than this computer, and someone has to say what should happen. */
  asksAboutData: Schema.Boolean,
  /** That hub doesn't accept the key that this computer has, and someone has to enter its new one. */
  asksForKey: Schema.Boolean,
  /** It's on Cloudflare, so a computer with its token puts new versions there. */
  onCloudflare: Schema.Boolean,
  /** It has an address of its own choosing, such as your domain, and `url` is that one. */
  ownDomain: Schema.Boolean,
  /** Your domain doesn't lead to it now, so this computer uses the other address. */
  usesFallback: Schema.Boolean,
});
export type SyncStatus = typeof SyncStatus.Type;

export const CloudflareAccount = Schema.Struct({ id: Schema.String, name: Schema.String });
export type CloudflareAccount = typeof CloudflareAccount.Type;

/**
 * Cloudflare's page for a new token, with everything filled in. The hub changes Workers, and reads
 * which accounts there are.
 */
export const CLOUDFLARE_TOKEN_PAGE = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([
    { key: "workers_scripts", type: "edit" },
    { key: "account_settings", type: "read" },
  ]),
)}&accountId=*&zoneId=all&name=Hub`;

/** The same for a domain of your own, which needs to see your domains and point one at the hub. */
export const CLOUDFLARE_DOMAIN_TOKEN_PAGE = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([
    { key: "workers_scripts", type: "edit" },
    { key: "account_settings", type: "read" },
    { key: "zone", type: "read" },
    { key: "workers_routes", type: "edit" },
  ]),
)}&accountId=*&zoneId=all&name=Hub`;

/** A domain in the Cloudflare account. */
export const Zone = Schema.Struct({ id: Schema.String, name: Schema.String });
export type Zone = typeof Zone.Type;

/** Where a hub is, and the key that opens it. */
export const Address = Schema.Struct({ url: Schema.String, key: Schema.String });
export type Address = typeof Address.Type;

/** When both hubs have data: take the other one's and set this computer's aside, or put both together. */
export const DataChoice = Schema.Literals(["replace", "combine"]);
export type DataChoice = typeof DataChoice.Type;

export const DeviceSettings = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  /** Program and arguments, without a shell. The project's folder is added at the end. */
  editorCommand: Schema.String.check(Schema.isMaxLength(1000)),
  t3Command: Schema.String.check(Schema.isMaxLength(1000)),
  /** `provider/model` for projects without a default model in T3 Code. Empty means not chosen. */
  t3Model: Schema.String.check(Schema.isPattern(/^([\w.-]+\/[\w.:/[\]-]+)?$/), Schema.isMaxLength(200)),
});
export type DeviceSettings = typeof DeviceSettings.Type;

export const FolderCheck = Schema.Struct({
  exists: Schema.Boolean,
  isGitRepo: Schema.Boolean,
  repoUrl: Schema.NullOr(Schema.String),
});

/** What the first start asks about this computer. All of it can be changed later in Settings. */
export const Setup = Schema.Struct({
  done: Schema.Boolean,
  /** Runs from login on, so the browser and T3 Code don't need the desktop app. */
  background: Schema.Struct({ supported: Schema.Boolean, on: Schema.Boolean }),
  /** The port on this computer, for your browser and for agents here. The desktop app doesn't need it. */
  local: Schema.Struct({ on: Schema.Boolean, port: Schema.Int }),
  /** Lets your other devices in through Tailscale, with HTTPS. The key is only given while it's on. */
  hosting: Schema.Struct({
    on: Schema.Boolean,
    address: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
    key: Schema.NullOr(Schema.String),
  }),
  /** Lets other devices in over plain HTTP. It can only be turned off. The key is only given while it's on. */
  plain: Schema.Struct({ on: Schema.Boolean, addresses: Schema.Array(Schema.String), key: Schema.NullOr(Schema.String) }),
  /** New projects in T3 Code on this computer come into the hub by themselves. */
  followsT3: Schema.Boolean,
});
export type Setup = typeof Setup.Type;

/** Why an agent can't be let in, in words for the page that asks you about it. */
export class AgentProblem extends Schema.TaggedError<AgentProblem>()("AgentProblem", { message: Schema.String }) {}

/** What an agent's client wrote into the address of `/connect`, and the address that the hub has there. */
export const AgentQuestion = Schema.Struct({ origin: Schema.String, query: Schema.String.check(Schema.isMaxLength(20_000)) });
export type AgentQuestion = typeof AgentQuestion.Type;

/** An agent that you let in. */
export const Agent = Schema.Struct({
  id: Id,
  /** What it calls itself. Nobody checks that, so always show the place with it. */
  name: Schema.String,
  place: Schema.String,
  createdAt: Instant,
  usedAt: Instant,
});
export type Agent = typeof Agent.Type;

/** Which hub the client has a copy of. Older clients don't say. */
const expected = { hubId: Schema.optionalKey(Id) };

/** A computer that runs the hub, as the home hub last heard of it. Older ones never say anything. */
export const Machine = Schema.Struct({ id: Id, version: Schema.String, t3: Schema.Boolean, seenAt: Instant, isOn: Schema.Boolean });
export type Machine = typeof Machine.Type;

/** A document that anyone with the link can read, at `/s/<token>` on the home hub. */
export const Share = Schema.Struct({ noteId: Id, token: Schema.String, createdAt: Instant });
export type Share = typeof Share.Type;

const homeError = Schema.Union([HomeProblem, ServerProblem]);

/** What every backend answers, on a device and on Cloudflare. */
export const CoreRpcs = RpcGroup.make(
  Rpc.make("ServerInfo", { success: ServerInfo }),
  Rpc.make("Pull", {
    /** `withDeleted` is for whoever has an old copy, and may not know yet that something in it is gone. */
    payload: { since: Schema.Int, withHistory: Schema.Boolean, withDeleted: Schema.optionalKey(Schema.Boolean), ...expected },
    success: PullResult,
    error: Schema.Union([ServerProblem, OtherHub]),
  }),
  Rpc.make("Push", {
    payload: { records: Schema.Array(Delta), ...expected },
    /** `before` is how far the server was until now. Whoever had seen all of that has now seen it up to `cursor`. */
    success: Schema.Struct({ cursor: Schema.Int, before: Schema.optionalKey(Schema.Int) }),
    error: Schema.Union([ServerProblem, ClockAhead, OtherHub]),
  }),
  Rpc.make("NameLink", { payload: { taskId: Id }, error: ServerProblem }),
  Rpc.make("NoteHistory", {
    payload: { noteId: Id },
    success: Schema.Array(Schema.Struct({ id: Id, ...NoteVersion.fields })),
    error: ServerProblem,
  }),
  Rpc.make("DescribeAgent", {
    payload: AgentQuestion.fields,
    success: Schema.Struct({ name: Schema.String, place: Schema.String, refuseUrl: Schema.String }),
    error: AgentProblem,
  }),
  Rpc.make("AllowAgent", {
    payload: AgentQuestion.fields,
    success: Schema.Struct({ url: Schema.String }),
    error: Schema.Union([AgentProblem, ServerProblem]),
  }),
  Rpc.make("ListAgents", { success: Schema.Array(Agent), error: ServerProblem }),
  Rpc.make("RemoveAgent", { payload: { id: Id }, error: ServerProblem }),
  // What only the home hub knows. A connected computer passes these on to it.
  Rpc.make("CheckIn", {
    /** With the ids of hubs that were combined with this one where the machine is, so that their copies count everywhere. */
    payload: { id: Id, version: Schema.String, t3: Schema.Boolean, formerHubIds: Schema.optionalKey(Schema.Array(Id)) },
    error: homeError,
  }),
  Rpc.make("ListMachines", { success: Schema.Array(Machine), error: homeError }),
  /** Asks to start a task's thread. Only one machine is ever told yes. */
  Rpc.make("ClaimHandoff", {
    payload: { taskId: Id, deviceId: Id, requestedAt: Instant },
    success: Schema.Struct({ granted: Schema.Boolean }),
    error: homeError,
  }),
  Rpc.make("MoveHandoff", { payload: { taskId: Id, deviceId: Id, requestedAt: Instant, to: Id }, error: homeError }),
  Rpc.make("SetPublicAddress", {
    payload: { url: Schema.NullOr(Schema.String), fallback: Schema.NullOr(Schema.String) },
    error: homeError,
  }),
  Rpc.make("ShareNote", { payload: { noteId: Id }, success: Share, error: homeError }),
  Rpc.make("UnshareNote", { payload: { noteId: Id }, error: homeError }),
  Rpc.make("ListShares", { success: Schema.Array(Share), error: homeError }),
  Rpc.make("ListBackups", { success: Schema.Array(Backup), error: ServerProblem }),
  Rpc.make("BackUpNow", { success: Backup, error: ServerProblem }),
  Rpc.make("RestoreBackup", {
    payload: { name: Schema.String },
    success: Schema.Struct({ restored: Schema.Int }),
    error: Schema.Union([ServerProblem, OtherHub]),
  }),
);

const deviceError = Schema.Union([DeviceProblem, NotOnThisServer, ServerProblem]);

/** What only a computer can do: files, git, programs, and syncing to the cloud. */
export const DeviceRpcs = RpcGroup.make(
  Rpc.make("OpenProject", { payload: { projectId: Id }, error: deviceError }),
  Rpc.make("CheckFolder", { payload: { path: Schema.String }, success: FolderCheck, error: deviceError }),
  /** Gives a folder on this computer to its project: the one you name, or the one with its repository, or a new one. */
  Rpc.make("AddFolder", {
    payload: { path: Schema.String.check(Schema.isMaxLength(4096)), name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))) },
    success: Schema.Struct({ name: Schema.String, outcome: Schema.Literals(["known", "linked", "added"]) }),
    error: deviceError,
  }),
  /** Does that for what T3 Code has on this computer and this hub hasn't seen yet. Answers with the projects' names. */
  Rpc.make("ImportT3Projects", {
    success: Schema.Struct({ added: Schema.Array(Schema.String), linked: Schema.Array(Schema.String) }),
    error: deviceError,
  }),
  Rpc.make("LastCommit", {
    payload: { projectId: Id },
    success: Schema.NullOr(Schema.String),
    error: deviceError,
  }),
  /** Starts a T3 Code thread in the project's folder, without a task. The address is null when T3 Code didn't say it. */
  Rpc.make("SendPrompt", {
    payload: { projectId: Id, text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)) },
    success: Schema.Struct({ threadUrl: Schema.NullOr(Schema.String) }),
    error: deviceError,
  }),
  Rpc.make("GetDeviceSettings", { success: DeviceSettings, error: deviceError }),
  Rpc.make("SaveDeviceSettings", { payload: DeviceSettings.fields, error: deviceError }),
  Rpc.make("CheckT3", { success: Schema.Struct({ version: Schema.String }), error: deviceError }),
  Rpc.make("CheckGitHub", { success: Schema.Struct({ login: Schema.String }), error: deviceError }),
  Rpc.make("GetSyncStatus", { success: SyncStatus, error: deviceError }),
  /** Without a choice it fails with "other-hub" when both hubs have data, and changes nothing. */
  Rpc.make("ConnectSync", {
    payload: { url: Schema.String, key: Schema.String, choice: Schema.optionalKey(DataChoice) },
    error: deviceError,
  }),
  /** Answers `asksAboutData` for the hub that is connected already. */
  Rpc.make("ChooseData", { payload: { choice: DataChoice }, error: deviceError }),
  /** The home hub has a new key. Nothing else about the connection changes. */
  Rpc.make("EnterKey", { payload: { key: Schema.String }, error: deviceError }),
  Rpc.make("DisconnectSync", { error: deviceError }),
  Rpc.make("ListCloudflareAccounts", {
    payload: { token: Schema.String },
    success: Schema.Array(CloudflareAccount),
    error: deviceError,
  }),
  /** Puts a hub on Cloudflare and connects to it. If one is connected already, takes over updating it. */
  Rpc.make("SetUpCloudflare", {
    payload: { token: Schema.String, accountId: Schema.String },
    success: Address,
    error: deviceError,
  }),
  Rpc.make("UpdateCloudflare", { error: deviceError }),
  /** The domains that the hub's Cloudflare account has. With a token, that one is used and kept from then on. */
  Rpc.make("ListDomains", { payload: { token: Schema.optionalKey(Schema.String) }, success: Schema.Array(Zone), error: deviceError }),
  /** Puts the hub at a name in one of them, and waits until it answers there. */
  Rpc.make("SetDomain", { payload: { hostname: Schema.String, zone: Zone }, error: deviceError }),
  Rpc.make("RemoveDomain", { error: deviceError }),
  Rpc.make("GetPhoneLink", { success: Schema.NullOr(Schema.String), error: deviceError }),
  Rpc.make("GetSetup", { success: Setup, error: deviceError }),
  Rpc.make("FinishSetup", { error: deviceError }),
  Rpc.make("SetBackground", { payload: { on: Schema.Boolean }, success: Setup, error: deviceError }),
  Rpc.make("SetLocalPort", { payload: { on: Schema.Boolean }, success: Setup, error: deviceError }),
  Rpc.make("SetHosting", { payload: { on: Schema.Boolean }, success: Setup, error: deviceError }),
  Rpc.make("ClosePlain", { success: Setup, error: deviceError }),
  Rpc.make("FollowT3", { payload: { on: Schema.Boolean }, success: Setup, error: deviceError }),
);

export const HubRpcs = CoreRpcs.merge(DeviceRpcs);

/** Sent over `/api/live`. It carries no data: clients pull what they're missing. */
export const LiveMessage = Schema.Struct({ head: Schema.Int });
export type LiveMessage = typeof LiveMessage.Type;

export const SESSION_COOKIE = "hub_session";
