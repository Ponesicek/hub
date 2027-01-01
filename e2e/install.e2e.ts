/** `install.sh` and the updates of what it installs, with releases from a server of our own. Run `pnpm dist:service` first. */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import * as Endpoint from "../apps/server/src/Endpoint.ts";
import { VERSION } from "../packages/server-core/src/Version.ts";

const NEXT = "99.0.0";
const BROKEN = "99.0.1";
const DAMAGED = "99.0.2";

const root = mkdtempSync(join(tmpdir(), "hub-install-"));
const home = join(root, "home");
const data = join(home, ".hub");
const installed = join(home, ".local/share/hub");
const PORT = 28_900 + (process.pid % 90);

/** What each version's release has. */
const files = new Map<string, Buffer>();
let latest = VERSION;
const releases = createServer((request, response) => {
  const path = (request.url ?? "").replace("/latest/download/", `/download/v${latest}/`);
  const file = files.get(path);
  if (path === "/latest") response.writeHead(302, { location: `/tag/v${latest}` }).end();
  else if (file === undefined) response.writeHead(404).end();
  else response.end(file);
});
const release = (version: string, change: (bundle: string) => string, hash?: string) => {
  const folder = join(root, "made", version);
  cpSync("apps/server/release/hub-server", folder, { recursive: true });
  const bundle = join(folder, "server/bin.mjs");
  writeFileSync(bundle, change(readFileSync(bundle, "utf8").replace(`version: "${VERSION}"`, `version: "${version}"`)));
  const packed = execFileSync("tar", ["-czf", "-", "-C", folder, "."], { maxBuffer: 64 * 1024 * 1024 });
  files.set(`/download/v${version}/hub-server.tar.gz`, packed);
  const line = `${hash ?? createHash("sha256").update(packed).digest("hex")}  hub-server.tar.gz\n`;
  files.set(`/download/v${version}/hub-server.tar.gz.sha256`, Buffer.from(line));
};

let env: NodeJS.ProcessEnv;
const run = (command: string, ...args: ReadonlyArray<string>) =>
  new Promise<{ code: number; text: string }>((resolve) => {
    execFile(command, args, { env }, (error, stdout, stderr) => resolve({ code: error === null ? 0 : 1, text: stdout + stderr }));
  });
const hub = (...args: ReadonlyArray<string>) => run(join(home, ".local/bin/hub"), ...args);
const read = <A>(file: string, folder = data) => JSON.parse(readFileSync(join(folder, file), "utf8")) as A;
const call = <A>(tag: string, payload: unknown = null) =>
  Endpoint.call<A>(Endpoint.endpointOf(read("running.json"))!, read<{ accessKey: string }>("identity.json").accessKey, tag, payload);
const version = async () => (await call<{ version: string }>("ServerInfo")).version;
const current = () => readlinkSync(join(installed, "current"));

let other: ChildProcess | undefined;

beforeAll(async () => {
  mkdirSync(home);
  await new Promise<void>((resolve) => void releases.listen(0, "127.0.0.1", resolve));
  env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    HUB_RELEASES: `http://127.0.0.1:${(releases.address() as AddressInfo).port}`,
  };
  release(VERSION, (bundle) => bundle);
  release(NEXT, (bundle) => bundle);
  // It knows its version, and can't do anything else.
  release(BROKEN, (bundle) => bundle.replace(/^(#!.*\n)?/, `$1if (!process.argv.includes("--version")) process.exit(1);\n`));
  release(DAMAGED, (bundle) => bundle, "0".repeat(64));
}, 60_000);
afterAll(async () => {
  await hub("stop");
  other?.kill();
  releases.close();
  await sleep(300);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, 40_000);

// Each step continues where the one before it stopped.
describe.skipIf(process.platform !== "linux")("a hub from install.sh", { timeout: 90_000 }, () => {
  it("is installed with one command", async () => {
    const { code, text } = await run("sh", "install.sh");
    expect({ code, text }).toEqual({ code: 0, text: expect.stringContaining(`Hub ${VERSION} is installed`) as string });
    expect((await hub("--version")).text).toContain(`v${VERSION}`);
    expect((await hub("update")).text).toContain(`This is version ${VERSION} already`);
    expect((await hub("start", "--usual-port", String(PORT))).code).toBe(0);
    expect(await version()).toBe(VERSION);
  });

  it("leaves everything as it is when a download is damaged or missing", async () => {
    expect(await hub("update", DAMAGED)).toEqual({ code: 1, text: expect.stringContaining("is damaged") as string });
    expect(await hub("update", "98.0.0")).toEqual({ code: 1, text: expect.stringContaining("(404)") as string });
    expect((await hub("update", "../../x")).code).toBe(1);
    expect(readdirSync(join(installed, "versions"))).toEqual([VERSION]);
    expect(readdirSync(installed).sort()).toEqual(["current", "versions"]);
  });

  it("follows its home hub to a newer version", async () => {
    const folder = join(root, "other");
    other = spawn(process.execPath, [join(root, "made", NEXT, "server/bin.mjs"), "--data", folder, "--port", "0"], { stdio: "ignore" });
    await expect.poll(() => existsSync(join(folder, "running.json")), { timeout: 15_000 }).toBe(true);
    const { pid } = read<Endpoint.Running>("running.json");
    await call("ConnectSync", {
      url: `http://127.0.0.1:${read<Endpoint.Running>("running.json", folder).port}`,
      key: read<{ accessKey: string }>("identity.json", folder).accessKey,
    });
    await expect.poll(() => version().catch(() => ""), { timeout: 40_000 }).toBe(NEXT);
    expect(read<Endpoint.Running>("running.json").pid).not.toBe(pid);
    expect(current()).toBe(`versions/${NEXT}`);
    // The old one closed by itself. Otherwise it's killed after ten seconds.
    await expect.poll(() => readFileSync(join(data, "update.log"), "utf8")).toContain(`Updated from ${VERSION} to ${NEXT}`);
    expect(Date.now() - statSync(join(data, "update.log")).birthtimeMs).toBeLessThan(9000);
    await expect.poll(async () => (await call<{ state: string }>("GetSyncStatus")).state, { timeout: 15_000 }).toBe("synced");
  });

  it("goes back when the new version doesn't start", async () => {
    await expect.poll(() => readdirSync(join(installed, "versions")).sort()).toEqual([VERSION, NEXT]);
    const { code, text } = await hub("update", BROKEN);
    expect({ code, text }).toEqual({ code: 1, text: expect.stringContaining(`${NEXT} runs again`) as string });
    expect(await version()).toBe(NEXT);
    expect(readFileSync(join(installed, "skipped"), "utf8")).toBe(BROKEN);
  });

  it("stays at the version you went back to", async () => {
    expect((await hub("update", VERSION, "--usual-port", String(PORT))).code).toBe(0);
    await expect.poll(async () => (await call<{ state: string }>("GetSyncStatus")).state, { timeout: 15_000 }).toBe("synced");
    await sleep(3000);
    expect(await version()).toBe(VERSION);
  });

  it("is updated by install.sh as well", async () => {
    latest = NEXT;
    expect((await run("sh", "install.sh")).text).toContain("Its service runs in this version");
    expect(await version()).toBe(NEXT);
  });
});
