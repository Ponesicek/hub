import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { VERSION } from "@hub/server-core/Version";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Redacted from "effect/Redacted";
import * as Console from "effect/Console";

import * as Background from "./Background.ts";
import * as Cloudflare from "./Cloudflare.ts";
import * as DeviceConfig from "./DeviceConfig.ts";
import * as HubServer from "./HubServer.ts";
import * as Program from "./Program.ts";
import * as SetupCommand from "./SetupCommand.ts";

const directory = Flag.String("data").pipe(
  Flag.withDescription("Folder for the database and pictures. Defaults to ~/.hub, or HUB_HOME."),
  Flag.optional,
  Flag.map(Option.getOrElse(DeviceConfig.defaultDirectory)),
);

const port = Flag.Int("port").pipe(Flag.withDescription("Port to listen on. 0 picks a free one."), Flag.withDefault(4790));

/** The address of `e2e/cloudflare.ts`, which plays Cloudflare in tests. */
const standIn = process.env["HUB_CLOUDFLARE_STAND_IN"];

const serve = Command.make(
  "hub-server",
  {
    directory,
    port,
    host: Flag.String("host").pipe(
      Flag.withDescription("Address to listen on. The default only answers this computer."),
      Flag.withDefault("127.0.0.1"),
    ),
    web: Flag.String("web").pipe(
      Flag.withDescription("Folder with the built web client. Defaults to the one that was built with this program."),
      Flag.optional,
    ),
    background: Flag.Boolean("background").pipe(
      Flag.withDescription("Wait while another hub uses the folder, and take over when it closes. Starting at login uses this."),
      Flag.withDefault(false),
    ),
  },
  ({ web, ...options }) => {
    const server = Layer.launch(
      HubServer.layer({
        ...options,
        webRoot: Option.getOrElse(web, Program.builtWebRoot),
        workerRoot: Program.builtWorkerRoot(),
        cloudflare: standIn === undefined ? Cloudflare.endpoints : { api: `${standIn}/client/v4`, hubAt: () => standIn },
      }),
    );
    return options.background ? Effect.raceFirst(server, Background.untilReplaced(options.directory)) : server;
  },
).pipe(Command.withDescription("Runs the hub on this computer."));

const key = Command.make("key", {}, () =>
  Effect.gen(function* () {
    const config = yield* DeviceConfig.DeviceConfig;
    yield* Console.log(Redacted.value(config.accessKey));
  }).pipe(Effect.provide(DeviceConfig.layer(DeviceConfig.defaultDirectory()))),
).pipe(Command.withDescription("Prints the key that lets a browser or another device in."));

const setup = Command.make("setup", { directory, port }, SetupCommand.run).pipe(
  Command.withDescription("Asks where your hub is and whether it starts at login, for a computer without the desktop app."),
);

// The desktop app asks this way, because Windows can only end a process abruptly.
(process as { parentPort?: NodeJS.EventEmitter }).parentPort?.on("message", (event: { data?: unknown }) => {
  if (event.data === "stop") process.emit("SIGTERM");
});

serve.pipe(
  Command.withSubcommands([key, setup]),
  Command.run({ version: VERSION }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
