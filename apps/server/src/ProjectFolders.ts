import { DeviceProblem } from "@hub/contracts/rpc";
import { addFolder, type FolderAdded } from "@hub/domain/folders";
import { Records } from "@hub/server-core/Records";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import type { SqlError } from "effect/sql/SqlError";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { DeviceConfig } from "./DeviceConfig.ts";
import { Git } from "./Git.ts";
import { GitWorker } from "./GitWorker.ts";
import { Sync, T3_PROJECTS } from "./Sync.ts";
import { T3Code } from "./T3Code.ts";

/** Whether new projects in T3 Code come here by themselves. */
const FOLLOWS_T3 = "t3.follows";

/** Names of projects: new ones, and ones that were there and have their folder here now. */
export interface Imported {
  readonly added: ReadonlyArray<string>;
  readonly linked: ReadonlyArray<string>;
}

/** Gives folders on this computer to their projects, for a computer where nobody does it in the app. */
export class ProjectFolders extends Context.Service<
  ProjectFolders,
  {
    readonly add: (path: string, name?: string) => Effect.Effect<Omit<FolderAdded, "changes">, DeviceProblem | SqlError>;
    /** Takes over what T3 Code has on this computer. Each of its projects comes once, so what you remove here stays away. */
    readonly importT3: Effect.Effect<Imported, DeviceProblem | SqlError>;
    readonly followsT3: Effect.Effect<boolean, SqlError>;
    readonly followT3: (on: boolean) => Effect.Effect<void, SqlError>;
    /** Imports if that's turned on, and if this computer knows which projects there are. */
    readonly follow: Effect.Effect<void>;
  }
>()("@hub/server/ProjectFolders") {}

const make = Effect.gen(function* () {
  const records = yield* Records;
  const config = yield* DeviceConfig;
  const git = yield* Git;
  const gitWorker = yield* GitWorker;
  const t3 = yield* T3Code;
  const sync = yield* Sync;
  const fs = yield* FileSystem.FileSystem;
  const oneAtATime = yield* Semaphore.make(1);

  const isFolder = (path: string) =>
    fs.stat(path).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );

  const give = Effect.fnUntraced(function* (path: string, name: string, isNamed: boolean) {
    const repoUrl = (yield* Effect.orElseSucceed(git.repositoryUrl(path), () => null)) ?? "";
    let result: Omit<FolderAdded, "changes"> = { name, outcome: "known" };
    yield* records.act(["project", "checkout"], (state, now) => {
      const { changes, ...rest } = addFolder(state, config.deviceId, { path, name, isNamed, repoUrl }, now);
      result = rest;
      return changes;
    });
    return result;
  });

  /** A computer that was just connected may not have heard of your projects yet, and would add them again. */
  const catchUp = sync.syncNow.pipe(Effect.timeoutOption("20 seconds"));
  const readCommits = gitWorker.scan.pipe(Effect.forkDetach);

  const add = Effect.fn("ProjectFolders.add")(function* (path: string, name?: string) {
    if (!NodePath.isAbsolute(path) || !(yield* isFolder(path))) {
      return yield* new DeviceProblem({ reason: "folder-missing", message: `There's no folder at ${path}.` });
    }
    yield* catchUp;
    const folder = NodePath.resolve(path);
    const chosen = name?.trim() ?? "";
    const result = yield* give(folder, chosen || NodePath.basename(folder) || folder, chosen !== "");
    yield* readCommits;
    return result;
  }, (adding) => oneAtATime.withPermit(adding));

  const seen = Effect.map(records.getMeta(T3_PROJECTS), (saved) => new Set(JSON.parse(Option.getOrElse(saved, () => "[]")) as ReadonlyArray<string>));

  const takeOver = Effect.gen(function* () {
    const known = yield* seen;
    const added: Array<string> = [];
    const linked: Array<string> = [];
    // A repository comes before the folders inside it, so that it's the one that gets the repository's project.
    const waiting = (yield* t3.projects).filter(({ id }) => !known.has(id)).sort((a, b) => (a.folder < b.folder ? -1 : 1));
    for (const { id, title, folder } of waiting) {
      // The home folder holds projects and isn't one. A folder that's missing may be on a disk that comes back.
      if (NodePath.relative(NodeOS.homedir(), folder) === "" || !(yield* isFolder(folder))) continue;
      const { name, outcome } = yield* give(folder, title.trim() || NodePath.basename(folder), false);
      if (outcome === "added") added.push(name);
      if (outcome === "linked") linked.push(name);
      known.add(id);
      yield* records.setMeta(T3_PROJECTS, JSON.stringify([...known]));
    }
    if (added.length + linked.length > 0) yield* readCommits;
    return { added, linked };
  });
  const importT3 = catchUp.pipe(Effect.andThen(takeOver), (importing) => oneAtATime.withPermit(importing), Effect.withSpan("ProjectFolders.importT3"));

  const followsT3 = Effect.map(records.getMeta(FOLLOWS_T3), (saved) => Option.getOrElse(saved, () => "") === "1");
  const followT3 = (on: boolean) => records.setMeta(FOLLOWS_T3, on ? "1" : "");

  const follow = Effect.gen(function* () {
    if (!(yield* followsT3)) return;
    yield* catchUp;
    const { url, state, lastSyncedAt } = yield* sync.status;
    if (url !== null && (lastSyncedAt === null || state === "offline" || state === "problem")) return;
    const { added, linked } = yield* takeOver;
    if (added.length + linked.length > 0) yield* Effect.logInfo("Took over projects from T3 Code").pipe(Effect.annotateLogs({ added: added.length, linked: linked.length }));
  }).pipe(
    (following) => oneAtATime.withPermit(following),
    Effect.catch((error) => Effect.logWarning("Couldn't take over projects from T3 Code", error)),
    Effect.withSpan("ProjectFolders.follow"),
  );

  return ProjectFolders.of({ add, importT3, followsT3, followT3, follow });
});

export const layer = Layer.effect(ProjectFolders, make);

export const layerBackground = Layer.effectDiscard(
  Effect.flatMap(ProjectFolders, ({ follow }) => follow.pipe(Effect.repeat(Schedule.spaced("5 minutes")), Effect.forkScoped)),
);
