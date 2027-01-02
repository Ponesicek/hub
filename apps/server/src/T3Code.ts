import type { PullRequest } from "@hub/contracts/model";
import { DeviceProblem } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DevicePreferences } from "./DevicePreferences.ts";
import { Programs, type Output } from "./Programs.ts";

const Launched = Schema.fromJsonString(Schema.Struct({ threadId: Schema.String }));

const ListedPullRequest = Schema.Struct({
  url: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  state: Schema.NullOr(Schema.Literals(["open", "closed", "merged"])),
});
const Threads = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      link: Schema.optional(Schema.NullOr(Schema.String)),
      pullRequests: Schema.optional(Schema.Array(ListedPullRequest)),
    }),
  ),
);

/** A row of `projection_projects`. An older T3 Code has no archive. */
const ProjectRows = Schema.Array(
  Schema.Struct({
    project_id: Schema.String,
    title: Schema.String,
    workspace_root: Schema.String,
    deleted_at: Schema.NullOr(Schema.String),
    archived_at: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

export interface Project {
  readonly id: string;
  readonly title: string;
  readonly folder: string;
}

/** The database that T3 Code uses now. Its name changes with its format, and the older one stays. */
const databaseIn = (home: string): string | undefined => {
  const folder = NodePath.join(home, "userdata");
  return NodeFS.readdirSync(folder)
    .filter((name) => /^state\w*\.sqlite$/.test(name))
    .map((name) => NodePath.join(folder, name))
    .sort((a, b) => NodeFS.statSync(b).mtimeMs - NodeFS.statSync(a).mtimeMs)[0];
};

export interface Thread {
  readonly threadId: string;
  readonly url: string | null;
  readonly pullRequest: PullRequest | null;
}

/**
 * The one pull request to show for a thread. An open one means the work isn't over; otherwise
 * something merged counts as finished, even when an earlier attempt was closed.
 */
export const mainPullRequest = (
  found: ReadonlyArray<typeof ListedPullRequest.Type>,
): PullRequest | null => {
  const usable = found.flatMap((item) =>
    item.state !== null && /^https?:\/\/\S+$/i.test(item.url)
      ? [{ url: item.url, repository: item.repository, number: item.number, state: item.state }]
      : [],
  );
  for (const state of ["open", "merged", "closed"] as const) {
    const newest = usable.filter((item) => item.state === state).sort((a, b) => b.number - a.number)[0];
    if (newest !== undefined) return newest;
  }
  return null;
};

/** T3 Code through its own command line, the interface it offers to other programs. That can't list projects, so only those come from its database. */
export class T3Code extends Context.Service<
  T3Code,
  {
    readonly version: Effect.Effect<string, DeviceProblem>;
    /** With `worktreeFrom`, the thread gets a new worktree that starts from that branch. */
    readonly start: (folder: string, message: string, worktreeFrom?: string) => Effect.Effect<string, DeviceProblem>;
    /** The ones on this computer. T3 Code doesn't have to run. */
    readonly projects: Effect.Effect<ReadonlyArray<Project>, DeviceProblem>;
    readonly threads: (folder: string) => Effect.Effect<ReadonlyArray<Thread>, DeviceProblem>;
  }
>()("@hub/server/T3Code") {}

const make = (home: string) => Effect.gen(function* () {
  const programs = yield* Programs;
  const preferences = yield* DevicePreferences;

  const call = Effect.fnUntraced(function* (
    args: ReadonlyArray<string>,
    options: { cwd?: string; input?: string; timeoutMs?: number } = {},
  ) {
    const { t3Command } = yield* preferences.get.pipe(Effect.orDie);
    return yield* programs.run({ command: t3Command, args, ...options });
  });

  const failure = (output: Output) => {
    const line = (output.stderr.trim() || output.stdout.trim()).split("\n").at(-1) ?? "";
    return new DeviceProblem({
      reason: "command-failed",
      message: line === "" ? "T3 Code closed with an error." : `T3 Code: ${line.slice(0, 300)}`,
    });
  };
  const unreadable = () =>
    new DeviceProblem({ reason: "command-failed", message: "T3 Code gave an answer the hub doesn't understand." });

  const start = Effect.fn("T3Code.start")(function* (folder: string, message: string, worktreeFrom?: string) {
    const place = worktreeFrom === undefined ? [] : ["--worktree", worktreeFrom];
    const launch = (...model: ReadonlyArray<string>) =>
      call(["thread", "start", ".", "-", "--json", ...place, ...model], { cwd: folder, input: message, timeoutMs: 120_000 });
    let output = yield* launch();
    if (output.code !== 0 && /no t3 code project matches/i.test(output.stderr + output.stdout)) {
      // The folder isn't in T3 Code yet. Nothing was started, so adding it and trying again is safe.
      const added = yield* call(["project", "add", "."], { cwd: folder, timeoutMs: 60_000 });
      if (added.code !== 0) return yield* failure(added);
      output = yield* launch();
    }
    if (output.code !== 0 && /no default model/i.test(output.stderr + output.stdout)) {
      const { t3Model } = yield* preferences.get.pipe(Effect.orDie);
      const slash = t3Model.indexOf("/");
      if (slash === -1) {
        return yield* new DeviceProblem({
          reason: "command-failed",
          message: "T3 Code doesn't know which model to use for this project. Choose one in the hub's Settings, or in the project's settings in T3 Code.",
        });
      }
      output = yield* launch("--provider", t3Model.slice(0, slash), "--model", t3Model.slice(slash + 1));
    }
    if (output.code !== 0) return yield* failure(output);
    const { threadId } = yield* Schema.decodeEffect(Launched)(output.stdout.trim()).pipe(Effect.mapError(unreadable));
    return threadId;
  });

  const threads = Effect.fn("T3Code.threads")(function* (folder: string) {
    const output = yield* call(["thread", "list", "--json"], { cwd: folder, timeoutMs: 60_000 });
    if (output.code !== 0) return yield* failure(output);
    const listed = yield* Schema.decodeEffect(Threads)(output.stdout.trim()).pipe(Effect.mapError(unreadable));
    return listed.map((thread) => ({
      threadId: thread.threadId,
      url: thread.link != null && /^https?:\/\/\S+$/i.test(thread.link) ? thread.link : null,
      pullRequest: mainPullRequest(thread.pullRequests ?? []),
    }));
  });

  const projects = Effect.try({
    try: () => {
      const file = databaseIn(home);
      if (file === undefined) throw new Error("There's no database");
      const database = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
      try {
        return database.prepare("SELECT * FROM projection_projects").all();
      } finally {
        database.close();
      }
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ProjectRows)),
    Effect.tapError((cause) => Effect.logWarning("Couldn't read T3 Code's projects", cause)),
    Effect.mapError(() => new DeviceProblem({ reason: "command-failed", message: `Couldn't read T3 Code's projects in ${home}. Is it installed on this computer?` })),
    Effect.map((rows) =>
      rows.flatMap(({ project_id: id, title, workspace_root: folder, deleted_at, archived_at }) => {
        // What's in its own folder is for threads without a project.
        const isOwn = !NodePath.relative(home, folder).startsWith("..");
        return deleted_at !== null || archived_at != null || isOwn || !NodePath.isAbsolute(folder) ? [] : [{ id, title, folder }];
      }),
    ),
    Effect.withSpan("T3Code.projects"),
  );

  const version = Effect.gen(function* () {
    const output = yield* call(["--version"]);
    return output.code === 0 ? output.stdout.trim() : yield* failure(output);
  });

  return T3Code.of({ version, start, projects, threads });
});

export const layer = (home = process.env["T3CODE_HOME"] || NodePath.join(NodeOS.homedir(), ".t3")) => Layer.effect(T3Code, make(home));
