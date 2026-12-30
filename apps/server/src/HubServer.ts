import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import * as App from "@hub/server-core/App";
import { Maintenance } from "@hub/server-core/Maintenance";
import { Server } from "@hub/server-core/Server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStaticServer from "effect/http/HttpStaticServer";
import * as NodeHttp from "node:http";

import * as DeviceConfig from "./DeviceConfig.ts";
import * as DeviceHandlers from "./DeviceHandlers.ts";
import * as DevicePreferences from "./DevicePreferences.ts";
import * as FileObjectStore from "./FileObjectStore.ts";
import * as Git from "./Git.ts";
import * as GitWorker from "./GitWorker.ts";
import * as HandoffWorker from "./HandoffWorker.ts";
import * as Live from "./Live.ts";
import * as Programs from "./Programs.ts";
import * as Sync from "./Sync.ts";
import * as T3Code from "./T3Code.ts";

export interface Options {
  readonly directory: string;
  readonly host: string;
  readonly port: number;
  /** The built web client. Without it the server only answers `/api`. */
  readonly webRoot: string | null;
}

const layerServer = Layer.effect(
  Server,
  Effect.gen(function* () {
    const config = yield* DeviceConfig.DeviceConfig;
    return Server.of({
      kind: "device",
      deviceId: config.deviceId,
      accessKey: config.accessKey,
      name: Effect.succeed(config.defaultName),
    });
  }),
);

const layerDatabase = Layer.unwrap(
  Effect.map(DeviceConfig.DeviceConfig, (config) => SqliteClient.layer({ filename: config.databasePath })),
);

/** Everything below HTTP: storage, the shared backend, and what only a computer can do. */
export const layerServices = Layer.mergeAll(GitWorker.layer, HandoffWorker.layer, Sync.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(T3Code.layer, Git.layer)),
  Layer.provideMerge(DevicePreferences.layer),
  Layer.provideMerge(Programs.layer),
  Layer.provideMerge(App.layerServices),
  Layer.provideMerge(Layer.mergeAll(layerServer, layerDatabase, FileObjectStore.layer, Live.layer)),
  Layer.provideMerge(NodeHttpClient.layerUndici),
);

const layerNightly = Layer.effectDiscard(
  Effect.gen(function* () {
    const maintenance = yield* Maintenance;
    yield* maintenance.nightly.pipe(
      Effect.catch((error) => Effect.logError("Nightly maintenance failed", error)),
      Effect.repeat(Schedule.spaced("30 minutes")),
      Effect.forkScoped,
    );
  }),
);

const layerIntroduce = Layer.effectDiscard(
  Effect.flatMap(DevicePreferences.DevicePreferences, (preferences) => preferences.introduce),
);

const layerWorkers = Layer.mergeAll(
  HandoffWorker.layerBackground,
  GitWorker.layerBackground,
  Sync.layerBackground,
  layerNightly,
  layerIntroduce,
);

const securityHeaders = HttpRouter.middleware(
  (handler) =>
    Effect.map(
      handler,
      HttpServerResponse.setHeaders({
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      }),
    ),
  { global: true },
);

/** Written once the port is open, and read by the desktop app. */
const layerAnnouncePort = Layer.effectDiscard(
  Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer;
    const config = yield* DeviceConfig.DeviceConfig;
    const fs = yield* FileSystem.FileSystem;
    if (address._tag === "UnixPathAddress") return;
    const running = yield* Schema.encodeEffect(DeviceConfig.Running)({ pid: process.pid, port: address.port });
    yield* Effect.acquireRelease(fs.writeFileString(config.runningPath, running, { mode: 0o600 }), () =>
      Effect.ignore(fs.remove(config.runningPath, { force: true })),
    );
    yield* Effect.logInfo(`The hub is running at http://localhost:${address.port}`);
  }),
);

export const layer = (options: Options) => {
  const routes = Layer.mergeAll(
    App.layerRoutes.pipe(Layer.provide(DeviceHandlers.layer)),
    Live.layerRoute,
    ...(options.webRoot === null ? [] : [HttpStaticServer.layer({ root: options.webRoot, spa: true, cacheControl: "no-cache" })]),
  ).pipe(Layer.provide(securityHeaders));

  return Layer.mergeAll(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }), layerWorkers).pipe(
    Layer.provideMerge(layerAnnouncePort),
    Layer.provide(NodeHttpServer.layer(NodeHttp.createServer, { port: options.port, host: options.host })),
    Layer.provide(layerServices),
    Layer.provide(DeviceConfig.layerLock),
    Layer.provide(DeviceConfig.layer(options.directory)),
  );
};
