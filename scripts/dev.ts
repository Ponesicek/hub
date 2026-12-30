/**
 * Runs the server and the web client together, reloading on changes. Each checkout has its own
 * ports (`dev-ports.ts`) and its own data, in `.data`.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { createServer } from "vite-plus";

import { checkout, devPorts, isFree } from "./dev-ports.ts";

const data = join(checkout, ".data");

const answers = (port: number): Promise<boolean> =>
  fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }).then(
    (response) => response.ok,
    () => false,
  );
const read = <A>(name: string): A | undefined => {
  try {
    return JSON.parse(readFileSync(join(data, name), "utf8")) as A;
  } catch {
    return undefined;
  }
};
const link = (port: number) => `http://localhost:${port}/#key=${read<{ accessKey: string }>("identity.json")?.accessKey ?? ""}`;

const run = async () => {
  const ports = devPorts();
  const taken = [];
  for (const port of [ports.server, ports.web]) if (!(await isFree(port))) taken.push(port);
  if (taken.length === 2 && read<{ port: number }>("running.json")?.port === ports.server && (await answers(ports.server))) {
    console.log(`\n  Already running from this checkout. Open ${link(ports.web)}\n`);
    return;
  }
  if (taken.length > 0) {
    throw new Error(`Port ${taken.join(" and ")} is in use. Stop what uses it, or set HUB_DEV_PORT and HUB_DEV_WEB_PORT to other ports.`);
  }

  // Vite runs in this process, so it can't outlive it.
  const web = await createServer({ root: join(checkout, "apps/web") });
  const server = spawn(process.execPath, ["--watch", "apps/server/src/bin.ts", "--data", data, "--port", String(ports.server)], {
    cwd: checkout,
    stdio: "inherit",
  });
  const stopping = new AbortController();
  const stop = () => {
    if (stopping.signal.aborted) return;
    stopping.abort();
    server.kill();
    void web.close();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
  server.on("exit", stop);

  try {
    await web.listen();
  } catch (error) {
    stop();
    throw error;
  }
  while (!stopping.signal.aborted && !(await answers(ports.server))) await sleep(100);
  if (!stopping.signal.aborted) console.log(`\n  Open ${link(ports.web)}\n`);
};

await run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
