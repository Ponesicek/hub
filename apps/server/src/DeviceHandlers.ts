import { DeviceProblem, DeviceRpcs } from "@hub/contracts/rpc";
import { serverProblem } from "@hub/server-core/Handlers";
import { Records } from "@hub/server-core/Records";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { Background } from "./Background.ts";
import { DeviceConfig } from "./DeviceConfig.ts";
import { DevicePreferences } from "./DevicePreferences.ts";
import { Doors } from "./Doors.ts";
import { Git } from "./Git.ts";
import { GitHub } from "./GitHub.ts";
import { GitWorker } from "./GitWorker.ts";
import { Hosting } from "./Hosting.ts";
import { Programs } from "./Programs.ts";
import { ProjectFolders } from "./ProjectFolders.ts";
import { Sync } from "./Sync.ts";
import { T3Code } from "./T3Code.ts";
import { Tailnet } from "./Tailnet.ts";

export const layer = DeviceRpcs.toLayer(
  Effect.gen(function* () {
    const records = yield* Records;
    const config = yield* DeviceConfig;
    const preferences = yield* DevicePreferences;
    const programs = yield* Programs;
    const git = yield* Git;
    const gitWorker = yield* GitWorker;
    const t3 = yield* T3Code;
    const folders = yield* ProjectFolders;
    const sync = yield* Sync;
    const hosting = yield* Hosting;
    const github = yield* GitHub;
    const background = yield* Background;
    const doors = yield* Doors;
    const tailnet = yield* Tailnet;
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

    /** A hub from before there was a first start, or one that has been used already, needs no questions. */
    const isSetUp = Effect.gen(function* () {
      if (Option.isSome(yield* records.getMeta("setup.done"))) return true;
      if ((yield* sync.status).url !== null) return true;
      const { project, task, note } = yield* records.load(["project", "task", "note"]);
      return project.size + task.size + note.size > 0;
    });
    const setup = Effect.gen(function* () {
      return { done: yield* storage(isSetUp), background: yield* background.status, hosting: yield* storage(tailnet.status), ...(yield* storage(doors.status)), followsT3: yield* storage(folders.followsT3) };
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
      AddFolder: ({ path, name }) => folders.add(path, name).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      ImportT3Projects: () => folders.importT3.pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      LastCommit: Effect.fnUntraced(function* ({ projectId }) {
        const commits = yield* git.commits(yield* folderOf(projectId), 14, 1);
        return commits[0]?.subject ?? null;
      }),
      SendPrompt: Effect.fnUntraced(function* ({ projectId, text }) {
        const folder = yield* folderOf(projectId);
        const threadId = yield* t3.start(folder, text);
        // The thread runs by now, so not finding its address is no reason to say that it failed.
        const threads = yield* Effect.orElseSucceed(t3.threads(folder), () => []);
        return { threadUrl: threads.find((thread) => thread.threadId === threadId)?.url ?? null };
      }),
      GetDeviceSettings: () => storage(preferences.get),
      SaveDeviceSettings: (settings) => storage(preferences.save(settings)).pipe(Effect.tap(Effect.forkDetach(sync.lookForT3))),
      CheckT3: () => Effect.map(t3.version, (version) => ({ version })),
      CheckGitHub: () => Effect.map(github.login, (login) => ({ login })),
      GetSyncStatus: () => storage(sync.status),
      ConnectSync: ({ url, key, choice }) =>
        sync.connect(url, key, choice).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      ChooseData: ({ choice }) => sync.chooseData(choice).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      EnterKey: ({ key }) => sync.enterKey(key).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      DisconnectSync: () => storage(sync.disconnect),
      ListCloudflareAccounts: ({ token }) => hosting.accounts(token),
      SetUpCloudflare: ({ token, accountId }) =>
        sync.setUp(token, accountId).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      UpdateCloudflare: () => sync.updateCloud.pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      ListDomains: ({ token }) => sync.domains(token).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      SetDomain: ({ hostname, zone }) => sync.setDomain(hostname, zone).pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      RemoveDomain: () => sync.removeDomain.pipe(Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) })),
      GetPhoneLink: () => storage(sync.phoneLink),
      GetSetup: () => setup,
      FinishSetup: () => storage(records.setMeta("setup.done", "1")),
      SetBackground: ({ on }) => Effect.andThen(background.set(on), setup),
      SetLocalPort: ({ on }) =>
        doors.setLocal(on).pipe(
          Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) }),
          Effect.andThen(setup),
        ),
      FollowT3: ({ on }) => Effect.andThen(storage(folders.followT3(on)), setup),
      SetHosting: ({ on }) =>
        tailnet.set(on).pipe(
          Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) }),
          Effect.andThen(setup),
        ),
      ClosePlain: () =>
        doors.closePlain.pipe(
          Effect.catchTags({ SqlError: (error) => storage(Effect.fail(error)) }),
          Effect.andThen(setup),
        ),
    });
  }),
);
