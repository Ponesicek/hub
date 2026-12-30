import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Redacted from "effect/Redacted";
import * as Console from "effect/Console";

import * as DeviceConfig from "./DeviceConfig.ts";
import * as HubServer from "./HubServer.ts";

const directory = Flag.String("data").pipe(
  Flag.withDescription("Folder for the database and pictures. Defaults to ~/.hub, or HUB_HOME."),
  Flag.optional,
  Flag.map(Option.getOrElse(DeviceConfig.defaultDirectory)),
);

const serve = Command.make(
  "hub-server",
  {
    directory,
    port: Flag.Int("port").pipe(Flag.withDescription("Port to listen on. 0 picks a free one."), Flag.withDefault(4790)),
    host: Flag.String("host").pipe(
      Flag.withDescription("Address to listen on. The default only answers this computer."),
      Flag.withDefault("127.0.0.1"),
    ),
    web: Flag.String("web").pipe(Flag.withDescription("Folder with the built web client."), Flag.optional),
  },
  ({ web, ...options }) => Layer.launch(HubServer.layer({ ...options, webRoot: Option.getOrNull(web) })),
).pipe(Command.withDescription("Runs the hub on this computer."));

const key = Command.make("key", {}, () =>
  Effect.gen(function* () {
    const config = yield* DeviceConfig.DeviceConfig;
    yield* Console.log(Redacted.value(config.accessKey));
  }).pipe(Effect.provide(DeviceConfig.layer(DeviceConfig.defaultDirectory()))),
).pipe(Command.withDescription("Prints the key that lets a browser or another device in."));

// The desktop app asks this way, because Windows can only end a process abruptly.
(process as { parentPort?: NodeJS.EventEmitter }).parentPort?.on("message", (event: { data?: unknown }) => {
  if (event.data === "stop") process.emit("SIGTERM");
});

serve.pipe(
  Command.withSubcommands([key]),
  Command.run({ version: "0.1.0" }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
