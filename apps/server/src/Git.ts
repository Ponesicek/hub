import type { DeviceProblem } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Programs } from "./Programs.ts";

export interface GitCommit {
  readonly sha: string;
  readonly at: number;
  readonly subject: string;
}

/** `git@github.com:me/app.git` and friends, as the address of the page. */
export const webAddress = (remote: string): string | null => {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/:\s]+@)([^/:\s]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/.exec(
    remote.trim(),
  );
  return match === null ? null : `https://${match[1]}/${match[2]}`;
};

export const parseLog = (output: string): ReadonlyArray<GitCommit> =>
  output.split("\n").flatMap((line) => {
    const [sha = "", seconds = "", ...subject] = line.split("\u001f");
    return /^[0-9a-f]{40,64}$/.test(sha) && /^\d+$/.test(seconds)
      ? [{ sha, at: Number(seconds) * 1000, subject: subject.join(" ").slice(0, 500) }]
      : [];
  });

/** Reads what you committed. The hub never changes a repository. */
export class Git extends Context.Service<
  Git,
  {
    readonly isRepository: (folder: string) => Effect.Effect<boolean, DeviceProblem>;
    readonly repositoryUrl: (folder: string) => Effect.Effect<string | null, DeviceProblem>;
    /** What new work starts from: the remote's main branch, or what's checked out if there's none. */
    readonly mainBranch: (folder: string) => Effect.Effect<string, DeviceProblem>;
    /** Your own commits on any branch, newest first. Empty for a folder without git. */
    readonly commits: (folder: string, sinceDays: number, limit: number) => Effect.Effect<ReadonlyArray<GitCommit>, DeviceProblem>;
  }
>()("@hub/server/Git") {}

const make = Effect.gen(function* () {
  const programs = yield* Programs;
  // The full name skips cmd.exe on Windows, which would act on the < and % in these arguments.
  const command = process.platform === "win32" ? "git.exe" : "git";
  const git = (folder: string, args: ReadonlyArray<string>) => programs.run({ command, args, cwd: folder });
  const read = (folder: string, args: ReadonlyArray<string>) =>
    Effect.map(git(folder, args), (output) => (output.code === 0 ? output.stdout.trim() : ""));

  return Git.of({
    isRepository: (folder) => Effect.map(read(folder, ["rev-parse", "--is-inside-work-tree"]), (text) => text === "true"),
    repositoryUrl: (folder) => Effect.map(read(folder, ["remote", "get-url", "origin"]), webAddress),
    mainBranch: (folder) => Effect.map(read(folder, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]), (name) => name || "HEAD"),
    commits: Effect.fn("Git.commits")(function* (folder: string, sinceDays: number, limit: number) {
      const email = yield* read(folder, ["config", "user.email"]);
      const output = yield* read(folder, [
        "log",
        "--branches",
        "--no-merges",
        `--since=${sinceDays}.days`,
        `--max-count=${limit}`,
        ...(email === "" ? [] : ["--fixed-strings", `--author=<${email}>`]),
        "--format=%H%x1f%ct%x1f%s",
      ]);
      return parseLog(output);
    }),
  });
});

export const layer = Layer.effect(Git, make);
