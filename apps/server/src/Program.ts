import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** The built program. Undefined when it runs from its source, as `pnpm dev` does. */
export const script = (): string | undefined => {
  const file = process.argv[1] ?? "";
  return file.endsWith(".mjs") ? NodePath.resolve(file) : undefined;
};

export interface Installation {
  /** Has every version in `versions`, and the one that's used as `current`. */
  readonly root: string;
  readonly version: string;
}

/** Where `install.sh` put this program. Undefined for a checkout and for the desktop app's. */
export const installation = (file = script()): Installation | undefined => {
  if (file === undefined) return undefined;
  const folder = NodePath.resolve(NodePath.dirname(file), "..");
  const versions = NodePath.dirname(folder);
  const root = NodePath.dirname(versions);
  const isOurs = NodePath.basename(versions) === "versions" && NodeFS.existsSync(NodePath.join(root, "current/hub"));
  return isOurs ? { root, version: NodePath.basename(folder) } : undefined;
};

const builtWith = (app: string, file: string): string | null => {
  const program = script();
  if (program === undefined) return null;
  const folders = [`../${app}`, `../../${app}/dist`].map((folder) => NodePath.resolve(NodePath.dirname(program), folder));
  return folders.find((folder) => NodeFS.existsSync(NodePath.join(folder, file))) ?? null;
};

/** The web client that was built with this program: beside it in the desktop app, or in the checkout. */
export const builtWebRoot = (): string | null => builtWith("web", "index.html");

/** The worker for Cloudflare that was built with this program. */
export const builtWorkerRoot = (): string | null => builtWith("worker", "upload.json");

/** Changes with the server and the web client. `apps/desktop/src/Backend.ts` calculates the same. */
export const build = (): string => {
  const hash = createHash("sha256");
  const root = builtWebRoot();
  for (const file of [script(), root === null ? undefined : NodePath.join(root, "index.html")]) {
    if (file !== undefined) hash.update(NodeFS.readFileSync(file));
  }
  return hash.digest("hex");
};

export interface Launch {
  readonly command: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * An AppImage's files are only there while it runs, so nothing outside can name the script in it.
 * This finds it from inside. `--no-sandbox` is for the AppImage's own start script, which would
 * otherwise put it first on some systems, where Node refuses it; here it only holds the script's place.
 */
const FROM_APP_IMAGE = [
  "-e",
  // With `-e` Node names the script "[eval]", and a library in the server looks for its real place.
  `globalThis.__filename = process.argv[1] = process.resourcesPath + "/server/bin.mjs"; import(require("node:url").pathToFileURL(process.argv[1]))`,
  "--",
  "--no-sandbox",
];

/** How to start this same program again without the app or the terminal it's in now. */
export const launch = (): Launch | undefined => {
  const file = script();
  if (file === undefined) return undefined;
  const installed = installation(file);
  // Not this version's own folder, which a later update removes.
  if (installed !== undefined) return { command: [NodePath.join(installed.root, "current/hub")], env: {} };
  if (process.versions["electron"] === undefined) return { command: [process.execPath, file], env: {} };
  const env = { ELECTRON_RUN_AS_NODE: "1" };
  const { APPIMAGE: image, APPDIR: mounted } = process.env;
  // Something else's AppImage may have started us, for example a terminal in it.
  const isOurs = image !== undefined && mounted !== undefined && process.execPath.startsWith(mounted + NodePath.sep);
  return isOurs ? { command: [image, ...FROM_APP_IMAGE], env } : { command: [process.execPath, file], env };
};
