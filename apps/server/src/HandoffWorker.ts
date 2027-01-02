import type { Kind } from "@hub/contracts/model";
import { DeviceProblem } from "@hub/contracts/rpc";
import { DAY_MS } from "@hub/domain/days";
import { handoffMessage, textsFor } from "@hub/domain/handoff";
import { picturesIn } from "@hub/domain/notes";
import { liveTasks, pullRequestSeen, updateHandoff } from "@hub/domain/rules";
import type { HubState, Rec } from "@hub/domain/state";
import { taskAttachments } from "@hub/domain/views";
import { pictureType } from "@hub/server-core/Http";
import { Home } from "@hub/server-core/Home";
import { ObjectStore, type ObjectStoreError } from "@hub/server-core/ObjectStore";
import { Records } from "@hub/server-core/Records";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { DeviceConfig } from "./DeviceConfig.ts";
import { Git } from "./Git.ts";
import { Live } from "./Live.ts";
import { T3Code, type Thread } from "./T3Code.ts";

const messageKinds: ReadonlyArray<Kind> = ["project", "task", "note", "noteVersion", "attachment", "checkout"];
/** After this long without an end, someone forgot the thread. Stop asking T3 Code about it. */
const WATCHED_DAYS = 60;

/**
 * Does what pressing A asked for: starts the thread, then follows its pull request. It reacts to
 * saved records and not to requests, so a phone can press A, and a restart loses nothing.
 */
export class HandoffWorker extends Context.Service<
  HandoffWorker,
  {
    /** Marks hand-overs a crash interrupted. We can't know whether their thread was started. */
    readonly recover: Effect.Effect<void>;
    readonly startQueued: Effect.Effect<void>;
    readonly checkPullRequests: Effect.Effect<void>;
    /** The agent needs pictures as files with an extension. Returns where each one is, by hash. */
    readonly savePictures: (hashes: ReadonlyArray<string>) => Effect.Effect<ReadonlyMap<string, string>, ObjectStoreError | PlatformError>;
    /** Waits until no thread is being started, and lets none start meanwhile. */
    readonly whileIdle: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@hub/server/HandoffWorker") {}

/** News and the timer each go through the queue, and may do so at the same time. */
const STARTERS = 2;

const make = Effect.gen(function* () {
  const starting = yield* Semaphore.make(STARTERS);
  const records = yield* Records;
  const home = yield* Home;
  const objects = yield* ObjectStore;
  const t3 = yield* T3Code;
  const git = yield* Git;
  const config = yield* DeviceConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const mine = (state: HubState, status: NonNullable<Rec<"task">["handoff"]>["status"]) =>
    liveTasks(state).filter(
      (task) =>
        task.place === "t3" && task.handoff?.deviceId === config.deviceId && task.handoff.status === status,
    );

  const folderOf = (state: HubState, projectId: string | null) =>
    state.checkout.get(`${projectId}:${config.deviceId}`)?.path ?? "";

  const startedAt = yield* Clock.currentTimeMillis;
  /**
   * Whether this machine is the one to start it. What you press here starts at once, also offline.
   * Anything else may have been given to another machine since, and only the home hub knows.
   */
  const mayStart = Effect.fnUntraced(function* ({ id: taskId, handoff }: Rec<"task">) {
    if (handoff === null) return false;
    const { deviceId, requestedAt, from } = handoff;
    if (from === config.deviceId && requestedAt >= startedAt) return true;
    return yield* home.claim({ taskId, deviceId, requestedAt }).pipe(
      Effect.catch((error) => Effect.as(Effect.logDebug("Couldn't ask whether to start a task", error), false)),
    );
  });
  /** Marks it, unless it changed while we asked. */
  const take = Effect.fnUntraced(function* (wanted: Rec<"task">) {
    let taken = false;
    yield* records.act(["task"], (state) => {
      const task = mine(state, "queued").find((item) => item.id === wanted.id && item.handoff?.requestedAt === wanted.handoff?.requestedAt);
      taken = task !== undefined;
      return task === undefined ? [] : updateHandoff(task, { status: "starting" });
    });
    return taken;
  });

  const update = (taskId: string, fields: Parameters<typeof updateHandoff>[1]) =>
    records.act(["task"], (state) => {
      const task = state.task.get(taskId);
      return task === undefined ? [] : updateHandoff(task, fields);
    });

  const savePictures = Effect.fnUntraced(function* (hashes: ReadonlyArray<string>) {
    const saved = new Map<string, string>();
    for (const hash of hashes) {
      const bytes = yield* objects.get(`files/${hash}`);
      const type = Option.isSome(bytes) ? pictureType(bytes.value) : undefined;
      if (Option.isNone(bytes) || type === undefined) continue;
      const file = path.join(config.picturesPath, `${hash}.${type.slice("image/".length)}`);
      yield* fs.makeDirectory(config.picturesPath, { recursive: true });
      yield* fs.writeFile(file, bytes.value);
      saved.set(hash, file);
    }
    return saved;
  });

  const start = Effect.fn("HandoffWorker.start")(function* (taskId: string) {
    const state = yield* records.load(messageKinds);
    const task = state.task.get(taskId);
    if (task === undefined) return;
    const folder = folderOf(state, task.projectId);
    if (folder === "") {
      return yield* new DeviceProblem({ reason: "no-folder", message: "This project has no code folder on this computer." });
    }
    if (!(yield* fs.exists(folder))) {
      return yield* new DeviceProblem({ reason: "folder-missing", message: `The folder ${folder} doesn't exist.` });
    }
    const pictures = yield* savePictures(taskAttachments(state, taskId).map((item) => item.hash));
    const inTexts = textsFor(state, task).flatMap(picturesIn);
    const message = handoffMessage(state, task, [...pictures.values()], yield* savePictures(inTexts));
    const threadId = yield* t3.start(folder, message, task.handoff?.worktree === true ? yield* git.mainBranch(folder) : undefined);
    // Save the id first. Without its link the task still works, but a lost id would lose the thread.
    yield* update(taskId, { status: "started", threadId, problem: null });
    const thread = (yield* Effect.orElseSucceed(t3.threads(folder), () => [])).find((item) => item.threadId === threadId);
    if (thread?.url != null) yield* update(taskId, { threadUrl: thread.url });
  });

  const startQueued = Effect.gen(function* () {
    for (const task of mine(yield* records.load(["task"]), "queued")) {
      if (!(yield* mayStart(task)) || !(yield* take(task))) continue;
      yield* start(task.id).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Couldn't hand a task to T3 Code", error).pipe(
            Effect.andThen(
              update(task.id, {
                status: "failed",
                problem: error instanceof DeviceProblem ? error.message : "The hub couldn't prepare this task.",
              }),
            ),
          ),
        ),
      );
    }
  }).pipe(Effect.catch((error) => Effect.logError("Reading the queue for T3 Code failed", error)), (queue) => starting.withPermit(queue), Effect.withSpan("HandoffWorker.startQueued"));

  const recover = Effect.gen(function* () {
    for (const task of mine(yield* records.load(["task"]), "starting")) {
      yield* update(task.id, {
        status: "failed",
        problem: "The hub closed while it was starting this. Look in T3 Code before you try again.",
      });
    }
  }).pipe(Effect.catch((error) => Effect.logError("Recovering hand-overs failed", error)));

  const checkPullRequests = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const state = yield* records.load(["task", "checkout"]);
    const waiting = mine(state, "started").filter(
      (task) => (task.handoff?.requestedAt ?? 0) > now - WATCHED_DAYS * DAY_MS,
    );
    const folders = Map.groupBy(waiting, (task) => folderOf(state, task.projectId));
    for (const [folder, tasks] of folders) {
      if (folder === "") continue;
      const threads: ReadonlyArray<Thread> = yield* t3.threads(folder).pipe(
        Effect.catch((error) => Effect.as(Effect.logDebug("T3 Code can't list threads now", error), [])),
      );
      for (const { id, handoff } of tasks) {
        const thread = threads.find((item) => item.threadId === handoff?.threadId);
        if (thread === undefined) continue;
        yield* records.act(["task", "settings"], (current, at) => {
          const task = current.task.get(id);
          if (task === undefined || task.handoff?.threadId !== thread.threadId) return [];
          return [
            ...(task.handoff.threadUrl === thread.url || thread.url === null
              ? []
              : updateHandoff(task, { threadUrl: thread.url })),
            ...(thread.pullRequest === null ? [] : pullRequestSeen(current, task, thread.pullRequest, at)),
          ];
        });
      }
    }
  }).pipe(
    Effect.catch((error) => Effect.logError("Checking pull requests failed", error)),
    Effect.withSpan("HandoffWorker.checkPullRequests"),
  );

  return HandoffWorker.of({ recover, startQueued, checkPullRequests, savePictures, whileIdle: starting.withPermits(STARTERS) });
});

export const layer = Layer.effect(HandoffWorker, make);

export const layerBackground = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* HandoffWorker;
    const live = yield* Live;
    yield* worker.recover;
    yield* live.heads.pipe(Stream.debounce("50 millis"), Stream.runForEach(() => worker.startQueued), Effect.forkScoped);
    // The home hub may have been out of reach when a task came in.
    yield* worker.startQueued.pipe(Effect.repeat(Schedule.spaced("20 seconds")), Effect.forkScoped);
    yield* worker.checkPullRequests.pipe(Effect.repeat(Schedule.spaced("30 seconds")), Effect.forkScoped);
  }),
);
