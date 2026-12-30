/**
 * Starts the built desktop app. In a git worktree it gets its own data, profile and port, so that
 * trying out a change never opens your real hub.
 */
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

import { checkout, desktopPort } from "./dev-ports.ts";

const port = desktopPort();
const data = join(checkout, ".data/desktop");
const own = port === undefined ? [] : [`--user-data-dir=${join(data, "profile")}`];

const desktop = join(checkout, "apps/desktop");
const require = createRequire(join(desktop, "package.json"));
execFileSync(process.execPath, [require.resolve("electron/install.js")], { stdio: "inherit" });

// Started directly, because pnpm doesn't pass on the signal to stop.
const app = spawn(require("electron") as string, [desktop, ...own, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: port === undefined ? process.env : { ...process.env, HUB_HOME: data, HUB_PORT: String(port) },
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => app.kill(signal));
app.on("exit", (code) => process.exit(code ?? 1));
