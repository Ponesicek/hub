/** A project's tasks as a board, in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-board-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const card = (name: string) => page.locator(`main [data-row][aria-label="${name}"]`);
const column = (name: string) => page.getByRole("region", { name, exact: true });
/** What's in each column, from left to right. */
const board = () =>
  page.locator("main [data-column]").evaluateAll((all) => all.map((each) => [...each.querySelectorAll("[data-row]")].map((item) => item.getAttribute("aria-label")).join(", ")));
const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());
/** Drags a card to a column: before another card, or after all of them. */
const drag = async (name: string, to: string, before?: string) => {
  const from = await card(name).boundingBox();
  const end = await column(to).boundingBox();
  const next = before === undefined ? undefined : await card(before).boundingBox();
  if (from === null || end === null || next === null) throw new Error("Nothing to drag");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, next === undefined ? end.y + end.height - 20 : next.y + 4, { steps: 12 });
  await page.mouse.up();
  // For 50 ms after a drop, dnd-kit takes any click as part of it. No hand is that fast.
  await page.waitForTimeout(100);
};
const add = async (...titles: ReadonlyArray<string>) => {
  await press("o");
  for (const title of titles) {
    await page.keyboard.type(title);
    await press("Enter");
  }
  await press("Escape");
};

beforeAll(async () => {
  server = await serveHub(join(root, "data"));
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1400, height: 860 }, serviceWorkers: "block" });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${server.base}/#key=${encodeURIComponent(server.key)}`);
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Cave game");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("heading", { level: 1, name: "Cave game" }).waitFor();
  await press("o");
  await page.getByLabel("New task").waitFor();
  await press("Escape");
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("the board", { timeout: 40_000 }, () => {
  it("replaces the list, and this device remembers it", async () => {
    await press("Shift+V");
    await add("Bats", "Doors", "Lamps", "Walls");
    await expect.poll(board).toEqual(["Bats, Doors, Lamps, Walls", "", "", ""]);
    await page.reload();
    await expect.poll(board).toEqual(["Bats, Doors, Lamps, Walls", "", "", ""]);
    expect(await page.getByRole("button", { name: "Board", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await page.getByRole("button", { name: "List", exact: true }).click();
    expect(await board()).toEqual([]);
    await page.getByRole("button", { name: "Board", exact: true }).click();
  });

  it("puts a card where you drop it, in its column and in another one", async () => {
    await drag("Walls", "Next", "Bats");
    await expect.poll(board).toEqual(["Walls, Bats, Doors, Lamps", "", "", ""]);
    await drag("Walls", "Next");
    await expect.poll(board).toEqual(["Bats, Doors, Lamps, Walls", "", "", ""]);
    await drag("Lamps", "Today");
    await drag("Bats", "Today", "Lamps");
    await expect.poll(board).toEqual(["Doors, Walls", "Bats, Lamps", "", ""]);
    await drag("Bats", "In progress");
    await drag("Lamps", "Next", "Walls");
    await expect.poll(board).toEqual(["Doors, Lamps, Walls", "", "Bats", ""]);
    // It's one step to undo, although it changed the place and the order.
    await press("u");
    await expect.poll(board).toEqual(["Doors, Walls", "Lamps", "Bats", ""]);
    await drag("Lamps", "Next", "Walls");
    await expect.poll(board).toEqual(["Doors, Lamps, Walls", "", "Bats", ""]);
  });

  it("finishes a task, and takes it back", async () => {
    await drag("Bats", "Done");
    await expect.poll(board).toEqual(["Doors, Lamps, Walls", "", "", "Bats"]);
    await drag("Bats", "Next", "Lamps");
    await expect.poll(board).toEqual(["Doors, Bats, Lamps, Walls", "", "", ""]);
  });

  it("has a column for what you canceled, while there is something in it", async () => {
    await card("Bats").hover();
    await press("x");
    await expect.poll(board).toEqual(["Doors, Lamps, Walls", "", "", "", "Bats"]);
    await drag("Lamps", "Canceled");
    await expect.poll(board).toEqual(["Doors, Walls", "", "", "", "Lamps, Bats"]);
    await drag("Lamps", "Next", "Walls");
    await drag("Bats", "Next", "Lamps");
    await expect.poll(board).toEqual(["Doors, Bats, Lamps, Walls", "", "", ""]);
  });

  it("opens a card with a click, and not with a drag", async () => {
    expect(new URL(page.url()).search).toBe("");
    await card("Doors").click();
    await page.locator("aside").waitFor();
    await press("Escape");
    await page.locator("aside").waitFor({ state: "detached" });
  });

  it("goes up and down in a column, and across to the next one that has something", async () => {
    await card("Walls").hover();
    await press("w");
    await expect.poll(board).toEqual(["Doors, Bats, Lamps", "", "Walls", ""]);
    // The cursor went along with it.
    await expect.poll(focused).toBe("Walls");
    await press("j");
    expect(await focused()).toBe("Walls");
    await press("h");
    expect(await focused()).toBe("Doors");
    await press("j", "j", "j");
    expect(await focused()).toBe("Lamps");
    await press("Shift+K");
    await expect.poll(board).toEqual(["Doors, Lamps, Bats", "", "Walls", ""]);
    await press("ArrowRight", "l");
    expect(await focused()).toBe("Walls");
    expect(new URL(page.url()).search).toBe("");
    await press("b");
    await expect.poll(board).toEqual(["Walls, Doors, Lamps, Bats", "", "", ""]);
  });

  it("asks what leaves a full Today", async () => {
    for (const name of ["Walls", "Doors", "Lamps"]) await drag(name, "Today");
    await expect.poll(board).toEqual(["Bats", "Walls, Doors, Lamps", "", ""]);
    await drag("Bats", "Today");
    await page.getByRole("dialog").getByText("Doors").click();
    await expect.poll(board).toEqual(["Doors", "Walls, Lamps, Bats", "", ""]);
    for (const name of ["Bats", "Lamps", "Walls"]) await drag(name, "Next", "Doors");
    await expect.poll(board).toEqual(["Bats, Lamps, Walls, Doors", "", "", ""]);
  });

  it("has one card for a big task, and moves all of it back to Next", async () => {
    await card("Bats").click();
    await page.getByLabel("New sub-task").click();
    for (const title of ["Wings", "Ears"]) {
      await page.keyboard.type(title);
      await press("Enter");
    }
    await press("Escape", "Escape");
    await card("Bats").getByText("0 of 2").waitFor();
    await drag("Bats", "Today");
    await expect.poll(board).toEqual(["Lamps, Walls, Doors", "Bats", "", ""]);
    await drag("Bats", "In progress");
    await drag("Bats", "Today");
    await page.getByText("“Bats” is in progress").waitFor();
    expect(await board()).toEqual(["Lamps, Walls, Doors", "", "Bats", ""]);
    await drag("Bats", "Next", "Walls");
    await expect.poll(board).toEqual(["Lamps, Bats, Walls, Doors", "", "", ""]);
  });

  it("keeps to the sort of what's next, and says so", async () => {
    await card("Doors").hover();
    await press("Shift+P");
    await page.keyboard.type("urg");
    await press("Enter");
    await page.getByRole("button", { name: /^Sorted by/ }).click();
    await page.getByRole("menuitem", { name: "Priority" }).click();
    await expect.poll(board).toEqual(["Doors, Lamps, Bats, Walls", "", "", ""]);
    await drag("Walls", "Next", "Doors");
    await page.getByText("This list is sorted by priority").waitFor();
    expect(await board()).toEqual(["Doors, Lamps, Bats, Walls", "", "", ""]);
    await drag("Doors", "In progress");
    await drag("Doors", "Next");
    await expect.poll(board).toEqual(["Doors, Lamps, Bats, Walls", "", "", ""]);
  });

  it("shows one label on the board, where h still goes left", async () => {
    await drag("Walls", "In progress");
    for (const [index, name] of ["Walls", "Lamps"].entries()) {
      await card(name).hover();
      await press("Shift+L");
      await page.getByRole("dialog").waitFor();
      await page.keyboard.type("Art");
      await press("Enter");
      if (index === 0) await page.getByRole("button", { name: "Create" }).click();
      else await press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await card(name).getByRole("button", { name: "Show only Art" }).waitFor();
    }
    await card("Walls").getByRole("button", { name: "Show only Art" }).click();
    await expect.poll(board).toEqual(["Lamps", "", "Walls", ""]);
    await card("Walls").hover();
    await press("h");
    expect(await focused()).toBe("Lamps");
    expect(await board()).toEqual(["Lamps", "", "Walls", ""]);
    await press("Escape");
    await expect.poll(board).toEqual(["Doors, Lamps, Bats", "", "Walls", ""]);
  });

  it("had no errors on the way", () => expect(problems).toEqual([]));
});
