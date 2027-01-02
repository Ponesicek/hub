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
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStaticServer from "effect/http/HttpStaticServer";
import * as NodeHttp from "node:http";

import * as Aside from "./Aside.ts";
import * as Background from "./Background.ts";
import * as Cloudflare from "./Cloudflare.ts";
import * as DeviceConfig from "./DeviceConfig.ts";
import * as DeviceHandlers from "./DeviceHandlers.ts";
import * as DevicePreferences from "./DevicePreferences.ts";
import * as Doors from "./Doors.ts";
import * as FileObjectStore from "./FileObjectStore.ts";
import * as Git from "./Git.ts";
import * as GitHub from "./GitHub.ts";
import * as GitWorker from "./GitWorker.ts";
import * as HandoffWorker from "./HandoffWorker.ts";
import * as HomeLink from "./HomeLink.ts";
import * as Hosting from "./Hosting.ts";
import * as Live from "./Live.ts";
import * as Program from "./Program.ts";
import * as Programs from "./Programs.ts";
import * as ProjectFolders from "./ProjectFolders.ts";
import * as PullRequestWorker from "./PullRequestWorker.ts";
import * as SelfUpdate from "./SelfUpdate.ts";
import * as Sync from "./Sync.ts";
import * as T3Code from "./T3Code.ts";
import * as Tailnet from "./Tailnet.ts";

export interface Options {
  readonly directory: string;
  readonly host: string;
  /** What a hub that's started by hand listens on. */
  readonly port: number;
  /** The port that the service uses when it opens one. */
  readonly usualPort?: number;
  /** How 0.3.4 and older started their service. It opens the port until the setting says something. */
  readonly opensPort?: boolean;
  /** The built web client. Without it the server only answers `/api`. */
  readonly webRoot: string | null;
  /** The built worker. It and the web client are what goes to Cloudflare. */
  readonly workerRoot?: string | null;
  readonly cloudflare?: Cloudflare.Endpoints;
  /** The command of GitHub's program. Tests put their own in its place. */
  readonly github?: string;
  readonly tailscale?: string;
  /** T3 Code's own folder. */
  readonly t3Home?: string;
  /** The service: it listens on a socket, and waits while another hub uses the folder. */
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
      saveKey: config.saveKey,
      name: Effect.succeed(config.defaultName),
    });
  }),
);

const layerDatabase = Layer.unwrap(
  Effect.map(DeviceConfig.DeviceConfig, (config) => SqliteClient.layer({ filename: config.databasePath })),
);

/** Everything below HTTP: storage, the shared backend, and what only a computer can do. */
const layerServices = ({ github, t3Home }: Options, hosting: Hosting.Options) => Layer.mergeAll(HandoffWorker.layer, PullRequestWorker.layer, ProjectFolders.layer).pipe(
  Layer.provideMerge(GitWorker.layer),
  Layer.provideMerge(HomeLink.layer),
  Layer.provideMerge(Sync.layer),
  Layer.provideMerge(Layer.mergeAll(Hosting.layer(hosting), Aside.layer)),
  Layer.provideMerge(Layer.mergeAll(T3Code.layer(t3Home), Git.layer, GitHub.layer(github))),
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
  ProjectFolders.layerBackground,
  Sync.layerBackground,
  layerNightly,
  layerIntroduce,
);

const securityHeaders = HttpRouter.middleware(
  (handler) =>
    Effect.gen(function* () {
      const { url } = yield* HttpServerRequest.HttpServerRequest;
      return HttpServerResponse.setHeaders(yield* handler, {
        // The frame that the hub shows HTML documents in. It's empty until the hub writes in it.
        "x-frame-options": url === "/page.html" ? "SAMEORIGIN" : "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
    }),
  { global: true },
);

/** Written once it listens, and read by the desktop app. */
const layerAnnounce = (background: boolean) => Layer.effectDiscard(
  Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer;
    const config = yield* DeviceConfig.DeviceConfig;
    const fs = yield* FileSystem.FileSystem;
    const isSocket = address._tag === "UnixPathAddress";
    if (isSocket && process.platform !== "win32") yield* fs.chmod(address.path, 0o600);
    const running = yield* Schema.encodeEffect(DeviceConfig.Running)({
      pid: process.pid,
      ...(isSocket ? { socket: address.path } : { port: address.port }),
      background,
      build: Program.build(),
    });
    yield* Effect.acquireRelease(fs.writeFileString(config.runningPath, running, { mode: 0o600 }), () =>
      Effect.ignore(fs.remove(config.runningPath, { force: true })),
    );
    yield* Effect.logInfo(isSocket ? "The hub's service is running" : `The hub is running at http://localhost:${address.port}`);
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

/** An open window always waits for the next change, so waiting for it to finish is no use. */
const CLOSING = { gracefulShutdownTimeout: "2 seconds" } as const;

const layerSocketServer = (listen: () => NodeHttp.Server) =>
  Layer.unwrap(Effect.map(DeviceConfig.DeviceConfig, ({ socketPath }) => NodeHttpServer.layer(listen, { ...CLOSING, path: socketPath }))).pipe(
    Layer.provide(DeviceConfig.layerSocket),
  );

export const layer = (options: Options) => {
  const background = options.background ?? false;
  const { webRoot, workerRoot = null, usualPort = options.port } = options;
  const hosting: Hosting.Options = {
    endpoints: options.cloudflare ?? Cloudflare.endpoints,
    built: webRoot === null || workerRoot === null ? null : { worker: workerRoot, web: webRoot },
  };
  let server: NodeHttp.Server | undefined;
  const listen = () => (server = createServer());
  const layerComputer = Layer.mergeAll(Background.layer({ isBackground: background, usualPort }), Tailnet.layer(options.tailscale ?? process.env["HUB_TAILSCALE"])).pipe(
    Layer.provideMerge(Doors.layer({ host: options.host, usualPort, opensPort: options.opensPort ?? false, server: () => server })),
  );
  const routes = Layer.mergeAll(
    App.layerRoutes.pipe(Layer.provide(DeviceHandlers.layer)),
    Live.layerRoutes,
    ...(options.webRoot === null ? [] : [HttpStaticServer.layer({ root: options.webRoot, spa: true, cacheControl: "no-cache" })]),
  ).pipe(Layer.provide(securityHeaders));

  return Layer.mergeAll(
    HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }),
    layerWorkers,
    ...(background ? [SelfUpdate.layerBackground(usualPort)] : []),
    Doors.layerBackground,
    Tailnet.layerBackground,
  ).pipe(
    Layer.provide(layerComputer),
    Layer.provideMerge(layerAnnounce(background)),
    Layer.provide(background ? layerSocketServer(listen) : NodeHttpServer.layer(listen, { ...CLOSING, port: options.port, host: options.host })),
    Layer.provide(layerServices(options, hosting)),
    Layer.provide(DeviceConfig.layerLock(background)),
    Layer.provide(DeviceConfig.layer(options.directory)),
  );
};
