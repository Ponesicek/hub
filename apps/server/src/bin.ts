import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { VERSION } from "@hub/server-core/Version";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Argument from "effect/cli/Argument";
import * as Flag from "effect/cli/Flag";
import * as Redacted from "effect/Redacted";
import * as Console from "effect/Console";

import * as Background from "./Background.ts";
import * as Cloudflare from "./Cloudflare.ts";
import * as DeviceConfig from "./DeviceConfig.ts";
import * as HubServer from "./HubServer.ts";
import * as Program from "./Program.ts";
import * as Programs from "./Programs.ts";
import * as ProjectCommands from "./ProjectCommands.ts";
import * as SelfUpdate from "./SelfUpdate.ts";
import * as Service from "./Service.ts";
import * as SetupCommand from "./SetupCommand.ts";

const directory = Flag.String("data").pipe(
  Flag.withDescription("Folder for the database and pictures. Defaults to ~/.hub, or HUB_HOME."),
  Flag.optional,
  Flag.map(Option.getOrElse(DeviceConfig.defaultDirectory)),
);

const USUAL_PORT = 4790;
const port = Flag.Int("port").pipe(Flag.withDescription(`Port to listen on. 0 picks a free one. Defaults to ${USUAL_PORT}.`), Flag.optional);
const usualPort = Flag.Int("usual-port").pipe(
  Flag.withDescription("The port that the service uses when you turn one on in Settings."),
  Flag.withDefault(USUAL_PORT),
);

/** The address of `e2e/cloudflare.ts`, which plays Cloudflare in tests. */
const standIn = process.env["HUB_CLOUDFLARE_STAND_IN"];

const serve = Command.make(
  "hub-server",
  {
    directory,
    port,
    usualPort,
    host: Flag.String("host").pipe(
      Flag.withDescription("Address to listen on. The default only answers this computer."),
      Flag.withDefault("127.0.0.1"),
    ),
    web: Flag.String("web").pipe(
      Flag.withDescription("Folder with the built web client. Defaults to the one that was built with this program."),
      Flag.optional,
    ),
    background: Flag.Boolean("background").pipe(
      Flag.withDescription("Run as the service: on a socket, without a port. It waits while another hub uses the folder."),
      Flag.withDefault(false),
    ),
  },
  ({ web, port, ...options }) => {
    const server = Layer.launch(
      HubServer.layer({
        ...options,
        port: Option.getOrElse(port, () => USUAL_PORT),
        usualPort: Option.getOrElse(port, () => options.usualPort),
        // Only what 0.3.4 and older left behind starts it with a port.
        opensPort: options.background && Option.isSome(port),
        webRoot: Option.getOrElse(web, Program.builtWebRoot),
        workerRoot: Program.builtWorkerRoot(),
        cloudflare: standIn === undefined ? Cloudflare.endpoints : { api: `${standIn}/client/v4`, hubAt: () => standIn, domainAt: (hostname) => `http://${hostname}:${new URL(standIn).port}` },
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

const layerStarter = (directory: string, usualPort: number) =>
  Background.layer({ isBackground: false, usualPort }).pipe(
    Layer.provide(Programs.layer),
    Layer.provideMerge(DeviceConfig.layer(directory)),
  );
/** Prints the reason alone, for whoever started this command. */
const orExit = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catch((problem) =>
      Effect.sync(() => {
        console.error(problem.message);
        process.exitCode = 1;
      }),
    ),
  );

const start = Command.make("start", { directory, usualPort }, ({ directory, usualPort }) =>
  orExit(Effect.asVoid(Service.ensure(directory, usualPort))).pipe(Effect.provide(layerStarter(directory, usualPort))),
).pipe(Command.withDescription("Makes sure that the service runs, in this version. The desktop app uses this."));

const stop = Command.make("stop", { directory }, ({ directory }) =>
  Effect.gen(function* () {
    const found = yield* Service.find(directory);
    if (found === undefined) return yield* Console.log("The service isn't running.");
    if (found.running.background !== true) return yield* Console.log(`This hub was started by hand, as process ${found.running.pid}. Stop it there.`);
    yield* Service.stop(directory, found);
    return yield* Console.log("The service has stopped.");
  }),
).pipe(Command.withDescription("Stops the service until the next login, or until you open the app."));

const status = Command.make("status", { directory }, ({ directory }) =>
  Effect.flatMap(Service.find(directory), (found) =>
    Console.log(found === undefined ? "The hub isn't running." : `Running as process ${found.running.pid}${found.running.background === true ? ", as the service" : ", started by hand"}.`),
  ),
).pipe(Command.withDescription("Says whether the hub runs on this computer."));

const setup = Command.make("setup", { directory, usualPort }, ({ directory, usualPort }) =>
  SetupCommand.run({ directory, usualPort }).pipe(Effect.provide(layerStarter(directory, usualPort))),
).pipe(
  Command.withDescription("Asks where your hub is and whether it starts at login, for a computer without the desktop app."),
);

const up = Command.make(
  "up",
  { address: Argument.String("address").pipe(Argument.withDescription("Where your hub is, such as https://hub.example.com.")), directory, usualPort },
  ({ address, directory, usualPort }) =>
    SetupCommand.run({ directory, usualPort, home: address }).pipe(Effect.provide(layerStarter(directory, usualPort))),
).pipe(Command.withDescription("Connects this computer to the hub you have. It asks for the key, and then runs in the background."));

const project = Command.make("project").pipe(
  Command.withDescription("Says which projects have their folder on this computer, so that T3 Code can work on them here."),
  Command.withSubcommands([
    Command.make(
      "add",
      {
        folder: Argument.String("folder").pipe(Argument.withDescription("Defaults to the one you're in."), Argument.withDefault(".")),
        name: Flag.String("name").pipe(
          Flag.withDescription("The project it's for, which is made if there's none. Without this, it's the one with the same repository or with the folder's name."),
          Flag.optional,
        ),
        directory,
      },
      ({ folder, name, directory }) => orExit(ProjectCommands.add(directory, folder, Option.getOrUndefined(name))),
    ).pipe(Command.withDescription("Gives a folder to its project, and adds the project if it's new.")),
    Command.make(
      "import",
      {
        auto: Flag.Literals("auto", ["on", "off"]).pipe(Flag.withDescription("Whether its new projects come here by themselves from now on."), Flag.optional),
        directory,
      },
      ({ auto, directory }) => orExit(ProjectCommands.importT3(directory, Option.getOrUndefined(auto))),
    ).pipe(Command.withDescription("Adds the projects that T3 Code has on this computer. One that you delete here doesn't come back.")),
  ]),
);

const update = Command.make(
  "update",
  {
    version: Argument.String("version").pipe(Argument.withDescription("Such as 0.5.0. Defaults to the newest one."), Argument.optional),
    directory,
    usualPort,
  },
  ({ version, directory, usualPort }) => orExit(SelfUpdate.update({ version: Option.getOrUndefined(version), directory, usualPort })),
).pipe(Command.withDescription("Installs another version, and starts the service in it. Only for a hub from install.sh."));

serve.pipe(
  Command.withSubcommands([key, setup, up, project, update, start, stop, status]),
  Command.run({ version: VERSION }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
