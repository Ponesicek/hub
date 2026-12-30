import { DeviceProblem, DeviceRpcs } from "@hub/contracts/rpc";
import { serverProblem } from "@hub/server-core/Handlers";
import { Records } from "@hub/server-core/Records";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { DeviceConfig } from "./DeviceConfig.ts";
import { DevicePreferences } from "./DevicePreferences.ts";
import { Git } from "./Git.ts";
import { GitWorker } from "./GitWorker.ts";
import { Programs } from "./Programs.ts";
import { Sync } from "./Sync.ts";
import { T3Code } from "./T3Code.ts";

export const layer = DeviceRpcs.toLayer(
  Effect.gen(function* () {
    const records = yield* Records;
    const config = yield* DeviceConfig;
    const preferences = yield* DevicePreferences;
    const programs = yield* Programs;
    const git = yield* Git;
    const gitWorker = yield* GitWorker;
    const t3 = yield* T3Code;
    const sync = yield* Sync;
    const fs = yield* FileSystem.FileSystem;

    const storage = serverProblem("reading this computer's settings");
    const isFolder = (path: string) =>
      fs.stat(path).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
    const folderOf = Effect.fnUntraced(function* (projectId: string) {
      const { checkout } = yield* storage(records.load(["checkout"]));
      const path = checkout.get(`${projectId}:${config.deviceId}`)?.path ?? "";
      if (path === "") {
        return yield* new DeviceProblem({ reason: "no-folder", message: "This project has no code folder on this computer." });
      }
      if (!(yield* isFolder(path))) {
        return yield* new DeviceProblem({ reason: "folder-missing", message: `The folder ${path} doesn't exist.` });
      }
      return path;
    });

    return DeviceRpcs.of({
      OpenProject: Effect.fnUntraced(function* ({ projectId }) {
        const cwd = yield* folderOf(projectId);
        const { editorCommand } = yield* storage(preferences.get);
        yield* programs.open({ command: editorCommand, cwd });
      }),
      CheckFolder: Effect.fnUntraced(function* ({ path }) {
        if (!(yield* isFolder(path))) return { exists: false, isGitRepo: false, repoUrl: null };
        const isGitRepo = yield* Effect.orElseSucceed(git.isRepository(path), () => false);
        const repoUrl = isGitRepo ? yield* Effect.orElseSucceed(git.repositoryUrl(path), () => null) : null;
        // The folder was probably just chosen, so its commits are wanted soon.
        yield* gitWorker.scan.pipe(Effect.delay("2 seconds"), Effect.forkDetach);
        return { exists: true, isGitRepo, repoUrl };
      }),
      LastCommit: Effect.fnUntraced(function* ({ projectId }) {
        const commits = yield* git.commits(yield* folderOf(projectId), 14, 1);
        return commits[0]?.subject ?? null;
      }),
      GetDeviceSettings: () => storage(preferences.get),
      SaveDeviceSettings: (settings) => storage(preferences.save(settings)),
      CheckT3: () => Effect.map(t3.version, (version) => ({ version })),
      GetSyncStatus: () => storage(sync.status),
      ConnectSync: ({ url, key }) =>
        sync.connect(url, key).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      DisconnectSync: () => storage(sync.disconnect),
      GetPhoneLink: () => storage(sync.phoneLink),
    });
  }),
);
