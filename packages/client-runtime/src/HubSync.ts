import type { Delta } from "@hub/contracts/model";
import { HubRpcs, LiveMessage, OtherHub } from "@hub/contracts/rpc";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import type { HubStore } from "./HubStore.ts";
import type { Persistence } from "./Persistence.ts";

const BATCH = 300;
const REQUEST_TIMEOUT = "30 seconds";

export type Rpc = RpcClient.RpcClient<RpcGroup.Rpcs<typeof HubRpcs>, RpcClientError>;

export interface HubSyncOptions {
  readonly store: HubStore;
  readonly persistence: Persistence;
  /** The server's origin, such as `http://localhost:4790`. */
  readonly origin: string;
  /** How to hear of changes. The desktop app's window has no port to connect a socket to, so it reads a stream. */
  readonly live?: "socket" | "stream";
}

/** Moves changes between the browser's store and the server. */
export class HubSync extends Context.Service<
  HubSync,
  {
    readonly rpc: Rpc;
    /** Asks for a round of syncing soon. */
    readonly wake: Effect.Effect<void>;
    readonly run: Effect.Effect<never>;
  }
>()("@hub/client-runtime/HubSync") {}

const decodeLive = Schema.decodeUnknownResult(Schema.fromJsonString(LiveMessage));

const make = Effect.fnUntraced(function* ({ store, persistence, origin, live = "socket" }: HubSyncOptions) {
  const rpc = yield* RpcClient.make(HubRpcs);
  const http = yield* HttpClient.HttpClient;
  const webSocket = yield* Socket.WebSocketConstructor;
  const wakes = yield* Queue.sliding<void>(1);
  const wake = Effect.asVoid(Queue.offer(wakes, undefined));

  const expected = () => (store.hubId === undefined ? {} : { hubId: store.hubId });

  const sendFiles = Effect.gen(function* () {
    const files = yield* Effect.promise(() => persistence.files());
    if (files.length === 0) return;
    // A picture can't say which hub it's for, so ask before sending any.
    const { hubId, formerHubIds = [] } = yield* rpc.ServerInfo().pipe(Effect.timeout(REQUEST_TIMEOUT));
    if (store.hubId !== undefined && hubId != null && hubId !== store.hubId && !formerHubIds.includes(store.hubId)) return yield* new OtherHub();
    for (const [hash, file] of files) {
      const bytes = yield* Effect.promise(async () => new Uint8Array(await file.arrayBuffer()));
      const response = yield* http
        .put(`${origin}/api/files/${hash}`, { body: HttpBody.uint8Array(bytes) })
        .pipe(Effect.timeout("2 minutes"));
      if (response.status < 300) yield* Effect.promise(() => persistence.removeFile(hash));
    }
  });

  const send = Effect.gen(function* () {
    for (;;) {
      const batch = store.unsent(BATCH);
      if (batch.length === 0) return;
      yield* rpc.Push({ records: batch, ...expected() }).pipe(Effect.timeout(REQUEST_TIMEOUT));
      store.confirm(batch);
      yield* Effect.promise(() => persistence.saveOutbox(store.unsent(Number.POSITIVE_INFINITY)));
    }
  });

  const receive = Effect.gen(function* () {
    for (let more = true; more; ) {
      const page = yield* rpc
        .Pull({ since: store.cursor, withHistory: false, withDeleted: store.hadCopy, ...expected() })
        .pipe(Effect.timeout(REQUEST_TIMEOUT));
      if (page.hubId != null && page.hubId !== store.hubId) {
        const { hubId } = page;
        store.hubId = hubId;
        yield* Effect.promise(() => persistence.saveHubId(hubId));
      }
      store.receive(page.records as ReadonlyArray<Delta>, page.cursor);
      yield* Effect.promise(() => persistence.save(page.records as ReadonlyArray<Delta>, page.cursor));
      more = page.more;
    }
  });

  /** An RPC can't tell "signed out" from "no connection", so ask the server directly. */
  const look = http.get(`${origin}/api/whoami`).pipe(
    Effect.timeout("10 seconds"),
    Effect.map((response) => (response.status === 401 ? ("signed-out" as const) : ("offline" as const))),
    Effect.orElseSucceed(() => "offline" as const),
  );

  const diagnose = Effect.gen(function* () {
    const found = yield* look;
    if (found === "offline" || store.getSnapshot().connection === "starting") return found;
    // This browser may just be giving the hub a new key, and its new cookie comes with the answer.
    yield* Effect.sleep("2 seconds");
    return yield* look;
  });

  /** A copy from before hubs had an id, or none at all. So hear first whose data is here, and send then. */
  const meet = Effect.gen(function* () {
    if (store.hadCopy) {
      const { replaced } = yield* rpc.ServerInfo().pipe(Effect.timeout(REQUEST_TIMEOUT));
      if (replaced === true) return yield* new OtherHub();
    }
    yield* receive;
  });

  const round = Effect.gen(function* () {
    if (store.hubId === undefined) yield* meet;
    yield* sendFiles;
    yield* send;
    yield* receive;
    store.setConnection("online");
    return "online" as const;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        yield* Effect.logDebug("Syncing with the server failed", cause);
        const isOther = Option.exists(Cause.findErrorOption(cause), (error) => error instanceof OtherHub);
        const connection = isOther ? ("other-hub" as const) : yield* diagnose;
        store.setConnection(connection);
        return connection;
      }),
    ),
  );

  const hear = (message: string | Uint8Array) => {
    const heard = decodeLive(message);
    return Result.isSuccess(heard) && heard.success.head !== store.cursor ? wake : Effect.void;
  };
  const listenToStream = Effect.gen(function* () {
    const response = yield* http.get(`${origin}/api/live-stream`);
    yield* wake;
    yield* response.stream.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach(hear));
  }).pipe(Effect.ignore);
  const listenToSocket = Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(`${origin.replace(/^http/, "ws")}/api/live`);
    const { pull } = yield* socket.reader;
    yield* wake;
    for (;;) {
      for (const message of yield* pull) yield* hear(message);
    }
  }).pipe(Effect.ignore);
  const listen: Effect.Effect<never> = (live === "stream" ? listenToStream : listenToSocket).pipe(
    Effect.scoped,
    // A closed socket often means the server went away, so check the connection too.
    Effect.andThen(wake),
    Effect.andThen(Effect.sleep("3 seconds")),
    Effect.forever,
    Effect.provideService(Socket.WebSocketConstructor, webSocket),
  );

  const run = Effect.gen(function* () {
    yield* Effect.forkScoped(listen);
    yield* wake.pipe(Effect.repeat(Schedule.spaced("60 seconds")), Effect.forkScoped);
    for (;;) {
      yield* Queue.take(wakes);
      const connection = yield* round;
      // Signed out, or a copy of another hub: nothing works until the page signs in or starts over.
      if (connection === "signed-out" || connection === "other-hub") return yield* Effect.never;
      if (connection === "offline") {
        yield* Effect.race(Queue.take(wakes), Effect.sleep("4 seconds"));
        yield* wake;
      }
    }
  }).pipe(Effect.scoped);

  return HubSync.of({ rpc, wake, run });
});

export const layer = (options: HubSyncOptions) =>
  Layer.effect(HubSync, make(options)).pipe(
    Layer.provide(
      RpcClient.layerProtocolHttp({ url: `${options.origin}/api/rpc` }).pipe(
        Layer.provide(RpcSerialization.layerJson),
      ),
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Socket.layerWebSocketConstructorGlobal),
  );
