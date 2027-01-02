/** The built service, as the desktop app starts it. Needs no browser, so it also runs on Windows. */
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterAll, describe, expect, it } from "vite-plus/test";

import * as Endpoint from "../apps/server/src/Endpoint.ts";

const root = mkdtempSync(join(tmpdir(), "hub-service-"));
const data = join(root, "data");
const PORT = 28_600 + (process.pid % 300);

/** Runs a command of the hub, and waits for it. What it starts stays. */
const hub = (...args: ReadonlyArray<string>) =>
  new Promise<{ code: number; text: string }>((resolve) => {
    execFile(process.execPath, ["apps/server/dist/bin.mjs", ...args, "--data", data], (error, stdout, stderr) =>
      resolve({ code: error === null ? 0 : 1, text: stdout + stderr }),
    );
  });
const read = <A>(file: string, folder = data) => JSON.parse(readFileSync(join(folder, file), "utf8")) as A;
const running = () => read<Endpoint.Running>("running.json");
const key = () => read<{ accessKey: string }>("identity.json").accessKey;
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const call = <A>(tag: string, payload: unknown = null) => Endpoint.call<A>(Endpoint.endpointOf(running())!, key(), tag, payload);
const isOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
const start = () => hub("start", "--usual-port", String(PORT));

afterAll(async () => {
  await hub("stop");
  await sleep(200);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, 40_000);

// Each step continues where the one before it stopped.
describe("the service", { timeout: 60_000 }, () => {
  it("starts without a port, and only once", async () => {
    const results = await Promise.all([start(), start()]);
    expect(results).toEqual([{ code: 0, text: "" }, { code: 0, text: "" }]);
    const { pid, port, socket, background } = running();
    expect({ port, background }).toEqual({ port: undefined, background: true });
    expect(await isOpen(PORT)).toBe(false);
    if (process.platform === "win32") expect(socket).toMatch(/^\\\\\.\\pipe\\hub-[\w-]{40,}$/);
    else expect([statSync(socket ?? "").mode & 0o777, statSync(data).mode & 0o777]).toEqual([0o600, 0o700]);
    expect((await start()).code).toBe(0);
    expect(running().pid).toBe(pid);
    expect((await hub("status")).text).toContain(`process ${pid}, as the service`);
  });

  it("shows that it has the key, for the name it was asked under", async () => {
    const endpoint = Endpoint.endpointOf(running())!;
    expect(await Endpoint.hasKey(endpoint, key())).toBe(true);
    expect(await Endpoint.hasKey(endpoint, "another key")).toBe(false);
    const nonce = "n".repeat(32);
    const proof = async (host: string) => (await Endpoint.ask(endpoint, { path: `/api/prove?nonce=${nonce}`, headers: { host } })).text;
    expect(await proof("hub.test")).not.toBe(await proof("other.test"));
    expect((await Endpoint.ask(endpoint, { path: "/api/prove?nonce=short" })).status).toBe(400);
    expect((await Endpoint.ask(endpoint, { path: "/api/export" })).status).toBe(401);
  });

  it("opens the port only while that is on", async () => {
    const on = await call<{ local: { on: boolean; port: number } }>("SetLocalPort", { on: true });
    expect(on.local).toEqual({ on: true, port: PORT });
    expect((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok).toBe(true);
    await call("SetLocalPort", { on: false });
    expect(await isOpen(PORT)).toBe(false);
  });

  it("starts again after it was killed, and keeps the data", async () => {
    await call("FinishSetup");
    const { pid } = running();
    process.kill(pid, "SIGKILL");
    while (isAlive(pid)) await sleep(20);
    expect((await start()).code).toBe(0);
    expect(running().pid).not.toBe(pid);
    expect((await call<{ done: boolean }>("GetSetup")).done).toBe(true);
  });

  it("holds the lock of 0.3.4 as well, which that takes once the file is old", async () => {
    const lock = join(data, "server.lock");
    expect(readFileSync(lock, "utf8")).toBe(String(running().pid));
    const longAgo = new Date(Date.now() - 120_000);
    utimesSync(lock, longAgo, longAgo);
    await expect.poll(() => Date.now() - statSync(lock).mtimeMs, { timeout: 15_000 }).toBeLessThan(5_000);
  });

  it("adds a project from a terminal", async () => {
    const folder = join(root, "cave-game");
    mkdirSync(folder);
    expect(await hub("project", "add", folder)).toEqual({ code: 0, text: `Added the project "cave-game", with the folder ${folder}.\n` });
    expect((await hub("project", "add", folder)).text).toContain(`"cave-game" already has the folder`);
    expect(await hub("project", "add", join(root, "nothing"))).toEqual({ code: 1, text: `There's no folder at ${join(root, "nothing")}.\n` });
  });

  it("closes by itself when asked, without leaving anything behind", async () => {
    const { pid } = running();
    expect((await hub("stop")).text).toContain("has stopped");
    expect(isAlive(pid)).toBe(false);
    for (const file of ["running.json", "server.lock", "hub.sock", "hub.sqlite-wal"]) expect(existsSync(join(data, file)), file).toBe(false);
    expect((await hub("status")).text).toContain("isn't running");
    expect(await hub("project", "add", root)).toMatchObject({ code: 1, text: expect.stringContaining("isn't running") });
  });

  it("opens the port for a launcher of 0.3.4, until you turn it off", async () => {
    spawn(process.execPath, ["apps/server/dist/bin.mjs", "--data", data, "--port", String(PORT), "--background"], { detached: true, stdio: "ignore" }).unref();
    // This data was there already, and you turned the port off before.
    await expect.poll(() => existsSync(join(data, "running.json")), { timeout: 15_000 }).toBe(true);
    expect((await call<{ local: { on: boolean } }>("GetSetup")).local.on).toBe(false);
    await hub("stop");
    const old = join(root, "old");
    const service = spawn(process.execPath, ["apps/server/dist/bin.mjs", "--data", old, "--port", String(PORT), "--background"], { stdio: "ignore" });
    await expect.poll(() => isOpen(PORT), { timeout: 15_000 }).toBe(true);
    const closed = await Endpoint.call<{ local: { on: boolean } }>(
      Endpoint.endpointOf(read<Endpoint.Running>("running.json", old))!,
      read<{ accessKey: string }>("identity.json", old).accessKey,
      "SetLocalPort",
      { on: false },
    );
    expect(closed.local.on).toBe(false);
    expect(await isOpen(PORT)).toBe(false);

    // An older hub took the lock while the computer slept. Two must not work on one database.
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    writeFileSync(join(old, "server.lock"), String(other.pid));
    await expect.poll(() => service.exitCode !== null || service.signalCode !== null, { timeout: 15_000 }).toBe(true);
    expect(readFileSync(join(old, "server.lock"), "utf8")).toBe(String(other.pid));
    other.kill();
  });
});
