/** Runs the server and the web client together, reloading on changes. Data stays in `.data`. */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const port = 4780;
const children = [
  spawn(process.execPath, ["--watch", "apps/server/src/bin.ts", "--data", ".data", "--port", String(port)], { stdio: "inherit" }),
  spawn("pnpm", ["--filter", "@hub/web", "dev"], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, HUB_SERVER: `http://127.0.0.1:${port}` },
  }),
];
const stop = () => children.forEach((child) => child.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", stop);

while (!existsSync(".data/identity.json")) await sleep(100);
const { accessKey } = JSON.parse(readFileSync(".data/identity.json", "utf8")) as { accessKey: string };
await sleep(1500);
console.log(`\n  Open http://localhost:5190/#key=${accessKey}\n`);
