import { DeviceProblem } from "@hub/contracts/rpc";
import { isOlder, VERSION } from "@hub/server-core/Version";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as NodeChildProcess from "node:child_process";
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { promisify } from "node:util";

import { DeviceConfig } from "./DeviceConfig.ts";
import { HandoffWorker } from "./HandoffWorker.ts";
import * as Program from "./Program.ts";
import * as Service from "./Service.ts";
import { Sync } from "./Sync.ts";

/**
 * Updates a hub that `install.sh` put here. Each version has its own folder, and `current` is the one
 * that's used. The desktop app has its own updates, and a checkout has none.
 */
const RELEASES = process.env["HUB_RELEASES"] ?? "https://github.com/Ponesicek/hub/releases";
const FILE = "hub-server.tar.gz";
const execFile = promisify(NodeChildProcess.execFile);

/** The home hub says which version it has, and that becomes an address and the name of a folder. */
const isVersion = (text: string): boolean => /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(text);

const problem = (message: string) => new DeviceProblem({ reason: "command-failed", message });
const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => problem(error instanceof Error ? error.message : String(error)) });

const newest = attempt(async () => {
  // GitHub answers with the address of the newest release, which ends in its tag.
  const response = await fetch(`${RELEASES}/latest`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
  const version = /\/v([^/]+)$/.exec(response.headers.get("location") ?? "")?.[1] ?? "";
  if (!isVersion(version)) throw new Error("Couldn't find out which version is the newest.");
  return version;
});

const folderOf = (root: string, version: string) => NodePath.join(root, "versions", version);

/** Puts a version beside the others. Nothing uses it yet. */
const download = (root: string, version: string) =>
  attempt(async () => {
    const folder = folderOf(root, version);
    if (NodeFS.existsSync(folder)) return;
    const get = async (name: string) => {
      const response = await fetch(`${RELEASES}/download/v${version}/${name}`, { signal: AbortSignal.timeout(5 * 60_000) });
      if (!response.ok) throw new Error(`Couldn't download version ${version} (${response.status}).`);
      return Buffer.from(await response.arrayBuffer());
    };
    const [file, hash] = await Promise.all([get(FILE), get(`${FILE}.sha256`)]);
    if (createHash("sha256").update(file).digest("hex") !== hash.toString("utf8").split(/\s/)[0]) {
      throw new Error(`The download of version ${version} is damaged.`);
    }
    const made = NodeFS.mkdtempSync(NodePath.join(root, ".new-"));
    try {
      const unpacked = NodePath.join(made, "hub");
      NodeFS.mkdirSync(unpacked);
      NodeFS.writeFileSync(NodePath.join(made, FILE), file);
      await execFile("tar", ["-xzf", NodePath.join(made, FILE), "-C", unpacked]);
      // It may need a newer Node than there is here, and then the one that runs has to stay.
      const { stdout } = await execFile(NodePath.join(unpacked, "hub"), ["--version"], { timeout: 30_000 });
      if (!stdout.trim().endsWith(`v${version}`)) throw new Error(`The download isn't version ${version}.`);
      // Someone else may have been faster.
      if (!NodeFS.existsSync(folder)) NodeFS.renameSync(unpacked, folder);
    } finally {
      NodeFS.rmSync(made, { recursive: true, force: true });
    }
  });

const inUse = (root: string): string => NodePath.basename(NodeFS.readlinkSync(NodePath.join(root, "current")));

/** In one step, so that `current` always leads somewhere. */
const use = (root: string, version: string): void => {
  const link = NodePath.join(root, `.current-${process.pid}`);
  NodeFS.rmSync(link, { force: true });
  NodeFS.symlinkSync(NodePath.join("versions", version), link);
  NodeFS.renameSync(link, NodePath.join(root, "current"));
};

/** Keeps the one before as well, to go back to. */
const removeOthers = (root: string, keep: ReadonlyArray<string>): void => {
  for (const version of NodeFS.readdirSync(NodePath.join(root, "versions"))) {
    if (!keep.includes(version)) NodeFS.rmSync(folderOf(root, version), { recursive: true, force: true });
  }
};

/** A version that didn't start, or that you went back from. The service doesn't install that one by itself. */
const skippedFile = (root: string) => NodePath.join(root, "skipped");
const isSkipped = (root: string, version: string): boolean => {
  try {
    return NodeFS.readFileSync(skippedFile(root), "utf8") === version;
  } catch {
    return false;
  }
};

interface Options {
  readonly version: string | undefined;
  readonly directory: string;
  readonly usualPort: number;
}

/** What `hub update` does. The service runs the same, as a program of its own, because this ends the service. */
export const update = Effect.fn("SelfUpdate.update")(function* ({ version, directory, usualPort }: Options) {
  const here = Program.installation();
  if (here === undefined) return yield* problem("Only a hub from install.sh can do this. The desktop app updates itself, in Settings.");
  const { root } = here;
  const wanted = version?.replace(/^v/, "") ?? (yield* newest);
  if (!isVersion(wanted)) return yield* problem(`"${wanted}" isn't a version. It looks like 0.5.0.`);
  const before = inUse(root);
  const start = attempt(() =>
    execFile(NodePath.join(root, "current/hub"), ["start", "--data", directory, "--usual-port", String(usualPort)], { timeout: 120_000 }),
  );
  const isRunning = (yield* Service.find(directory))?.running.background === true;
  if (wanted === before) {
    // The service may still be an older one. This leaves it alone if it isn't.
    if (isRunning) yield* start;
    return yield* Console.log(`This is version ${wanted} already.`);
  }
  yield* download(root, wanted);
  // Before it starts, because it then follows its home hub at once.
  const goesBack = isOlder(wanted, before);
  if (goesBack) NodeFS.writeFileSync(skippedFile(root), before);
  use(root, wanted);
  if (isRunning) {
    yield* start.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          NodeFS.writeFileSync(skippedFile(root), wanted);
          use(root, before);
          yield* start;
          return yield* problem(`Version ${wanted} didn't start, so ${before} runs again. ${error.message}`);
        }),
      ),
    );
  }
  if (!goesBack) NodeFS.rmSync(skippedFile(root), { force: true });
  removeOthers(root, [wanted, before]);
  return yield* Console.log(`Updated from ${before} to ${wanted}.`);
});

/** After a failure, for example without internet. */
const TRY_AGAIN = "30 minutes";

/**
 * Keeps the service at the home hub's version. An older one would drop what it doesn't know, and a
 * newer one couldn't sync. A hub that isn't connected to another one waits for `hub update`.
 */
export const layerBackground = (usualPort: number) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const here = Program.installation();
      if (here === undefined) return;
      const { root } = here;
      const { directory } = yield* DeviceConfig;
      const sync = yield* Sync;
      const handoffs = yield* HandoffWorker;

      const replace = (version: string) =>
        Effect.gen(function* () {
          yield* Effect.logInfo(`Updating from ${VERSION} to ${version}, which the home hub has`);
          const args = ["update", version, "--data", directory, "--usual-port", String(usualPort)];
          // It ends this process. So if it ends first, something went wrong.
          yield* Effect.callback<void>((resume) => {
            const log = NodeFS.openSync(NodePath.join(directory, "update.log"), "w", 0o600);
            const child = NodeChildProcess.spawn(NodePath.join(root, "current/hub"), args, { detached: true, stdio: ["ignore", log, log] });
            NodeFS.closeSync(log);
            child.once("error", () => resume(Effect.void));
            child.once("exit", () => resume(Effect.void));
            // It waits until this process is gone, so this process can't wait for it.
            child.unref();
          });
          return yield* problem(`The update to ${version} didn't happen. See update.log in ${directory}.`);
        });
      const follow = Effect.fnUntraced(function* (version: string) {
        if (!isVersion(version) || !isOlder(VERSION, version) || isSkipped(root, version)) return;
        yield* download(root, version);
        yield* handoffs.whileIdle(replace(version));
      });
      yield* sync.homeVersions.pipe(
        Stream.switchMap((version) =>
          Stream.fromEffect(
            follow(version).pipe(
              Effect.tapError((error) => Effect.logWarning(`Couldn't update to ${version}`, error)),
              Effect.retry(Schedule.spaced(TRY_AGAIN)),
              Effect.ignore,
            ),
          ),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
    }),
  );
