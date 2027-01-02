import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { SCHEMA_VERSION, type Delta } from "@hub/contracts/model";
import { CoreRpcs, DeviceProblem, HomeProblem, LiveMessage, type Address, type DataChoice, type ServerInfo, type SyncStatus, type Zone } from "@hub/contracts/rpc";
import { newId } from "@hub/domain/ids";
import { liveTasks } from "@hub/domain/rules";
import { keptPictures } from "@hub/domain/views";
import { isProof } from "@hub/server-core/Auth";
import { LocalHome, type Claim } from "@hub/server-core/Home";
import { FORMER_IDS, HUB_ID, Identity, REPLACED } from "@hub/server-core/Identity";
import { ObjectStore } from "@hub/server-core/ObjectStore";
import { Records } from "@hub/server-core/Records";
import { isOlder, VERSION } from "@hub/server-core/Version";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import type { SqlError } from "effect/sql/SqlError";

import { Aside } from "./Aside.ts";
import { DeviceConfig, randomKey } from "./DeviceConfig.ts";
import { DevicePreferences } from "./DevicePreferences.ts";
import { Hosting } from "./Hosting.ts";
import { Live } from "./Live.ts";
import { T3Code } from "./T3Code.ts";

/** How far this version has read the other hub. An older one left out fields it didn't know, so a new one reads everything once. */
const CURSOR = `sync.cursor:${SCHEMA_VERSION}`;
const REQUEST_TIMEOUT = "60 seconds";
/** Where the hub wants to be found. `sync.url` is the address that always works. */
const OWN_ADDRESS = "sync.address";
const RETRY_ADDRESS_MS = 5 * 60_000;
/** Which database the other hub has. Another one has to hear everything again. */
const DATABASE = "sync.database";
/** A key that we gave the home hub, until it's sure that it got it. Nobody else has it, so it can't be lost. */
const NEXT_KEY = "sync.nextKey";
/** A name that Cloudflare should still forget. */
const DETACHES = "sync.detach";
const RETRY_DETACH_MS = 5 * 60_000;
/** Hand-overs that were waiting when this computer left a hub, with that hub's database. */
const ELSEWHERE = "handoff.elsewhere";
/** The backups here are of the data that another hub's replaced. */
const OLD_BACKUPS = "backups.old";
/** Which of T3 Code's projects this hub has seen. Another hub's data hasn't. */
export const T3_PROJECTS = "t3.projects";
/** Someone may be writing while the data is set aside, and then the copy has to be made again. */
const COPIES_TO_TRY = 5;
/** Rounds come at least every minute, so this is once in each. */
const CHECK_IN_MS = 50_000;
/** How long to leave Cloudflare alone after an update failed. */
const UPDATE_PAUSE_MS = 30 * 60_000;

/** Plain http is fine where nobody else can listen: this computer, a home network, or Tailscale. */
export const isPrivateHost = (host: string): boolean =>
  host === "[::1]" ||
  !host.includes(".") ||
  /\.(ts\.net|local|home\.arpa)$/.test(host) ||
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);

export const parseAddress = (input: string): string | undefined => {
  const text = input.trim();
  const full = text.includes("://") ? text : `https://${text}`;
  if (!URL.canParse(full)) return undefined;
  const url = new URL(full);
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  return url.protocol === "https:" || isPrivateHost(url.hostname) ? url.origin : undefined;
};

/** Keeps this computer and your home hub the same. Everything works without it; it only catches up. */
export class Sync extends Context.Service<
  Sync,
  {
    readonly status: Effect.Effect<SyncStatus, SqlError>;
    /** Fails with "other-hub" when both have data and there's no choice yet. Nothing has changed then. */
    readonly connect: (url: string, key: string, choice?: DataChoice) => Effect.Effect<void, DeviceProblem | SqlError>;
    readonly chooseData: (choice: DataChoice) => Effect.Effect<void, DeviceProblem | SqlError>;
    /** Gives the home hub a new key, which signs out everyone else there. Does nothing when this computer is the home hub. */
    readonly replaceKey: Effect.Effect<void, DeviceProblem | SqlError>;
    /** Goes on with the key that someone else gave the home hub. */
    readonly enterKey: (key: string) => Effect.Effect<void, DeviceProblem | SqlError>;
    readonly disconnect: Effect.Effect<void, SqlError>;
    /** Whether only a hub that this computer has left since can say who starts it. */
    readonly isFromElsewhere: (claim: Claim) => Effect.Effect<boolean, SqlError>;
    /** Puts the hub on Cloudflare and connects to it, or takes over updating the one that's connected. */
    readonly setUp: (token: string, accountId: string) => Effect.Effect<Address, DeviceProblem | SqlError>;
    /** Puts this version on Cloudflare again. New ones go there by themselves. */
    readonly updateCloud: Effect.Effect<void, DeviceProblem | SqlError>;
    /** The home hub's address with the key in it, for opening it on a phone. */
    readonly phoneLink: Effect.Effect<string | null, SqlError>;
    readonly syncNow: Effect.Effect<void>;
    /** The home hub's version, and each new one. */
    readonly homeVersions: Stream.Stream<string>;
    readonly atHome: <A, E>(
      ask: (rpc: RpcClient.RpcClient<RpcGroup.Rpcs<typeof CoreRpcs>, RpcClientError>) => Effect.Effect<A, E>,
      here: Effect.Effect<A, HomeProblem | SqlError>,
    ) => Effect.Effect<A, HomeProblem | SqlError>;
    /** Finds out whether T3 Code is here, and tells the home hub when that changed. */
    readonly lookForT3: Effect.Effect<void>;
    readonly domains: (token?: string) => Effect.Effect<ReadonlyArray<Zone>, DeviceProblem | SqlError>;
    readonly setDomain: (hostname: string, zone: Zone) => Effect.Effect<void, DeviceProblem | SqlError>;
    readonly removeDomain: Effect.Effect<void, DeviceProblem | SqlError>;
    readonly run: Effect.Effect<never>;
  }
>()("@hub/server/Sync") {}

type Progress = Pick<SyncStatus, "state" | "lastSyncedAt" | "problem" | "version" | "asksAboutData" | "asksForKey">;
const off: Progress = { state: "off", lastSyncedAt: null, problem: null, version: null, asksAboutData: false, asksForKey: false };
const decodeLive = Schema.decodeUnknownResult(Schema.fromJsonString(LiveMessage));

const unreachable = () =>
  new DeviceProblem({ reason: "unreachable", message: "Couldn't reach your hub. Changes are sent when it's back." });
const wrongKey = () => new DeviceProblem({ reason: "wrong-key", message: "Your hub didn't accept this key." });
const otherHub = () =>
  new DeviceProblem({ reason: "other-hub", message: "That hub has other data than this computer. Choose what should happen with it." });

const make = Effect.gen(function* () {
  const webSocket = yield* Socket.WebSocketConstructor;
  const records = yield* Records;
  const objects = yield* ObjectStore;
  const live = yield* Live;
  const hosting = yield* Hosting;
  const config = yield* DeviceConfig;
  const t3 = yield* T3Code;
  const here = yield* LocalHome;
  let hasT3 = false;
  let checkInAt = 0;
  const identity = yield* Identity;
  const aside = yield* Aside;
  const preferences = yield* DevicePreferences;
  const http = yield* HttpClient.HttpClient;
  const progress = yield* SubscriptionRef.make(off);
  const wake = yield* Queue.sliding<void>(1);
  const oneAtATime = yield* Semaphore.make(1);
  const oneLookAtATime = yield* Semaphore.make(1);

  const remote = Effect.gen(function* () {
    const url = yield* records.getMeta("sync.url");
    const key = yield* records.getMeta("sync.key");
    return Option.isSome(url) && Option.isSome(key) && url.value !== ""
      ? Option.some<Address>({ url: url.value, key: key.value })
      : Option.none<Address>();
  });

  const signedIn = ({ key }: Address) => HttpClient.mapRequest(http, HttpClientRequest.bearerToken(key));
  const connection = yield* SubscriptionRef.make(yield* remote);

  const textOf = (key: string) => Effect.map(records.getMeta(key), Option.getOrElse(() => ""));
  let usesFallback = false;
  let tryAddressAt = 0;

  type Found = "ours" | "no-key" | "older" | "no-hub" | "unreachable";
  /** Finds out who answers at an address, without sending the key: whoever has it can show that. */
  const whoIsAt = Effect.fn("Sync.whoIsAt")(function* (url: string, key: string) {
    const nonce = randomKey();
    const ask = (path: string) =>
      http.get(`${url}${path}`).pipe(
        Effect.flatMap((response) => Effect.map(Effect.orElseSucceed(response.json, () => null), (body) => ({ status: response.status, body: body as { app?: unknown; proof?: unknown } | null }))),
        Effect.timeout("20 seconds"),
        Effect.option,
      );
    const proved = yield* ask(`/api/prove?nonce=${nonce}`);
    if (Option.isNone(proved)) return "unreachable" as Found;
    if (proved.value.status === 200 && proved.value.body?.app === "hub") {
      const isOurs = yield* Effect.promise(() => isProof(key, new URL(url).host, nonce, proved.value.body?.proof));
      return (isOurs ? "ours" : "no-key") as Found;
    }
    // Before 0.4.0 a hub couldn't prove anything.
    const health = yield* ask("/api/health");
    if (Option.isNone(health)) return "unreachable" as Found;
    return (health.value.body?.app === "hub" ? "older" : "no-hub") as Found;
  }, Effect.scoped);

  /** The address to use now: your own domain if the hub has one and it leads there, or else the one that always does. */
  const reach = Effect.fn("Sync.reach")(function* (target: Address) {
    const own = yield* textOf(OWN_ADDRESS);
    if (own !== "" && own !== target.url && Date.now() >= tryAddressAt) {
      if ((yield* whoIsAt(own, target.key)) === "ours") {
        usesFallback = false;
        return { ...target, url: own };
      }
      // Don't ask in every round, because an address that's gone can take long to fail.
      tryAddressAt = Date.now() + RETRY_ADDRESS_MS;
    }
    usesFallback = own !== "" && own !== target.url;
    yield* check(target);
    return target;
  });

  const clientFor = (target: Address) => HttpClient.mapRequest(signedIn(target), HttpClientRequest.prependUrl(target.url));

  /** Tells a wrong key, a wrong address and no connection apart, before any data moves. */
  const check = Effect.fn("Sync.check")(function* (target: Address) {
    const found = yield* whoIsAt(target.url, target.key);
    if (found === "ours") return;
    if (found === "unreachable") return yield* unreachable();
    if (found === "no-hub") return yield* new DeviceProblem({ reason: "bad-address", message: "There's no hub at this address." });
    if (found === "no-key") return yield* wrongKey();
    const allowed = yield* clientFor(target).get("/api/whoami").pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(unreachable),
    );
    if (allowed.status === 401) return yield* wrongKey();
    if (allowed.status >= 400) return yield* unreachable();
  }, Effect.scoped);

  const rpcFor = (target: Address) =>
    RpcClient.make(CoreRpcs).pipe(
      Effect.provide(
        RpcClient.layerProtocolHttp({ url: `${target.url}/api/rpc` }).pipe(
          Layer.provide(RpcSerialization.layerJson),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.filterStatusOk(signedIn(target)))),
        ),
      ),
    );

  const readTransferred = Effect.map(
    records.getMeta("sync.files"),
    (saved) => new Set<string>(Option.isSome(saved) ? (JSON.parse(saved.value) as ReadonlyArray<string>) : []),
  );

  /** Pictures never change, so each one moves at most once in either direction. */
  const syncFiles = Effect.fn("Sync.files")(function* (target: Address) {
    const transferred = yield* readTransferred;
    const wanted = keptPictures(yield* records.load(["attachment", "task", "note", "project"]), yield* Clock.currentTimeMillis);
    const pending = [...wanted].filter((hash) => !transferred.has(hash));
    if (pending.length === 0) return;
    const client = clientFor(target);
    for (const hash of pending) {
      const path = `/api/files/${hash}`;
      const local = yield* objects.get(`files/${hash}`);
      if (Option.isSome(local)) {
        const response = yield* client
          .put(path, { body: HttpBody.uint8Array(local.value) })
          .pipe(Effect.timeout(REQUEST_TIMEOUT));
        if (response.status >= 300) continue;
      } else {
        const response = yield* client.get(path).pipe(Effect.timeout(REQUEST_TIMEOUT));
        // The other device may not have uploaded it yet. The next round asks again.
        if (response.status !== 200) continue;
        yield* objects.put(`files/${hash}`, new Uint8Array(yield* response.arrayBuffer));
      }
      transferred.add(hash);
    }
    yield* records.setMeta("sync.files", JSON.stringify([...transferred].filter((hash) => wanted.has(hash))));
  }, Effect.scoped);

  /** A new address takes a moment to work everywhere, and so does a new version. */
  const waitForThisVersion = (target: Address) =>
    Effect.gen(function* () {
      yield* check(target);
      const rpc = yield* rpcFor(target);
      const { version } = yield* rpc.ServerInfo();
      if (version !== VERSION) return yield* unreachable();
    }).pipe(
      Effect.scoped,
      Effect.mapError(unreachable),
      Effect.retry(Schedule.spaced("2 seconds")),
      Effect.timeoutOrElse({
        duration: "2 minutes",
        orElse: () =>
          Effect.fail(
            new DeviceProblem({
              reason: "unreachable",
              message: "The hub is on Cloudflare, but its address doesn't work yet. Try again in a few minutes.",
            }),
          ),
      }),
    );

  /** Another computer may have put a newer version there. A hub that doesn't answer can't be newer. */
  const refuseIfNewer = Effect.fnUntraced(function* (target: Address) {
    const version = yield* rpcFor(target).pipe(
      Effect.flatMap((rpc) => rpc.ServerInfo()),
      Effect.timeout("10 seconds"),
      Effect.scoped,
      Effect.map((info) => info.version),
      Effect.orElseSucceed(() => VERSION),
    );
    if (!isOlder(VERSION, version)) return;
    return yield* new DeviceProblem({ reason: "cloudflare", message: "The hub on Cloudflare is newer. Update this computer first." });
  });

  let updateProblem: string | null = null;
  let updateAgainAt = 0;
  const putOnline = Effect.fn("Sync.putOnline")(function* (target: Address) {
    yield* SubscriptionRef.update(progress, (value) => ({ ...value, state: "updating" as const }));
    yield* hosting.update(target.url).pipe(Effect.andThen(waitForThisVersion(target)));
    updateProblem = null;
    yield* SubscriptionRef.update(progress, (value) => ({ ...value, version: VERSION }));
  });

  const seen = Effect.map(records.getMeta(CURSOR), (saved) => Number(Option.getOrElse(saved, () => "0")));

  const exchange = Effect.fn("Sync.exchange")(function* (target: Address) {
    const at = yield* reach(target);
    const rpc = yield* rpcFor(at);
    let info = yield* rpc.ServerInfo().pipe(Effect.timeout(REQUEST_TIMEOUT));
    yield* SubscriptionRef.update(progress, (value) => ({ ...value, version: info.version }));
    if (!isOlder(info.version, VERSION)) updateProblem = null;
    else if (Date.now() >= updateAgainAt && (yield* hosting.updates(target.url))) {
      yield* putOnline(target).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Couldn't update the hub on Cloudflare", error).pipe(
            Effect.andThen(
              Effect.sync(() => {
                updateProblem = `Couldn't put version ${VERSION} on Cloudflare. ${error.message}`;
                updateAgainAt = Date.now() + UPDATE_PAUSE_MS;
              }),
            ),
          ),
        ),
      );
      yield* SubscriptionRef.update(progress, (value) => ({ ...value, state: "syncing" as const }));
      info = yield* rpc.ServerInfo().pipe(Effect.timeout(REQUEST_TIMEOUT));
    }
    if (info.schemaVersion < SCHEMA_VERSION) {
      return yield* new DeviceProblem({
        reason: "server-too-old",
        message: updateProblem ?? "The hub you're connected to is older than this one. Update it first, on the computer that set it up.",
      });
    }
    yield* learnAddress(target, info);
    /** It may have nothing of what the one before it got. Merging makes it safe to send it all again. */
    const startOver = records.startOver({ empty: false, meta: { [CURSOR]: "0", "sync.files": "[]", [DATABASE]: info.database ?? "" } });
    const known = yield* textOf(DATABASE);
    if (info.database !== undefined && info.database !== known) yield* known === "" ? records.setMeta(DATABASE, info.database) : startOver;
    const theirs = info.hubId ?? null;
    const ours = yield* identity.current;
    if (theirs !== null && theirs !== ours) {
      if (ours !== null && info.formerHubIds?.includes(ours) !== true) return yield* otherHub();
      yield* identity.become(theirs);
      if (ours !== null) yield* identity.adopt([ours]);
    }
    // This computer's own windows, and computers that sync with it, may still have a copy of one of those.
    yield* identity.adopt(info.formerHubIds ?? []);
    // Both were empty when they met, so what was made here gives them their id.
    const hubId = (yield* identity.current) ?? ((yield* records.hasContent) ? newId() : null);
    const expected = hubId === null ? {} : { hubId };
    let cursor = yield* seen;
    for (let more = true; more; ) {
      const page = yield* rpc.Pull({ since: cursor, withHistory: true, ...expected }).pipe(Effect.timeout(REQUEST_TIMEOUT));
      if (page.hubId != null && page.hubId !== (yield* identity.current)) yield* identity.become(page.hubId);
      // It knew more before, so an older copy of its database is back.
      if (page.cursor < cursor) yield* startOver;
      yield* records.push(page.records as ReadonlyArray<Delta>, { fromCloud: true });
      ({ cursor, more } = page);
      // Saved after the records, so an interruption repeats a page and never skips one.
      yield* records.setMeta(CURSOR, String(cursor));
    }
    for (let more = true; more; ) {
      const page = yield* records.unsynced;
      if (page.records.length === 0) break;
      const pushed = yield* rpc.Push({ records: page.records, ...expected }).pipe(Effect.timeout(REQUEST_TIMEOUT));
      yield* records.markSynced(page.seqs);
      // Nobody else wrote in between, so what's new there is only what we sent.
      if (pushed.before === cursor) {
        ({ cursor } = pushed);
        yield* records.setMeta(CURSOR, String(cursor));
      }
      more = page.more;
    }
    yield* syncFiles(at);
    yield* detachOld(target);
    const now = Date.now();
    const formerHubIds = yield* identity.former;
    if (now < checkInAt && formerHubIds.every((id) => info.formerHubIds?.includes(id))) return;
    yield* rpc.CheckIn({ id: config.deviceId, version: VERSION, t3: hasT3, formerHubIds }).pipe(Effect.timeout(REQUEST_TIMEOUT));
    checkInAt = now + CHECK_IN_MS;
  }, Effect.scoped);

  /** The hub says where it wants to be found. We hear it from the server that we know, so we can trust it. */
  const learnAddress = Effect.fnUntraced(function* (target: Address, { address, fallback }: ServerInfo) {
    if (address === undefined) return;
    const own = address ?? "";
    // You typed in your domain. What always works is better to keep.
    if (own === target.url && fallback != null && (yield* whoIsAt(fallback, target.key)) === "ours") {
      yield* records.setMeta("sync.url", fallback);
      yield* records.setMeta(OWN_ADDRESS, own);
      yield* SubscriptionRef.set(connection, Option.some({ ...target, url: fallback }));
      return;
    }
    if (own === (yield* textOf(OWN_ADDRESS))) return;
    yield* records.setMeta(OWN_ADDRESS, own);
    tryAddressAt = 0;
    // So that it's used from now on, and Settings says so if it doesn't work.
    yield* Queue.offer(wake, undefined);
  });

  /** What only the home hub can answer: asks it there, or here if this computer isn't connected to another one. */
  const atHome: Sync["Service"]["atHome"] = (ask, here) =>
    Effect.gen(function* () {
      const target = yield* remote;
      if (Option.isNone(target)) return yield* here;
      const away = () => new HomeProblem({ message: "Your hub can't be reached now. Try again when it's back." });
      const at = yield* reach(target.value).pipe(Effect.catchTags({ DeviceProblem: () => Effect.fail(away()) }));
      const rpc = yield* rpcFor(at);
      return yield* ask(rpc).pipe(
        Effect.timeout("20 seconds"),
        Effect.mapError((error) => (error instanceof HomeProblem ? error : away())),
        Effect.catchDefect(() => Effect.fail(away())),
      );
    }).pipe(Effect.scoped);


  const toProblem = (error: unknown): Pick<Progress, "state" | "problem" | "asksAboutData" | "asksForKey"> => ({
    ...describe(error),
    asksForKey: error instanceof DeviceProblem && error.reason === "wrong-key",
    asksAboutData: error instanceof DeviceProblem && error.reason === "other-hub",
  });
  const describe = (error: unknown): Pick<Progress, "state" | "problem"> => {
    if (error instanceof DeviceProblem) {
      return { state: error.reason === "unreachable" ? "offline" : "problem", problem: error.message };
    }
    const tag = typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
    // It changed between two requests, so the next round finds out what it is now.
    if (tag === "OtherHub") return { state: "offline", problem: unreachable().message };
    if (tag === "ClockAhead" && error instanceof Error) return { state: "problem", problem: error.message };
    if (tag === "RpcClientError" || tag === "HttpClientError" || tag === "TimeoutError") {
      return { state: "offline", problem: unreachable().message };
    }
    return { state: "problem", problem: "Syncing failed. The hub's log says why." };
  };

  const syncNow = oneAtATime.withPermit(
    Effect.gen(function* () {
      const target = yield* remote;
      if (Option.isNone(target)) {
        yield* SubscriptionRef.set(progress, off);
        return;
      }
      yield* SubscriptionRef.update(progress, (value) => ({ ...value, state: "syncing" as const }));
      // Whoever disconnects doesn't wait for a hub that doesn't answer.
      const left = SubscriptionRef.changes(connection).pipe(Stream.filter(Option.isNone), Stream.runHead);
      if (Option.isSome(yield* Effect.raceFirst(Effect.as(Effect.flatMap(settleKey(target.value), exchange), Option.none()), left))) return;
      const now = yield* Clock.currentTimeMillis;
      yield* SubscriptionRef.update(progress, (value) => ({ ...value, state: "synced" as const, lastSyncedAt: now, problem: updateProblem, asksAboutData: false, asksForKey: false }));
    }).pipe(
      Effect.catch((error) =>
        Effect.logDebug("Sync failed", error).pipe(
          Effect.andThen(SubscriptionRef.update(progress, (value) => ({ ...value, ...toProblem(error) }))),
        ),
      ),
      Effect.catchDefect((defect) =>
        Effect.logError("Sync crashed", defect).pipe(
          Effect.andThen(SubscriptionRef.update(progress, (value) => ({ ...value, ...toProblem(defect) }))),
        ),
      ),
    ),
  );

  /** Goes on with a key that the home hub is known to have. */
  const takeKey = Effect.fnUntraced(function* (target: Address, key: string) {
    yield* records.setMeta("sync.key", key);
    yield* records.setMeta(NEXT_KEY, "");
    yield* hosting.keepKey(target.url, key).pipe(Effect.catch((error) => Effect.logWarning("Couldn't keep the hub's new key with its token", error)));
    const next = { ...target, key };
    // Someone may be disconnecting right now.
    yield* SubscriptionRef.update(connection, Option.map(() => next));
    return next;
  });
  /** Finds out whether a new key reached the home hub, when its answer didn't reach us. */
  const settleKey = Effect.fnUntraced(function* (target: Address) {
    const next = yield* textOf(NEXT_KEY);
    return next !== "" && (yield* whoIsAt(target.url, next)) === "ours" ? yield* takeKey(target, next) : target;
  });

  const replaceKey = oneAtATime.withPermit(
    Effect.gen(function* () {
      const known = yield* remote;
      if (Option.isNone(known)) return;
      const target = yield* settleKey(known.value);
      // The last try worked after all.
      if (target.key !== known.value.key) return;
      const at = yield* reach(target);
      // A request that we gave up on may still arrive, so trying again sends the same key.
      const next = (yield* textOf(NEXT_KEY)) || randomKey();
      yield* records.setMeta(NEXT_KEY, next);
      const answer = yield* clientFor(at).post("/api/rotate-key", { body: HttpBody.jsonUnsafe({ key: next }) }).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.option,
        Effect.scoped,
      );
      const status = Option.isSome(answer) ? answer.value.status : 0;
      if (status === 204) return yield* Effect.asVoid(takeKey(target, next));
      if (status === 401 || status === 404 || status === 405) {
        yield* records.setMeta(NEXT_KEY, "");
        if (status === 401) return yield* wrongKey();
        return yield* new DeviceProblem({ reason: "server-too-old", message: "The hub you're connected to is too old for this. Update it first, on the computer that set it up." });
      }
      if ((yield* settleKey(target)).key === next) return;
      return yield* new DeviceProblem({ reason: "unreachable", message: "Couldn't reach your hub, so your other devices may still be signed in. Try again when it's back." });
    }),
  ).pipe(Effect.ensuring(Queue.offer(wake, undefined)), Effect.withSpan("Sync.replaceKey"));

  const enterKey = Effect.fn("Sync.enterKey")(function* (key: string) {
    yield* oneAtATime.withPermit(
      Effect.gen(function* () {
        const target = yield* remote;
        if (Option.isNone(target)) return;
        const next = key.trim();
        yield* check({ ...target.value, key: next });
        yield* takeKey(target.value, next);
      }),
    );
    yield* Queue.offer(wake, undefined);
  });

  const needsHub = new DeviceProblem({ reason: "cloudflare", message: "This needs a hub on Cloudflare, connected with its token on this computer." });
  const current = Effect.flatMap(remote, Option.match({ onNone: () => Effect.fail(needsHub), onSome: Effect.succeed }));
  const tell = (url: string | null, fallback: string) =>
    atHome((rpc) => rpc.SetPublicAddress({ url, fallback: url === null ? null : fallback }), Effect.fail(new HomeProblem({ message: needsHub.message }))).pipe(
      Effect.catchTags({ HomeProblem: ({ message }) => Effect.fail(new DeviceProblem({ reason: "unreachable", message })) }),
      Effect.tap(Queue.offer(wake, undefined)),
    );

  const setDomain = Effect.fn("Sync.setDomain")(function* (hostname: string, zone: Zone) {
    const target = yield* current;
    const url = yield* hosting.attach(target.url, hostname, zone);
    yield* whoIsAt(url, target.key).pipe(
      Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (found) => found === "ours" }),
      Effect.timeoutOrElse({
        duration: "3 minutes",
        orElse: () =>
          Effect.fail(
            new DeviceProblem({ reason: "unreachable", message: "Cloudflare has your domain now, but it doesn't lead to the hub yet. Try again in a few minutes." }),
          ),
      }),
    );
    if ((yield* textOf(DETACHES)) === new URL(url).hostname) yield* records.setMeta(DETACHES, "");
    yield* tell(url, target.url);
  });

  let detachAgainAt = 0;
  const detachNow = Effect.fnUntraced(function* (target: Address) {
    const old = yield* textOf(DETACHES);
    if (old === "") return;
    detachAgainAt = Date.now() + RETRY_DETACH_MS;
    yield* hosting.detach(target.url, old);
    yield* records.setMeta(DETACHES, "");
  });
  /** Cloudflare didn't do it when you asked. */
  const detachOld = (target: Address) =>
    Date.now() < detachAgainAt
      ? Effect.void
      : detachNow(target).pipe(Effect.catchTags({ DeviceProblem: (error) => Effect.logWarning("Cloudflare still has the hub's old domain", error) }));

  const removeDomain = Effect.gen(function* () {
    const target = yield* current;
    const own = yield* textOf(OWN_ADDRESS);
    if (own !== "") yield* records.setMeta(DETACHES, new URL(own).hostname);
    // So that the round that `tell` starts doesn't do it too.
    detachAgainAt = Date.now() + RETRY_DETACH_MS;
    // First say that it's gone, so that nobody goes there any more.
    yield* tell(null, target.url);
    yield* records.setMeta(OWN_ADDRESS, "");
    yield* detachNow(target).pipe(
      Effect.catchTags({
        DeviceProblem: ({ reason, message }) =>
          Effect.fail(new DeviceProblem({ reason, message: `Your devices don't use it any more, but Cloudflare still has it, and the hub tries again later. ${message}` })),
      }),
    );
  });

  const connect = Effect.fn("Sync.connect")(function* (input: string, key: string, choice?: DataChoice) {
    const url = parseAddress(input);
    if (url === undefined) {
      return yield* new DeviceProblem({
        reason: "bad-address",
        message: "Use an https:// address. Plain http only works inside your own network.",
      });
    }
    const target = { url, key: key.trim() };
    yield* check(target);
    yield* oneAtATime.withPermit(join(target, choice));
    yield* Queue.offer(wake, undefined);
  });

  const askWhoItIs = (target: Address) =>
    rpcFor(target).pipe(
      Effect.flatMap((rpc) => rpc.ServerInfo()),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.scoped,
      Effect.mapError(unreachable),
    );

  /** Makes this computer a copy of the hub there. */
  const join = Effect.fn("Sync.join")(function* (target: Address, choice: DataChoice | undefined) {
    const info = yield* askWhoItIs(target);
    const theirs = info.hubId ?? null;
    const ours = yield* identity.current;
    const before = yield* remote;
    // The same hub can have two addresses.
    const isKnown = info.database !== undefined && info.database === (yield* textOf(DATABASE));
    const moves = Option.isNone(before) || (before.value.url !== target.url && !isKnown);
    // What's here may be another hub's, and its id just hasn't come yet.
    const isUnknown = ours === null && moves && (yield* records.hasContent);
    const isSame = theirs === null || (ours === null ? !isUnknown : theirs === ours || info.formerHubIds?.includes(ours) === true);
    if (!isSame && choice === undefined) return yield* otherHub();
    const empty = !isSame && choice === "replace";
    if (moves && Option.isSome(before)) yield* leaveHandoffs(before.value);
    const former = empty ? [] : [...new Set([...(yield* identity.former), ...(ours === null ? [] : [ours])])].filter((id) => id !== theirs);
    const meta = {
      [CURSOR]: "0",
      "sync.files": "[]",
      "sync.key": target.key,
      [NEXT_KEY]: "",
      "sync.url": target.url,
      [OWN_ADDRESS]: "",
      ...(moves ? { [DETACHES]: "" } : {}),
      [DATABASE]: info.database ?? "",
      ...(theirs === null ? {} : { [HUB_ID]: theirs, [FORMER_IDS]: JSON.stringify(former) }),
    };
    yield* empty ? replaceWith(meta) : records.startOver({ empty, meta });
    yield* SubscriptionRef.set(connection, Option.some(target));
    // The token is for the hub that this computer leaves.
    if (!isSame) yield* hosting.forget(target.url);
    if (!empty) return;
    yield* clearOldBackups;
    yield* preferences.introduce;
  });

  /** Empties this computer, once a copy has all of what's here. */
  const replaceWith = Effect.fnUntraced(function* (meta: Readonly<Record<string, string>>) {
    for (let copies = 0; copies < COPIES_TO_TRY; copies += 1) {
      const ifHead = yield* records.head;
      const folder = yield* aside.keep;
      const done = yield* records.startOver({ empty: true, ifHead, meta: { ...meta, [REPLACED]: "1", [OLD_BACKUPS]: "1", [ELSEWHERE]: "{}", [T3_PROJECTS]: "[]" } });
      if (done) return;
      yield* aside.drop(folder);
    }
    return yield* new DeviceProblem({ reason: "command-failed", message: "This computer's data keeps changing, so nothing was replaced. Try again when nobody is using it." });
  });

  /** The copy has them. Here they could bring the other hub's data back with one click. */
  const clearOldBackups = Effect.gen(function* () {
    if ((yield* textOf(OLD_BACKUPS)) === "" || !(yield* aside.clearBackups)) return;
    yield* records.setMeta(OLD_BACKUPS, "");
  });

  const readElsewhere = Effect.map(textOf(ELSEWHERE), (text) => JSON.parse(text || "{}") as Readonly<Record<string, string>>);
  const handoffKey = ({ taskId, requestedAt }: Pick<Claim, "taskId" | "requestedAt">) => `${taskId}:${requestedAt}`;
  /**
   * The hub that this computer leaves can still give what waits to another machine, and we won't hear
   * of it. So remember to ask nobody else whether to start it.
   */
  const leaveHandoffs = Effect.fnUntraced(function* ({ url }: Address) {
    const from = (yield* textOf(DATABASE)) || url;
    const known = yield* readElsewhere;
    const waiting = liveTasks(yield* records.load(["task"])).flatMap(({ id, place, handoff }) =>
      // What a machine gave itself, nobody else may start or move.
      place === "t3" && handoff?.status === "queued" && handoff.from !== handoff.deviceId ? [handoffKey({ taskId: id, requestedAt: handoff.requestedAt })] : [],
    );
    yield* records.setMeta(ELSEWHERE, JSON.stringify(Object.fromEntries(waiting.map((key) => [key, known[key] ?? from]))));
  });
  const isFromElsewhere = Effect.fnUntraced(function* (claim: Claim) {
    const hub = (yield* readElsewhere)[handoffKey(claim)];
    return hub !== undefined && hub !== (yield* textOf(DATABASE)) && hub !== (yield* textOf("sync.url"));
  });

  const chooseData = Effect.fn("Sync.chooseData")(function* (choice: DataChoice) {
    const target = yield* remote;
    if (Option.isNone(target)) return;
    yield* oneAtATime.withPermit(join(target.value, choice));
    yield* Queue.offer(wake, undefined);
  });

  const domains = (token?: string) => Effect.flatMap(current, (target) => hosting.domains(target.url, token));

  const disconnect = Effect.gen(function* () {
    // This ends a round that's going on, and nothing from there comes in after it.
    yield* SubscriptionRef.set(connection, Option.none());
    yield* oneAtATime.withPermit(
      Effect.gen(function* () {
        const target = yield* remote;
        if (Option.isSome(target)) yield* leaveHandoffs(target.value);
        for (const key of ["sync.url", "sync.key", NEXT_KEY, OWN_ADDRESS, DETACHES, DATABASE]) yield* records.setMeta(key, "");
        yield* SubscriptionRef.set(progress, off);
        yield* hosting.forget();
      }),
    );
    yield* Queue.offer(wake, undefined);
  }).pipe(Effect.uninterruptible);

  const setUp = Effect.fn("Sync.setUp")(function* (token: string, accountId: string) {
    const current = yield* remote;
    if (Option.isSome(current)) yield* refuseIfNewer(current.value);
    const address = yield* hosting.setUp({ token, accountId, current });
    yield* waitForThisVersion(address);
    updateAgainAt = 0;
    if (Option.isNone(current)) yield* connect(address.url, address.key);
    else yield* Queue.offer(wake, undefined);
    return address;
  });

  const updateCloud = oneAtATime.withPermit(
    Effect.gen(function* () {
      const target = yield* remote;
      if (Option.isNone(target)) return;
      yield* refuseIfNewer(target.value);
      yield* putOnline(target.value);
    }),
  ).pipe(Effect.ensuring(Queue.offer(wake, undefined)));

  const status = Effect.gen(function* () {
    const target = yield* remote;
    const own = yield* textOf(OWN_ADDRESS);
    return {
      ...(yield* SubscriptionRef.get(progress)),
      url: Option.isSome(target) ? own || target.value.url : null,
      ownDomain: Option.isSome(target) && own !== "" && own !== target.value.url,
      usesFallback: Option.isSome(target) && usesFallback,
      onCloudflare: Option.isSome(target) && ((yield* hosting.updates(target.value.url)) || new URL(target.value.url).host.endsWith(".workers.dev")),
      waiting: Option.isSome(target) ? yield* records.countUnsynced : 0,
      updates: Option.isSome(target) && (yield* hosting.updates(target.value.url)),
    };
  });

  const phoneLink = Effect.gen(function* () {
    const target = yield* remote;
    if (Option.isNone(target)) return null;
    const { url, key } = target.value;
    const own = yield* textOf(OWN_ADDRESS);
    // The phone gives the key to whoever is there, so find out now who that is.
    const isOurs = own !== "" && own !== url && (yield* whoIsAt(own, key)) === "ours";
    return `${isOurs ? own : url}/#key=${encodeURIComponent(key)}`;
  });

  /** Whether the other hub has something that this computer hasn't seen. What we're just sending doesn't count, so wait for it. */
  const hasNews = (message: string | Uint8Array) =>
    oneAtATime.withPermit(seen).pipe(
      Effect.map((cursor) => {
        const live = decodeLive(typeof message === "string" ? message : new TextDecoder().decode(message));
        return Result.isFailure(live) || live.success.head !== cursor;
      }),
    );

  /** Wakes the loop as soon as another device changes something. The timer covers a lost socket. */
  const listenTo = (target: Address) =>
    Effect.gen(function* () {
      const at = yield* reach(target);
      const socket = yield* Socket.makeWebSocket(`${at.url.replace(/^http/, "ws")}/api/live`, {
        headers: { authorization: `Bearer ${target.key}` },
      });
      const { pull } = yield* socket.reader;
      for (;;) {
        const messages = yield* pull;
        const last = messages.at(-1);
        if (last !== undefined && (yield* hasNews(last))) yield* Queue.offer(wake, undefined);
      }
    }).pipe(
      Effect.scoped,
      Effect.ignore,
      Effect.andThen(Effect.sleep("3 seconds")),
      Effect.forever,
      Effect.provideService(Socket.WebSocketConstructor, webSocket),
    );
  const listen = SubscriptionRef.changes(connection).pipe(
    Stream.switchMap((target) => (Option.isNone(target) ? Stream.empty : Stream.fromEffect(listenTo(target.value)))),
    Stream.runDrain,
    Effect.tapDefect((defect) => Effect.logError("Listening to the home hub stopped", defect)),
  );

  const localChanges = live.heads.pipe(
    Stream.debounce("300 millis"),
    Stream.runForEach(() =>
      Effect.flatMap(records.countUnsynced, (count) => (count > 0 ? Queue.offer(wake, undefined) : Effect.void)),
    ),
    Effect.ignore,
  );
  const timer = Queue.offer(wake, undefined).pipe(Effect.repeat(Schedule.spaced("60 seconds")));

  /** Whether this machine can work on tasks. Starting a program for it every minute would be too much. */
  const lookForT3 = Effect.gen(function* () {
    const found = yield* Effect.match(t3.version, { onSuccess: () => true, onFailure: () => false });
    if (found === hasT3) return;
    hasT3 = found;
    checkInAt = 0;
    yield* checkInHere;
    yield* Queue.offer(wake, undefined);
    // One at a time, or an answer from before you changed the command could come in last.
  }).pipe((look) => oneLookAtATime.withPermit(look));
  const checkT3 = Effect.repeat(lookForT3, Schedule.spaced("10 minutes"));
  /** A home hub is one of the machines too. */
  const checkInHere = Effect.gen(function* () {
    if (Option.isSome(yield* remote)) return;
    yield* here.checkIn({ id: config.deviceId, version: VERSION, t3: hasT3 });
  }).pipe(Effect.ignore);

  const run = Effect.gen(function* () {
    yield* Effect.ignore(clearOldBackups);
    yield* Effect.forkScoped(Effect.repeat(checkInHere, Schedule.spaced("60 seconds")));
    yield* Effect.forkScoped(listen);
    yield* Effect.forkScoped(localChanges);
    yield* Effect.forkScoped(timer);
    yield* Effect.forkScoped(checkT3);
    return yield* Effect.forever(Effect.andThen(Queue.take(wake), syncNow));
  }).pipe(Effect.scoped);

  const homeVersions = SubscriptionRef.changes(progress).pipe(
    Stream.map(({ version }) => version),
    Stream.filter((version) => version !== null),
    Stream.changes,
  );

  return Sync.of({ homeVersions, isFromElsewhere, status, connect, chooseData, replaceKey, enterKey, atHome, lookForT3, domains, setDomain, removeDomain, disconnect, setUp, updateCloud, phoneLink, syncNow, run });
});

export const layer = Layer.effect(Sync, make).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor));
export const layerBackground = Layer.effectDiscard(Effect.flatMap(Sync, (sync) => Effect.forkScoped(sync.run)));
