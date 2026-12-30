import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { desktopPort, devPorts, isFree } from "./dev-ports.ts";

const root = mkdtempSync(join(tmpdir(), "hub-dev-ports-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const checkout = (name: string, gitFile?: string): string => {
  const directory = join(root, name);
  mkdirSync(directory);
  if (gitFile === undefined) mkdirSync(join(directory, ".git"));
  else writeFileSync(join(directory, ".git"), gitFile);
  return directory;
};

describe("development ports", () => {
  const main = checkout("main");
  const submodule = checkout("submodule", "gitdir: ../.git/modules/hub\n");
  const a = checkout("a", "gitdir: /src/hub/.git/worktrees/a\n");
  const b = checkout("b", "gitdir: C:\\src\\hub\\.git\\worktrees\\b\r\n");

  it("are the usual ones outside a worktree", () => {
    for (const directory of [main, submodule, join(root, "missing")]) {
      expect(devPorts(directory, {})).toEqual({ server: 4780, web: 5190 });
      expect(desktopPort(directory)).toBeUndefined();
    }
  });

  it("are a worktree's own, and the same every time", () => {
    const all = [a, b].flatMap((directory) => {
      const { server, web } = devPorts(directory, {});
      expect(devPorts(directory, {})).toEqual({ server, web });
      return [server, web, desktopPort(directory)!];
    });
    expect(new Set(all).size).toBe(6);
    for (const port of all) {
      expect(port).toBeGreaterThanOrEqual(20_000);
      expect(port).toBeLessThan(30_000);
    }
  });

  it("can be chosen, each by itself", () => {
    const own = devPorts(a, {});
    expect(devPorts(a, { HUB_DEV_PORT: "5000" })).toEqual({ server: 5000, web: own.web });
    expect(devPorts(a, { HUB_DEV_PORT: "", HUB_DEV_WEB_PORT: "5001" })).toEqual({ server: own.server, web: 5001 });
    for (const port of ["0", "65536", "abc", "1.5"]) {
      expect(() => devPorts(a, { HUB_DEV_WEB_PORT: port })).toThrow(/HUB_DEV_WEB_PORT must be a port/);
    }
  });

  it("notice when something else listens", async () => {
    const other = createServer();
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    const { port } = other.address() as AddressInfo;
    expect(await isFree(port)).toBe(false);
    await new Promise((done) => other.close(done));
    expect(await isFree(port)).toBe(true);
  });
});
