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

import * as Aside from "./Aside.ts";
import * as Background from "./Background.ts";
import * as Cloudflare from "./Cloudflare.ts";
import * as DeviceConfig from "./DeviceConfig.ts";
import * as DeviceHandlers from "./DeviceHandlers.ts";
import * as DevicePreferences from "./DevicePreferences.ts";
import * as FileObjectStore from "./FileObjectStore.ts";
import * as Git from "./Git.ts";
import * as GitHub from "./GitHub.ts";
import * as GitWorker from "./GitWorker.ts";
import * as HandoffWorker from "./HandoffWorker.ts";
import * as Hosting from "./Hosting.ts";
import * as Live from "./Live.ts";
import * as Program from "./Program.ts";
import * as Programs from "./Programs.ts";
import * as PullRequestWorker from "./PullRequestWorker.ts";
import * as Sharing from "./Sharing.ts";
import * as Sync from "./Sync.ts";
import * as T3Code from "./T3Code.ts";

export interface Options {
  readonly directory: string;
  readonly host: string;
  readonly port: number;
  /** The built web client. Without it the server only answers `/api`. */
  readonly webRoot: string | null;
  /** The built worker. It and the web client are what goes to Cloudflare. */
  readonly workerRoot?: string | null;
  readonly cloudflare?: Cloudflare.Endpoints;
  /** The command of GitHub's program. Tests put their own in its place. */
  readonly github?: string;
  /** Started at login. It waits while another hub uses the folder. */
  readonly background?: boolean;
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
const layerServices = (hosting: Hosting.Options, github: string | undefined) => Layer.mergeAll(GitWorker.layer, HandoffWorker.layer, PullRequestWorker.layer, Sync.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(Hosting.layer(hosting), Aside.layer)),
  Layer.provideMerge(Layer.mergeAll(T3Code.layer, Git.layer, GitHub.layer(github))),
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
  PullRequestWorker.layerBackground,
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
const layerAnnouncePort = (background: boolean) => Layer.effectDiscard(
  Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer;
    const config = yield* DeviceConfig.DeviceConfig;
    const fs = yield* FileSystem.FileSystem;
    if (address._tag === "UnixPathAddress") return;
    const running = yield* Schema.encodeEffect(DeviceConfig.Running)({
      pid: process.pid,
      port: address.port,
      background,
      build: Program.build(),
    });
    yield* Effect.acquireRelease(fs.writeFileString(config.runningPath, running, { mode: 0o600 }), () =>
      Effect.ignore(fs.remove(config.runningPath, { force: true })),
    );
    yield* Effect.logInfo(`The hub is running at http://localhost:${address.port}`);
  }),
);

/**
 * Closing waits for the requests that are being answered. Node then keeps their connections open for
 * more, for seconds, and the desktop app would end the server before it has closed its database.
 */
const createServer = (): NodeHttp.Server => {
  const server = NodeHttp.createServer();
  server.on("request", (_request, response) => {
    response.once("close", () => {
      if (!server.listening) setImmediate(() => server.closeIdleConnections());
    });
  });
  return server;
};

export const layer = (options: Options) => {
  const background = options.background ?? false;
  const { webRoot, workerRoot = null } = options;
  const hosting: Hosting.Options = {
    endpoints: options.cloudflare ?? Cloudflare.endpoints,
    built: webRoot === null || workerRoot === null ? null : { worker: workerRoot, web: webRoot },
  };
  let server: NodeHttp.Server | undefined;
  const layerComputer = Layer.mergeAll(
    Background.layer({ isBackground: background }),
    Sharing.layer({ host: options.host, server: () => server }),
  );
  const routes = Layer.mergeAll(
    App.layerRoutes.pipe(Layer.provide(DeviceHandlers.layer)),
    Live.layerRoute,
    ...(options.webRoot === null ? [] : [HttpStaticServer.layer({ root: options.webRoot, spa: true, cacheControl: "no-cache" })]),
  ).pipe(Layer.provide(securityHeaders));

  return Layer.mergeAll(
    HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }),
    layerWorkers,
    Sharing.layerBackground,
    Background.layerBackground(background),
  ).pipe(
    Layer.provide(layerComputer),
    Layer.provideMerge(layerAnnouncePort(background)),
    Layer.provide(
      NodeHttpServer.layer(() => (server = createServer()), { port: options.port, host: options.host }),
    ),
    Layer.provide(layerServices(hosting, options.github)),
    Layer.provide(DeviceConfig.layerLock(background)),
    Layer.provide(DeviceConfig.layer(options.directory)),
  );
};
