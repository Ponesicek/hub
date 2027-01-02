import { CLOUDFLARE_TOKEN_PAGE, type Address } from "@hub/contracts/rpc";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Prompt from "effect/cli/Prompt";

import * as DeviceConfig from "./DeviceConfig.ts";
import * as HubClient from "./HubClient.ts";
import * as Program from "./Program.ts";
import * as Service from "./Service.ts";

interface Options {
  readonly directory: string;
  readonly usualPort: number;
  /** The address of the hub to connect to. Then it only asks for the key, and keeps running in the background. */
  readonly home?: string;
}

const ask = Effect.fnUntraced(function* ({ directory, usualPort, home }: Options) {
  const path = yield* Path.Path;
  const found = yield* Service.ensure(directory, usualPort);
  const { key: accessKey, running } = found;
  const hub = yield* HubClient.connect(found);

  const place = home !== undefined ? "connect" : yield* Prompt.run(
    Prompt.Select({
      message: "Where is your hub?",
      choices: [
        { title: "Set up a new one on Cloudflare", value: "cloudflare", description: "Free, with a Cloudflare account" },
        { title: "Connect to a hub I already have", value: "connect", description: "On Cloudflare or on another computer" },
        { title: "Host it here for my other devices", value: "host", description: "With Tailscale, from anywhere, while this computer is on" },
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
    const connect = (known?: string): Effect.Effect<void, unknown, Prompt.Environment> => Effect.gen(function* () {
      const url = known ?? (yield* Prompt.run(Prompt.String({ message: "Its address" })));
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
        Effect.catchTags({ DeviceProblem: (problem) => Effect.andThen(Console.log(problem.message), connect(problem.reason === "wrong-key" ? url : undefined)) }),
      );
    });
    yield* connect(home);
    yield* Console.log("Connected.");
  }
  if (place === "host") {
    yield* hub.SetHosting({ on: true }).pipe(
      Effect.flatMap(({ hosting }) => Console.log(`Your other devices find it at ${hosting.address}\nThe key is ${hosting.key}`)),
      Effect.catchTags({ DeviceProblem: (problem) => Console.log(`${problem.message}\nYou can turn it on later in Settings.`) }),
    );
  }

  const { background } = yield* hub.GetSetup();
  const isService = running.background === true;
  const wants =
    background.supported &&
    (home !== undefined || (yield* Prompt.run(Prompt.Confirm({ message: "Keep it running in the background, from login on?", initial: true }))));
  if (background.supported && wants !== background.on) yield* hub.SetBackground({ on: wants });
  // Without the desktop app, your browser is the only way to see it.
  const { local } = isService ? yield* hub.SetLocalPort({ on: true }) : yield* hub.GetSetup();
  yield* hub.FinishSetup();
  // From now on the system runs it, and starts it again if it stops.
  if (wants && isService) yield* Service.ensure(directory, usualPort, { again: true });
  const isUsual = path.resolve(directory) === path.resolve(DeviceConfig.defaultDirectory());
  const program = Program.installation() === undefined ? ["node", path.relative(process.cwd(), process.argv[1] ?? "")] : ["hub"];
  const commandFor = (...words: ReadonlyArray<string>) => [...program, ...words, ...(isUsual ? [] : ["--data", directory])].join(" ");
  yield* Console.log(`Done. Open http://localhost:${local.port}/#key=${encodeURIComponent(accessKey)}`);
  if (!wants) yield* Console.log(`It runs until you restart the computer. Start it again with: ${commandFor("start")}`);
  yield* Console.log(`Add a project's folder with: ${commandFor("project", "add", "<folder>")}\nOr everything that T3 Code has here with: ${commandFor("project", "import")}`);
  if (wants && process.platform === "linux") {
    yield* Console.log("On a server that nobody logs in to, also run: loginctl enable-linger");
  }
});

/** The questions of the first start, in a terminal. */
export const run = (options: Options) => Effect.scoped(ask(options));
