import { PullRequest } from "@hub/contracts/model";
import { DeviceProblem } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { Programs, type Output } from "./Programs.ts";

/** The full name skips cmd.exe on Windows. */
export const defaultCommand = process.platform === "win32" ? "gh.exe" : "gh";

/** GitHub through its own command line, which is signed in already. So the hub needs no token. */
export class GitHub extends Context.Service<
  GitHub,
  {
    /** The address has to come from `readPullRequest`: it's an argument of another program. */
    readonly stateOf: (url: string) => Effect.Effect<PullRequest["state"], DeviceProblem>;
    readonly login: Effect.Effect<string, DeviceProblem>;
  }
>()("@hub/server/GitHub") {}

const problem = (message: string) => new DeviceProblem({ reason: "command-failed", message });

const failure = ({ code, stderr }: Output): DeviceProblem => {
  // That's what gh closes with when nobody is signed in.
  if (code === 4) return problem("GitHub's program isn't signed in. Run gh auth login in a terminal.");
  const line = stderr.trim().split("\n")[0] ?? "";
  return problem(line === "" ? "GitHub's program closed with an error." : `GitHub: ${line.slice(0, 300)}`);
};

const make = (command: string) =>
  Effect.gen(function* () {
    const programs = yield* Programs;
    const ask = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
      const output = yield* programs.run({ command, args }).pipe(
        Effect.mapError((error) =>
          error.reason === "command-missing" ? new DeviceProblem({ reason: "command-missing", message: "GitHub's program gh isn't installed. Get it from cli.github.com." }) : error,
        ),
      );
      return output.code === 0 ? output.stdout.trim() : yield* failure(output);
    });
    return GitHub.of({
      stateOf: Effect.fn("GitHub.stateOf")(function* (url: string) {
        const answer = yield* ask(["pr", "view", url, "--json", "state", "--jq", ".state"]);
        return yield* Schema.decodeUnknownEffect(PullRequest.fields.state)(answer.toLowerCase()).pipe(
          Effect.mapError(() => problem("GitHub's program gave an answer the hub doesn't understand.")),
        );
      }),
      login: ask(["api", "user", "--jq", ".login"]),
    });
  });

export const layer = (command = defaultCommand) => Layer.effect(GitHub, make(command));
