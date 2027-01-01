import { DAY_MS } from "@hub/domain/days";
import { readPullRequest } from "@hub/domain/pull-requests";
import { liveTasks, pullRequestSeen } from "@hub/domain/rules";
import type { Rec } from "@hub/domain/state";
import { Records } from "@hub/server-core/Records";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { GitHub } from "./GitHub.ts";
import { Live } from "./Live.ts";

/** After this long a finished task's pull request is no longer interesting. */
const WATCHED_DAYS = 30;

/**
 * Follows the pull requests that are linked to tasks. Every computer with `gh` may do this at the
 * same time: they all see the same, and the second one has nothing left to change.
 */
export class PullRequestWorker extends Context.Service<
  PullRequestWorker,
  {
    readonly checkAll: Effect.Effect<void>;
    /** Only those it hasn't looked at yet, so one that you just linked soon shows its real state. */
    readonly checkNew: Effect.Effect<void>;
  }
>()("@hub/server/PullRequestWorker") {}

const make = Effect.gen(function* () {
  const records = yield* Records;
  const github = yield* GitHub;
  const oneAtATime = yield* Semaphore.make(1);
  const looked = new Set<string>();

  const open = (tasks: ReadonlyArray<Rec<"task">>, now: number): ReadonlyArray<string> => [
    ...new Set(
      tasks.flatMap(({ pullRequest, place, doneAt }) =>
        pullRequest?.state !== "open" || (place === "done" && (doneAt ?? 0) < now - WATCHED_DAYS * DAY_MS) || readPullRequest(pullRequest.url) === undefined
          ? []
          : [pullRequest.url],
      ),
    ),
  ];

  const check = (isWanted: (url: string) => boolean) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const urls = open(liveTasks(yield* records.load(["task"])), now).filter(isWanted);
      const states = yield* Effect.forEach(
        urls,
        (url) => {
          looked.add(url);
          // It may be offline, signed out or not allowed to see this one. The next round tries again.
          return github.stateOf(url).pipe(Effect.catch((error) => Effect.as(Effect.logDebug(`Couldn't look at ${url}`, error), "open" as const)));
        },
        { concurrency: 4 },
      );
      for (const [index, url] of urls.entries()) {
        const state = states[index];
        if (state === undefined || state === "open") continue;
        yield* records.act(["task"], (current, at) =>
          liveTasks(current).flatMap((task) => (task.pullRequest?.url === url ? pullRequestSeen(current, task, { ...task.pullRequest, state }, at) : [])),
        );
      }
    }).pipe(
      (looking) => oneAtATime.withPermit(looking),
      Effect.catch((error) => Effect.logError("Following pull requests failed", error)),
      Effect.withSpan("PullRequestWorker.check"),
    );

  return PullRequestWorker.of({ checkAll: check(() => true), checkNew: check((url) => !looked.has(url)) });
});

export const layer = Layer.effect(PullRequestWorker, make);

export const layerBackground = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* PullRequestWorker;
    const live = yield* Live;
    yield* worker.checkAll.pipe(Effect.repeat(Schedule.spaced("2 minutes")), Effect.forkScoped);
    yield* live.heads.pipe(Stream.debounce("500 millis"), Stream.runForEach(() => worker.checkNew), Effect.forkScoped);
  }),
);
