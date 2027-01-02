/** The order of projects, in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-project-order-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const links = () => page.getByRole("navigation", { name: "Main" }).first().locator('a[href^="/projects/"]');
const sidebar = () => links().allInnerTexts();
const rows = () => page.locator("main [data-row]").allInnerTexts();
const row = (name: string) => page.locator("main").getByRole("listitem").filter({ hasText: name });
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());
const drag = async (what: Locator, onto: Locator) => {
  await what.hover();
  const from = await what.boundingBox();
  const to = await onto.boundingBox();
  if (from === null || to === null) throw new Error("Nothing to drag");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
};
const choose = async (name: string, action: string) => {
  await page.getByRole("button", { name: `Options for ${name}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
};
const both = async (...names: ReadonlyArray<string>) => {
  await expect.poll(rows).toEqual(names);
  await expect.poll(sidebar).toEqual(names);
};

beforeAll(async () => {
  server = await serveHub(join(root, "data"));
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${server.base}/#key=${encodeURIComponent(server.key)}`);
  await page.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  for (const name of ["Cave", "Email", "Server", "Chords"]) {
    await press("g", "p");
    await page.getByRole("heading", { level: 1, name: "Projects" }).waitFor();
    await page.getByRole("button", { name: "New project" }).first().click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { level: 1, name }).waitFor();
  }
  await press("g", "p");
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("the order of projects", { timeout: 40_000 }, () => {
  it("moves one with the keys, and the cursor goes along", async () => {
    await both("Cave", "Email", "Server", "Chords");
    await row("Chords").hover();
    await press("Shift+K", "Shift+K");
    await both("Cave", "Chords", "Email", "Server");
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe("Chords");
    await press("Alt+ArrowDown");
    await both("Cave", "Email", "Chords", "Server");
    await press("u");
    await both("Cave", "Chords", "Email", "Server");
  });

  it("moves one from its menu", async () => {
    await page.getByRole("button", { name: "Options for Cave" }).click();
    await page.getByRole("menuitem", { name: "Move down" }).waitFor();
    expect(await page.getByRole("menuitem", { name: "Move up" }).count()).toBe(0);
    await page.getByRole("menuitem", { name: "Move down" }).click();
    await both("Chords", "Cave", "Email", "Server");
  });

  it("moves one by dragging, which doesn't open it", async () => {
    await drag(row("Server"), row("Chords"));
    await both("Server", "Chords", "Cave", "Email");
    await drag(page.getByRole("button", { name: "Move Server" }), row("Cave"));
    await both("Chords", "Cave", "Server", "Email");
    expect(new URL(page.url()).pathname).toBe("/projects");
  });

  it("moves one in the sidebar, where a click and Enter still open it", async () => {
    await page.evaluate(() => Object.assign(window, { sameDocument: true }));
    await drag(links().filter({ hasText: "Email" }), links().filter({ hasText: "Chords" }));
    await both("Email", "Chords", "Cave", "Server");
    expect(new URL(page.url()).pathname).toBe("/projects");
    await links().filter({ hasText: "Cave" }).click();
    await page.getByRole("heading", { level: 1, name: "Cave" }).waitFor();
    await links().filter({ hasText: "Server" }).focus();
    await press("Enter");
    await page.getByRole("heading", { level: 1, name: "Server" }).waitFor();
    expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
    await page.reload();
    await expect.poll(sidebar).toEqual(["Email", "Chords", "Cave", "Server"]);
  });

  it("moves one among those you see, past a paused one", async () => {
    await press("g", "p");
    await choose("Chords", "Pause");
    await page.getByRole("dialog").getByText("Until I start it again").click();
    await expect.poll(sidebar).toEqual(["Email", "Cave", "Server"]);
    await row("Cave").hover();
    await press("Shift+K");
    await expect.poll(sidebar).toEqual(["Cave", "Email", "Server"]);
    await choose("Chords", "Start again");
    await both("Cave", "Email", "Chords", "Server");
  });

  it("had no errors on the way", () => expect(problems).toEqual([]));
});
