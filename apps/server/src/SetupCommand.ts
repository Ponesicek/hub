import { CLOUDFLARE_TOKEN_PAGE, DeviceProblem, HubRpcs, type Address } from "@hub/contracts/rpc";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Prompt from "effect/cli/Prompt";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";

import * as DeviceConfig from "./DeviceConfig.ts";
import * as HubServer from "./HubServer.ts";
import * as Program from "./Program.ts";

const readRunning = Effect.gen(function* () {
  const { runningPath } = yield* DeviceConfig.DeviceConfig;
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(runningPath).pipe(Effect.flatMap(Schema.decodeEffect(DeviceConfig.Running)), Effect.option);
});

/** The hub that already runs on this folder, or else one that runs only while you answer. */
const findOrStart = Effect.fnUntraced(function* (directory: string, port: number) {
  yield* Layer.build(HubServer.layer({ directory, host: "127.0.0.1", port, webRoot: Program.builtWebRoot(), workerRoot: Program.builtWorkerRoot() })).pipe(
    Effect.catchTags({ HubAlreadyRunning: () => Effect.void }),
  );
  const running = yield* readRunning;
  if (Option.isNone(running)) return yield* new DeviceProblem({ reason: "unreachable", message: "The hub didn't start." });
  return running.value.port;
});

const ask = Effect.fnUntraced(function* (directory: string, wantedPort: number) {
  const { accessKey } = yield* DeviceConfig.DeviceConfig;
  const path = yield* Path.Path;
  const port = yield* findOrStart(directory, wantedPort);
  const hub = yield* RpcClient.make(HubRpcs).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({
        url: `http://127.0.0.1:${port}/api/rpc`,
        transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(Redacted.value(accessKey))),
      }).pipe(Layer.provide(RpcSerialization.layerJson), Layer.provide(FetchHttpClient.layer)),
    ),
  );

  const place = yield* Prompt.run(
    Prompt.Select({
      message: "Where is your hub?",
      choices: [
        { title: "Set up a new one on Cloudflare", value: "cloudflare", description: "Free, with a Cloudflare account" },
        { title: "Connect to a hub I already have", value: "connect", description: "On Cloudflare or on another computer" },
        { title: "Host it here for my other devices", value: "host", description: "Over your private network, such as Tailscale" },
        { title: "Only on this computer", value: "here", description: "You can connect it later" },
      ],
    }),
  );
  if (place === "cloudflare") {
    yield* Console.log(
      `Make a token here, and don't change what's filled in:\n${CLOUDFLARE_TOKEN_PAGE}\nIt's saved on this computer only, and can change every Worker in your account.`,
    );
    const setUp: Effect.Effect<Address, unknown, Prompt.Environment> = Effect.gen(function* () {
      const token = Redacted.value(yield* Prompt.run(Prompt.Password({ message: "The token" })));
      const accounts = yield* hub.ListCloudflareAccounts({ token });
      const [only] = accounts;
      const accountId =
        accounts.length === 1 && only !== undefined
          ? only.id
          : yield* Prompt.run(
              Prompt.Select({ message: "Which account?", choices: accounts.map(({ id, name }) => ({ title: name, value: id })) }),
            );
      yield* Console.log("Putting your hub online. This takes about a minute.");
      return yield* hub.SetUpCloudflare({ token, accountId });
    }).pipe(Effect.catchTags({ DeviceProblem: (problem) => Effect.andThen(Console.log(problem.message), setUp) }));
    const { url, key } = yield* setUp;
    yield* Console.log(`Your hub is at ${url}\nThe key is ${key}\nKeep it in your password manager: it opens everything in the hub.`);
  }
  if (place === "connect") {
    const connect: Effect.Effect<void, unknown, Prompt.Environment> = Effect.gen(function* () {
      const url = yield* Prompt.run(Prompt.String({ message: "Its address" }));
      const key = yield* Prompt.run(Prompt.Password({ message: "Its key" }));
      const address = { url, key: Redacted.value(key) };
      yield* hub.ConnectSync(address).pipe(
        Effect.catchIf(
          (problem) => problem._tag === "DeviceProblem" && problem.reason === "other-hub",
          () =>
            Effect.flatMap(
              Prompt.run(
                Prompt.Select({
                  message: "That hub has other data than this computer. What should happen with it?",
                  choices: [
                    { title: "Use what's there", value: "replace" as const, description: "This computer's data goes to the folder set-aside" },
                    { title: "Combine both", value: "combine" as const, description: "You can't take them apart again" },
                  ],
                }),
              ),
              (choice) => hub.ConnectSync({ ...address, choice }),
            ),
        ),
        Effect.catchTags({ DeviceProblem: (problem) => Effect.andThen(Console.log(problem.message), connect) }),
      );
    });
    yield* connect;
    yield* Console.log("Connected.");
  }
  if (place === "host") {
    const { sharing } = yield* hub.SetSharing({ on: true });
    yield* Console.log(
      sharing.addresses.length === 0
        ? "This computer isn't in a private network now. The hub opens to it as soon as it is."
        : `Your other devices find it at ${sharing.addresses.join(" or ")}\nThe key is ${sharing.key}`,
    );
  }

  const isUsual = path.resolve(directory) === path.resolve(DeviceConfig.defaultDirectory());
  const command = [
    "node",
    path.relative(process.cwd(), process.argv[1] ?? ""),
    ...(isUsual ? [] : ["--data", directory]),
    ...(port === 4790 ? [] : ["--port", String(port)]),
  ].join(" ");
  const { background } = yield* hub.GetSetup();
  const wants =
    background.supported &&
    (yield* Prompt.run(Prompt.Confirm({ message: "Keep it running in the background, from login on?", initial: true })));
  if (background.supported && wants !== background.on) yield* hub.SetBackground({ on: wants });
  yield* hub.FinishSetup();
  yield* Console.log(
    wants
      ? `Done. Open http://localhost:${port}/#key=${Redacted.value(accessKey)}`
      : `Done. Start it with: ${command}`,
  );
  if (wants && process.platform === "linux") {
    yield* Console.log("On a server that nobody logs in to, also run: loginctl enable-linger");
  }
});

/** The questions of the first start, in a terminal. */
export const run = (options: { readonly directory: string; readonly port: number }) =>
  ask(options.directory, options.port).pipe(Effect.scoped, Effect.provide(DeviceConfig.layer(options.directory)));
