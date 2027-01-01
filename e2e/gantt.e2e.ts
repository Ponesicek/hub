/** A project's tasks as a Gantt chart, in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addDays, dayOf } from "../packages/domain/src/days.ts";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-gantt-"));
const problems: Array<string> = [];
const today = dayOf(Date.now());
/** How wide a day is before you zoom. */
const DAY = 15;
let server: RunningHub;
let browser: Browser;
let page: Page;

const row = (name: string) => page.locator(`main [data-row][aria-label="${name}"]`);
const bar = (name: string) => row(name).locator("[data-bar]");
const days = (from: number, until = from) => `${addDays(today, from)} ${addDays(today, until)}`;
/** Every task from top to bottom, with its days if it's planned. */
const chart = () =>
  page.locator("main [data-gantt] [data-row]").evaluateAll((all) => all.map((each) => [each.getAttribute("aria-label"), each.querySelector("[data-bar]")?.getAttribute("data-bar")].filter((part) => part != null).join(" ")));
const scrolled = () => page.locator("[data-gantt]").evaluate((element) => element.scrollLeft);
const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());
/** Where a day is on the screen, counted from today, whose line goes through its middle. */
const xOf = async (day: number, width = DAY) => ((await page.locator("[data-today]").boundingBox())?.x ?? 0) + day * width;
/** Holds a row at some place and lets go of it somewhere else. */
const drag = async (name: string, from: number, to: number, drop = true) => {
  const box = await row(name).boundingBox();
  if (box === null) throw new Error("Nothing to drag");
  const y = box.y + box.height / 2;
  await page.mouse.move(from, y);
  await page.mouse.down();
  await page.mouse.move(to, y, { steps: 8 });
  if (drop) await page.mouse.up();
};
const dragDays = async (name: string, from: number, to: number) => drag(name, await xOf(from), await xOf(to));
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
describe("the Gantt chart", { timeout: 40_000 }, () => {
  it("comes after the board, and this device remembers it", async () => {
    await press("Shift+V", "Shift+V");
    await add("Bats", "Doors", "Lamps");
    await expect.poll(chart).toEqual(["Bats", "Doors", "Lamps"]);
    await page.reload();
    await expect.poll(chart).toEqual(["Bats", "Doors", "Lamps"]);
    expect(await page.getByRole("button", { name: "Gantt chart" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("plans a task for the days you drag across, in both directions", async () => {
    await dragDays("Lamps", 2, 5);
    await expect.poll(chart).toEqual([`Lamps ${days(2, 5)}`, "Bats", "Doors"]);
    await dragDays("Doors", 1, -2);
    await expect.poll(chart).toEqual([`Doors ${days(-2, 1)}`, `Lamps ${days(2, 5)}`, "Bats"]);
    // The cursor went along, and none of this opened a task.
    await expect.poll(focused).toBe("Doors");
    expect(new URL(page.url()).search).toBe("");
  });

  it("moves a bar, and makes it longer or shorter at its ends", async () => {
    await dragDays("Doors", 0, 6);
    await expect.poll(chart).toEqual([`Lamps ${days(2, 5)}`, `Doors ${days(4, 7)}`, "Bats"]);
    await drag("Lamps", (await xOf(5)) + DAY / 2 - 3, (await xOf(8)) + DAY / 2 - 3);
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, "Bats"]);
    await drag("Lamps", (await xOf(2)) - DAY / 2 + 3, await xOf(20));
    // It never gets shorter than a day.
    await expect.poll(chart).toEqual([`Doors ${days(4, 7)}`, `Lamps ${days(8)}`, "Bats"]);
    await press("u");
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, "Bats"]);
  });

  it("puts a bar back with Escape while you drag it", async () => {
    await drag("Doors", await xOf(5), await xOf(9), false);
    await expect.poll(chart).toContain(`Doors ${days(8, 11)}`);
    await press("Escape");
    await expect.poll(chart).toContain(`Doors ${days(4, 7)}`);
    await page.mouse.move(700, 400);
    await page.mouse.up();
    expect(await chart()).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, "Bats"]);
  });

  it("opens a task with a click on its bar", async () => {
    await bar("Doors").click();
    await page.getByRole("complementary").getByText("Planned").waitFor();
    await press("Escape");
    await page.locator("aside").waitFor({ state: "detached" });
  });

  it("goes up and down without moving through time, and through time with h and l", async () => {
    const start = await scrolled();
    await row("Lamps").hover();
    await press("j", "j");
    await expect.poll(focused).toBe("Bats");
    expect(await scrolled()).toBe(start);
    await press("l", "l");
    await expect.poll(scrolled).toBeGreaterThan(start);
    await press("h", "h", "h");
    await expect.poll(scrolled).toBeLessThan(start);
    await page.locator("[data-gantt]").getByRole("button", { name: "Today" }).click();
    await expect.poll(scrolled).toBe(start);
  });

  it("plans a task without the mouse", async () => {
    await row("Bats").hover();
    await press("Shift+S");
    await page.getByLabel("Last day").fill(addDays(today, 2));
    await page.getByLabel("First day").fill(addDays(today, 10));
    // Another first day keeps the length.
    expect(await page.getByLabel("Last day").inputValue()).toBe(addDays(today, 12));
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, `Bats ${days(10, 12)}`]);
    await row("Bats").hover();
    await press("Shift+S");
    await page.getByRole("button", { name: "Remove the days" }).click();
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, "Bats"]);
  });

  it("goes by the sub-tasks of a big task, and moves them together", async () => {
    await row("Bats").click();
    await page.getByLabel("New sub-task").click();
    for (const title of ["Wings", "Ears"]) {
      await page.keyboard.type(title);
      await press("Enter");
    }
    await press("Escape", "Escape");
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, "Bats", "Wings", "Ears"]);
    await dragDays("Wings", 0, 1);
    await dragDays("Ears", 3, 5);
    await expect.poll(chart).toEqual([`Bats ${days(0, 5)}`, `Wings ${days(0, 1)}`, `Ears ${days(3, 5)}`, `Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`]);
    await dragDays("Bats", 1, 11);
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, `Bats ${days(10, 15)}`, `Wings ${days(10, 11)}`, `Ears ${days(13, 15)}`]);
    await row("Bats").hover();
    await press("Shift+S");
    await page.getByText("goes by its sub-tasks").waitFor();
    await press("z", "a");
    await expect.poll(chart).toEqual([`Lamps ${days(2, 8)}`, `Doors ${days(4, 7)}`, `Bats ${days(10, 15)}`]);
  });

  it("zooms around the day in the middle, and plans the right days there too", async () => {
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.locator("[data-gantt]").getByRole("button", { name: "Today" }).click();
    await drag("Doors", await xOf(5, 34), await xOf(4, 34));
    await expect.poll(chart).toContain(`Doors ${days(3, 6)}`);
    const middle = await xOf(0, 34);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    expect(Math.abs((await xOf(0, 34)) - middle)).toBeLessThan(5);
  });

  it("keeps a planned task once it's done", async () => {
    await row("Doors").hover();
    await press("Space");
    await expect.poll(async () => bar("Doors").count()).toBe(1);
    await row("Doors").getByRole("button", { name: "Reopen Doors" }).waitFor();
  });

  it("had no errors on the way", () => expect(problems).toEqual([]));
});
