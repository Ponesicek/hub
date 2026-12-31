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

/** Answers the questions of the first start, for tests that are about something else. */
const finishSetup = async (base: string, key: string) => {
  const response = await fetch(`${base}/api/rpc`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify([{ _tag: "Request", id: "1", tag: "FinishSetup", payload: null, headers: [] }]),
  });
  const answer = await response.text();
  if (!answer.includes('"Success"')) throw new Error(`Couldn't finish the first start: ${answer}`);
};

export const serveHub = async (data: string, port = 0, { isNew = false, env = {} as Record<string, string> } = {}): Promise<RunningHub> => {
  const args = ["apps/server/dist/bin.mjs", "--data", data, "--port", String(port), "--web", "apps/web/dist"];
  const server = spawn(process.execPath, args, { stdio: "ignore", env: { ...process.env, ...env } });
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
      const key = read<{ accessKey: string }>("identity.json").accessKey;
      if (!isNew) await finishSetup(base, key);
      return { base, key, port: running.port, stop };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Couldn't finish")) throw error;
      // It is still starting.
    }
  }
  server.kill();
  throw new Error("The built server didn't start. Run `pnpm build` first.");
};
