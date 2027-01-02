/** Starts the real desktop app. Needs a screen: `pnpm e2e:desktop`, or put `xvfb-run` in front of it. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { desktopPort } from "../scripts/dev-ports.ts";
import * as Endpoint from "../apps/server/src/Endpoint.ts";
import { createNote, createProject, createTask } from "../packages/domain/src/rules.ts";
import { makeClock } from "../packages/domain/src/clock.ts";
import { emptyState, stamp } from "../packages/domain/src/state.ts";
import { serveHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-desktop-"));
const electron = createRequire(join(process.cwd(), "apps/desktop/package.json"))("electron") as string;
const args = ["apps/desktop", `--user-data-dir=${join(root, "profile")}`];
const env = { ...process.env, HUB_HOME: join(root, "data"), HUB_PORT: String(desktopPort() ?? 4790) } as Record<string, string>;

let hub: ElectronApplication;
let main: Page;
let capture: Page;

const service = () => JSON.parse(readFileSync(join(root, "data/running.json"), "utf8")) as Endpoint.Running;
const visible = () =>
  hub.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((item) => item.isVisible()).map((item) => item.getTitle()));

const launch = async (isNew = false) => {
  hub = await _electron.launch({ executablePath: process.env["HUB_APP"] ?? electron, args: process.env["HUB_APP"] === undefined ? args : args.slice(1), env });
  const isCapture = (page: Page) => page.url().includes("/capture");
  for (let tries = 0; tries < 200 && !(hub.windows().length === 2 && hub.windows().some(isCapture)); tries += 1) await sleep(50);
  capture = hub.windows().find(isCapture)!;
  main = hub.windows().find((page) => !isCapture(page))!;
  if (isNew) {
    await main.getByRole("button", { name: "Only on this computer" }).click();
    // The test must not make this hub start at login.
    const notNow = main.getByRole("button", { name: "Not now" });
    const start = main.getByRole("button", { name: "Start here" });
    await notNow.or(start).waitFor();
    if (await notNow.isVisible()) await notNow.click();
    await start.click();
  }
  await main.getByRole("heading", { level: 1, name: "Today" }).waitFor({ timeout: 10_000 });
};

beforeAll(() => launch(true), 40_000);
afterAll(async () => {
  await hub?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, 30_000);

describe("the desktop app", { timeout: 30_000 }, () => {
  it("opens signed in, without giving the page the key or Node", async () => {
    expect(await visible()).toHaveLength(1);
    expect(await main.evaluate(() => "require" in window || "process" in window)).toBe(false);
    expect(await main.evaluate(() => document.cookie)).toBe("");
    expect(main.url()).not.toContain("key");
  });

  it("needs no port, and shows at once what changes elsewhere", async () => {
    const running = service();
    expect(running.port).toBeUndefined();
    expect(main.url()).toContain(`http://127.0.0.1:${env["HUB_PORT"]}`);
    expect(await fetch(main.url()).then(() => "open", () => "closed")).toBe("closed");
    const { accessKey } = JSON.parse(readFileSync(join(root, "data/identity.json"), "utf8")) as { accessKey: string };
    await main.getByRole("link", { name: "Inbox" }).first().click();
    const records = stamp(createTask(emptyState, { title: "From another machine" }, Date.now(), "elsewhere"), makeClock("test"), Date.now());
    await Endpoint.call(Endpoint.endpointOf(running)!, accessKey, "Push", { records });
    await main.getByRole("button", { name: "From another machine" }).waitFor({ timeout: 3000 });
  });

  it("doesn't lend its way in to another page", async () => {
    const address = new URL("/api/rpc", main.url()).href;
    const ask = (referrer: string) =>
      hub.evaluate(
        async ({ session }, [url, from]) => (await session.defaultSession.fetch(url ?? "", { method: "POST", body: "[]", headers: { "content-type": "application/json" }, ...(from === "" ? {} : { referrer: from }) })).status,
        [address, referrer],
      );
    expect(await ask("")).toBe(401);
    expect(await ask("https://evil.test/")).toBe(401);
    expect(await main.evaluate(async (url) => (await fetch(url, { method: "POST", body: "[]", headers: { "content-type": "application/json" } })).status, address)).toBe(200);
  });

  it("shows an HTML document, whose scripts run but can't ask the hub for anything", async () => {
    const { accessKey } = JSON.parse(readFileSync(join(root, "data/identity.json"), "utf8")) as { accessKey: string };
    const html = `<p id="found"></p><script>fetch("/api/whoami").then(() => "open", () => "closed").then((api) => (found.textContent = origin + " " + api))</script>`;
    const records = stamp(createNote(null, "Map", html, "test", Date.now(), "map", { format: "html" }), makeClock("test"), Date.now());
    await Endpoint.call(Endpoint.endpointOf(service())!, accessKey, "Push", { records });
    await main.getByRole("link", { name: "Documents" }).first().click();
    await main.locator("main [data-row]").filter({ hasText: "Map" }).click();
    await expect.poll(() => main.frameLocator('iframe[title="Map"]').locator("#found").textContent()).toBe("null closed");
    await main.getByRole("link", { name: "Inbox" }).first().click();
  });

  it("captures from the small window and hides it again", async () => {
    // Hyprland's rule for this window goes by its title.
    expect((await hub.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getTitle()))).sort()).toEqual(["Add to Hub", "Hub"]);
    spawnSync(electron, [...args, "--capture"], { env, timeout: 10_000 });
    await expect.poll(visible).toHaveLength(2);
    await capture.getByLabel("What do you want to remember?").fill("from the capture box");
    await capture.keyboard.press("Enter");
    await expect.poll(visible).toHaveLength(1);
    await main.getByRole("link", { name: "Inbox" }).first().click();
    await main.getByRole("button", { name: "From the capture box" }).waitFor();
  });

  it("fits the capture box around its text, also where windows come back bigger than asked", async () => {
    // As on Hyprland, which counts a margin of 10 pixels around the window. Other desktops, where this test may run, don't.
    const asked = () => hub.evaluate(() => (globalThis as unknown as { asked: Array<{ width: number; height: number }> }).asked);
    await hub.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("/capture"))!;
      const [getBounds, setBounds] = [window.getBounds.bind(window), window.setBounds.bind(window)];
      const sizes: Array<{ width: number; height: number }> = [];
      (globalThis as unknown as { asked: typeof sizes }).asked = sizes;
      window.getBounds = () => { const bounds = getBounds(); return { ...bounds, width: bounds.width + 20, height: bounds.height + 20 }; };
      window.setBounds = (bounds) => { sizes.push({ width: bounds.width!, height: bounds.height! }); setBounds(bounds); };
    });
    const toggle = () => spawnSync(electron, [...args, "--capture"], { env, timeout: 10_000 });
    const box = capture.getByLabel("What do you want to remember?");
    toggle();
    await expect.poll(visible).toHaveLength(2);
    await box.fill("a long line ".repeat(20));
    await expect.poll(async () => (await asked()).at(-1)!.height).toBeGreaterThan(104);
    await box.fill("");
    await expect.poll(async () => (await asked()).at(-1)!.height).toBe(104);
    toggle();
    await expect.poll(visible).toHaveLength(1);
    toggle();
    await expect.poll(visible).toHaveLength(2);
    await sleep(300);
    const sizes = await asked();
    expect(sizes.at(-1)).toEqual({ width: 640, height: 104 });
    expect(new Set(sizes.map(({ width }) => width))).toEqual(new Set([640]));
    expect(sizes.length).toBeLessThan(10);
    toggle();
    await expect.poll(visible).toHaveLength(1);
  });

  it("leaves no empty space in the capture box where windows come out bigger than asked", async () => {
    await hub.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("/capture"))!;
      const setBounds = window.setBounds.bind(window);
      window.setBounds = (bounds) => setBounds({ ...bounds, width: bounds.width! + 20, height: bounds.height! + 20 });
    });
    const toggle = () => spawnSync(electron, [...args, "--capture"], { env, timeout: 10_000 });
    const size = () => capture.evaluate(() => [window.innerWidth, window.innerHeight]);
    const box = capture.getByLabel("What do you want to remember?");
    toggle();
    await expect.poll(size).toEqual([640, 104]);
    await box.fill("a long line ".repeat(20));
    await expect.poll(async () => (await size())[1]).toBeGreaterThan(104);
    await sleep(300);
    expect(await size()).toEqual([640, await capture.evaluate(() => document.querySelector("form")!.offsetHeight + 2)]);
    await box.fill("");
    await expect.poll(size).toEqual([640, 104]);
    toggle();
    await expect.poll(visible).toHaveLength(1);
    toggle();
    await sleep(300);
    expect(await size()).toEqual([640, 104]);
    toggle();
    await expect.poll(visible).toHaveLength(1);
  });

  it("answers its shortcut settings", async () => {
    const shortcut = await main.evaluate(() => (window as unknown as { hubDesktop: { getShortcut: () => Promise<{ shortcut: string }> } }).hubDesktop.getShortcut());
    expect(shortcut.shortcut).toBe("Control+Shift+Space");
    const accepted = await main.evaluate(() => (window as unknown as { hubDesktop: { setShortcut: (value: string) => Promise<boolean> } }).hubDesktop.setShortcut("not a shortcut"));
    expect(accepted).toBe(false);
  });

  it("says in Settings that a checkout doesn't update, and opens your browser", async () => {
    await main.getByRole("link", { name: "Settings" }).click();
    await main.getByText("This copy doesn’t update by itself.").waitFor();
    await hub.evaluate(({ shell }) => {
      shell.openExternal = (url) => { (globalThis as { opened?: string }).opened = url; return Promise.resolve(); };
    });
    await main.getByRole("button", { name: "Open in your browser" }).click();
    await expect.poll(() => hub.evaluate(() => (globalThis as { opened?: string }).opened)).toContain("#key=");
    await main.getByRole("link", { name: "Inbox" }).first().click();
  });

  it("opens the projects with Ctrl and their number", async () => {
    const { accessKey } = JSON.parse(readFileSync(join(root, "data/identity.json"), "utf8")) as { accessKey: string };
    const clock = makeClock("test");
    for (const [name, color] of [["Cave game", "coral"], ["Garden", "mint"]] as const) {
      const records = stamp(createProject(emptyState, { name, color }, Date.now()), clock, Date.now());
      await Endpoint.call(Endpoint.endpointOf(service())!, accessKey, "Push", { records });
    }
    const links = main.getByRole("navigation", { name: "Main" }).locator('a[href^="/projects/"]');
    await expect.poll(() => links.count()).toBe(2);
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await main.keyboard.down(mod);
    await expect.poll(() => links.locator("kbd").allTextContents()).toEqual(["1", "2"]);
    await main.keyboard.up(mod);
    await expect.poll(() => links.locator("kbd").count()).toBe(0);
    const [first, second] = (await links.locator(".truncate").allTextContents()) as [string, string];
    const opens = (name: string) => main.getByRole("main").getByRole("heading", { level: 1, name, exact: true }).waitFor();
    await main.keyboard.press(`${mod}+2`);
    await opens(second);
    // Also while you type.
    await main.keyboard.press("v");
    await main.getByLabel("New task").fill("half a task");
    await main.keyboard.press(`${mod}+1`);
    await opens(first);
    // Not behind a dialog, and not for a project that isn't there.
    await main.getByRole("link", { name: "Inbox" }).first().click();
    await main.keyboard.press("c");
    await main.getByRole("dialog").waitFor();
    await main.keyboard.press(`${mod}+1`);
    await main.keyboard.press("Escape");
    await main.getByRole("dialog").waitFor({ state: "detached" });
    await main.keyboard.press(`${mod}+3`);
    expect(main.url()).toContain("/inbox");
  });

  it("zooms with the keyboard, but not the capture box", async () => {
    const widths = () => Promise.all([main, capture].map((page) => page.evaluate(() => window.innerWidth)));
    // Playwright's own keys go straight to the page, past the app.
    const press = (keyCode: string) =>
      hub.evaluate(({ BrowserWindow }, key) => {
        const window = BrowserWindow.getAllWindows().find((item) => !item.webContents.getURL().includes("/capture"));
        window?.webContents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: ["control"] });
      }, keyCode);
    const [normal, box] = (await widths()) as [number, number];
    await press("+");
    await expect.poll(async () => (await widths())[0]).toBeLessThan(normal);
    await press("0");
    await expect.poll(widths).toEqual([normal, box]);
    await press("-");
    await expect.poll(async () => (await widths())[0]).toBeGreaterThan(normal);
    await press("0");
    await press("=");
    await expect.poll(async () => (await widths())[0]).toBeLessThan(normal);
    expect((await widths())[1]).toBe(box);
  });

  it("only hides when closed, and comes back when started again", async () => {
    await hub.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((item) => item.close()));
    await expect.poll(visible).toHaveLength(0);
    spawnSync(electron, args, { env, timeout: 10_000 });
    await expect.poll(visible).toHaveLength(1);
  });

  it("stays signed in when the hub gets a new key, here or on another device", async () => {
    const keyNow = () => (JSON.parse(readFileSync(join(root, "data/identity.json"), "utf8")) as { accessKey: string }).accessKey;
    const before = keyNow();
    await main.getByRole("link", { name: "Settings" }).click();
    await main.getByRole("button", { name: "Rotate key" }).click();
    await main.getByRole("button", { name: "Sign them out" }).click();
    await main.getByRole("region", { name: "Notifications" }).getByText("Every other device is signed out").waitFor();
    const here = keyNow();
    expect(here).not.toBe(before);
    const endpoint = Endpoint.endpointOf(service())!;
    const given = "k".repeat(43);
    const answer = await Endpoint.ask(endpoint, { path: "/api/rotate-key", method: "POST", headers: { authorization: `Bearer ${here}`, "content-type": "application/json" }, body: JSON.stringify({ key: given }) });
    expect([answer.status, keyNow()]).toEqual([204, given]);
    await main.getByRole("link", { name: "Inbox" }).first().click();
    const records = stamp(createTask(emptyState, { title: "After the new key" }, Date.now(), "afterkey"), makeClock("test"), Date.now());
    await Endpoint.call(endpoint, given, "Push", { records });
    await main.getByRole("button", { name: "After the new key" }).waitFor();
    expect(await main.getByLabel("Key").count()).toBe(0);
  });

  it("starts its server again when that stops", async () => {
    const pid = () => (JSON.parse(readFileSync(join(root, "data/running.json"), "utf8")) as { pid: number }).pid;
    const before = pid();
    process.kill(before, "SIGKILL");
    await expect.poll(() => { try { return pid(); } catch { return before; } }, { timeout: 10_000 }).not.toBe(before);
    await main.reload();
    await main.getByRole("button", { name: "From the capture box" }).waitFor({ timeout: 10_000 });
  });

  it("stops everything on quit and keeps the data", async () => {
    const running = JSON.parse(readFileSync(join(root, "data/running.json"), "utf8")) as { pid: number };
    await hub.close();
    expect(() => process.kill(running.pid, 0)).toThrow();
    // Both are removed only when the server closes properly.
    expect(existsSync(join(root, "data/server.lock")) || existsSync(join(root, "data/running.json"))).toBe(false);
    await launch();
    await main.getByRole("link", { name: "Inbox" }).first().click();
    await main.getByRole("button", { name: "From the capture box" }).waitFor();
    // It was left zoomed in.
    expect(await hub.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().reduce((sum, item) => sum + item.webContents.getZoomLevel(), 0))).toBe(0.5);
  });

  it("uses a hub that already runs, and leaves it running", async () => {
    await hub.close();
    const other = await serveHub(join(root, "data"));
    try {
      await launch();
      await main.getByRole("link", { name: "Inbox" }).first().click();
      await main.getByRole("button", { name: "From the capture box" }).waitFor();
      const closed = new Promise<void>((resolve) => hub.process().once("exit", () => resolve()));
      hub.process().kill("SIGTERM");
      const result = await Promise.race([closed.then(() => "closed"), sleep(5000).then(() => "still open")]);
      expect(result).toBe("closed");
      expect((await fetch(`${other.base}/api/health`)).ok).toBe(true);
    } finally {
      await other.stop();
    }
  });
});
