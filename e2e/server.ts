/** The built server, on a port that was free, so that tests in several checkouts can run at once. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface RunningHub {
  readonly base: string;
  readonly key: string;
  readonly port: number;
  readonly stop: () => Promise<void>;
}

export const serveHub = async (data: string, port = 0): Promise<RunningHub> => {
  const args = ["apps/server/dist/bin.mjs", "--data", data, "--port", String(port), "--web", "apps/web/dist"];
  const server = spawn(process.execPath, args, { stdio: "ignore" });
  const closed = new Promise<void>((resolve) => server.once("exit", () => resolve()));
  const read = <A>(name: string) => JSON.parse(readFileSync(join(data, name), "utf8")) as A;
  for (let tries = 0; tries < 200; tries += 1) {
    await sleep(50);
    try {
      const running = read<{ pid: number; port: number }>("running.json");
      if (running.pid !== server.pid) continue;
      const base = `http://127.0.0.1:${running.port}`;
      if (!(await fetch(`${base}/api/health`)).ok) continue;
      const stop = () => {
        server.kill();
        return closed;
      };
      return { base, key: read<{ accessKey: string }>("identity.json").accessKey, port: running.port, stop };
    } catch {
      // It is still starting.
    }
  }
  server.kill();
  throw new Error("The built server didn't start. Run `pnpm build` first.");
};
