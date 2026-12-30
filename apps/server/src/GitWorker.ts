import type { Change } from "@hub/contracts/model";
import { WEEKS_SHOWN } from "@hub/domain/views";
import { Records } from "@hub/server-core/Records";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import { DeviceConfig } from "./DeviceConfig.ts";
import { Git } from "./Git.ts";

const MAX_COMMITS = 500;

/** Copies your recent commits into the hub, so a project's history shows on every device. */
export class GitWorker extends Context.Service<GitWorker, { readonly scan: Effect.Effect<void> }>()(
  "@hub/server/GitWorker",
) {}

const make = Effect.gen(function* () {
  const records = yield* Records;
  const git = yield* Git;
  const config = yield* DeviceConfig;

  const scan = Effect.gen(function* () {
    const { checkout, project } = yield* records.load(["checkout", "project"]);
    for (const { projectId, deviceId, path } of checkout.values()) {
      const owner = project.get(projectId);
      if (deviceId !== config.deviceId || path === "" || owner === undefined || owner.deletedAt !== null) continue;
      const commits = yield* Effect.orElseSucceed(git.commits(path, WEEKS_SHOWN * 7, MAX_COMMITS), () => []);
      if (commits.length === 0) continue;
      // The id comes from the commit itself, so two computers with the same repository add it once.
      yield* records.act(["commit"], (state): ReadonlyArray<Change> =>
        commits
          .filter(({ sha }) => !state.commit.has(`${projectId}:${sha}`))
          .map(({ sha, at, subject }) => ({
            kind: "commit",
            id: `${projectId}:${sha}`,
            fields: { projectId, sha, subject, at },
          })),
      );
    }
  }).pipe(
    Effect.catch((error) => Effect.logError("Reading commits failed", error)),
    Effect.withSpan("GitWorker.scan"),
  );
  return GitWorker.of({ scan });
});

export const layer = Layer.effect(GitWorker, make);

export const layerBackground = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* GitWorker;
    yield* worker.scan.pipe(Effect.repeat(Schedule.spaced("5 minutes")), Effect.forkScoped);
  }),
);
