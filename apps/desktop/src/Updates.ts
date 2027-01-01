import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { accessSync, constants } from "node:fs";
import { dirname } from "node:path";

import { ownAppImage } from "./appImage.ts";

/** `apps/web/src/desktop.ts` has the same type for the page. */
export interface Update {
  /** The version that runs now. */
  readonly version: string;
  /** "off" is a copy that can't replace itself, such as one from a checkout. */
  readonly state: "off" | "checking" | "current" | "downloading" | "ready" | "failed";
  /** The version that is being downloaded or is ready. */
  readonly next: string | null;
  readonly problem: string | null;
}

/** Finds and downloads new versions from GitHub's releases. They're installed only when you ask. */
export class Updates extends Context.Service<
  Updates,
  {
    readonly get: Effect.Effect<Update>;
    readonly changes: Stream.Stream<Update>;
    readonly check: Effect.Effect<void>;
    /** Quits, and starts again as the new version. */
    readonly install: Effect.Effect<void>;
  }
>()("@hub/desktop/Updates") {}

let installsOnQuit = false;
export const isInstalling = (): boolean => installsOnQuit;

/**
 * Ends the app, as the new version if you asked for that. The hub has to be closed by now: the
 * updater starts the new version at once, and that one needs the data and the profile.
 */
export const quit = (): void => {
  if (!installsOnQuit) return app.quit();
  installsOnQuit = false;
  // If it can't install, there's nothing left to do but close. The download stays for the next start.
  autoUpdater.once("error", () => app.quit());
  // Otherwise the new version finds this one still open and closes again.
  app.releaseSingleInstanceLock();
  autoUpdater.quitAndInstall(true, true);
};

const make = Effect.gen(function* () {
  const image = ownAppImage();
  const isSupported = app.isPackaged && (process.platform === "win32" || image !== undefined);
  const ref = yield* SubscriptionRef.make<Update>({
    version: app.getVersion(),
    state: isSupported ? "current" : "off",
    next: null,
    problem: null,
  });
  const service = { get: SubscriptionRef.get(ref), changes: SubscriptionRef.changes(ref) };
  if (!isSupported) return Updates.of({ ...service, check: Effect.void, install: Effect.void });

  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const change = (to: (now: Update) => Partial<Update>) =>
    void runFork(SubscriptionRef.update(ref, (now) => ({ ...now, ...to(now) })));

  // Installing on every quit would stop the background hub on Windows until the next login.
  autoUpdater.autoInstallOnAppQuit = false;
  // What is ready stays ready while it looks for something newer.
  autoUpdater.on("checking-for-update", () => change((now) => (now.state === "ready" ? {} : { state: "checking", problem: null })));
  autoUpdater.on("update-not-available", () => change(() => ({ state: "current", next: null, problem: null })));
  autoUpdater.on("update-available", ({ version }) =>
    change((now) => (now.state === "ready" && now.next === version ? {} : { state: "downloading", next: version, problem: null })),
  );
  autoUpdater.on("update-downloaded", ({ version }) => change(() => ({ state: "ready", next: version, problem: null })));
  autoUpdater.on("error", () =>
    change((now) =>
      now.state === "ready"
        ? {}
        : {
            state: "failed",
            problem: now.state === "downloading" ? `Couldn't download version ${now.next}.` : "Couldn't look for a new version.",
          },
    ),
  );

  // The events above say how it went, so the results aren't needed.
  const check = Effect.tryPromise(async () => {
    const result = await autoUpdater.checkForUpdates();
    await result?.downloadPromise;
  }).pipe(Effect.ignore);
  yield* check.pipe(Effect.repeat(Schedule.spaced("6 hours")), Effect.forkScoped);

  const install = Effect.gen(function* () {
    if ((yield* SubscriptionRef.get(ref)).state !== "ready") return;
    try {
      // The updater deletes the old file before it knows whether it can write the new one.
      if (image !== undefined) accessSync(dirname(image), constants.W_OK);
    } catch {
      return change(() => ({ problem: `The hub may not change files in ${dirname(image ?? "")}. Move the AppImage to a folder of yours.` }));
    }
    installsOnQuit = true;
    app.quit();
  });
  return Updates.of({ ...service, check, install });
});

export const layer = Layer.effect(Updates, make);
