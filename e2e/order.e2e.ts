/** Priorities, and the order of tasks, in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-order-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const row = (name: string) => page.locator("main [data-row]").filter({ hasText: name });
const rows = () => page.locator("main [data-row]").evaluateAll((all) => all.map((item) => item.getAttribute("aria-label")));
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());
const sortBy = async (name: string) => {
  await page.getByRole("button", { name: /^Sorted by/ }).click();
  await page.getByRole("menuitem", { name }).click();
};
/** Drags a task onto another one, by its middle or by something in its row. */
const drag = async (name: string, onto: string, by = row(name)) => {
  await row(name).hover();
  const from = await by.boundingBox();
  const to = await row(onto).boundingBox();
  if (from === null || to === null) throw new Error("Nothing to drag");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
};

beforeAll(async () => {
  server = await serveHub(join(root, "data"));
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${server.base}/#key=${encodeURIComponent(server.key)}`);
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Cave game");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("heading", { level: 1, name: "Cave game" }).waitFor();
  await press("o");
  for (const title of ["Second cave", "Bat sprite", "Typo in the menu"]) {
    await page.keyboard.type(title);
    await press("Enter");
  }
  await press("Escape");
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("the order of tasks", { timeout: 40_000 }, () => {
  it("moves a task with the keys, and the cursor goes along", async () => {
    await row("Typo in the menu").hover();
    await press("Shift+K", "Shift+K");
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    // Nowhere further to go.
    await press("Shift+K");
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Typo in the menu");
    await press("Alt+ArrowDown");
    await expect.poll(rows).toEqual(["Second cave", "Typo in the menu", "Bat sprite"]);
    await press("u");
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
  });

  it("moves one from its menu, and by dragging", async () => {
    await row("Typo in the menu").click({ button: "right" });
    expect(await page.getByRole("menuitem", { name: "Move up" }).count()).toBe(0);
    await page.getByRole("menuitem", { name: "Move down" }).click();
    await expect.poll(rows).toEqual(["Second cave", "Typo in the menu", "Bat sprite"]);
    await drag("Bat sprite", "Second cave");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Typo in the menu"]);
    await drag("Bat sprite", "Second cave", page.getByRole("button", { name: "Move Bat sprite" }));
    await expect.poll(rows).toEqual(["Second cave", "Bat sprite", "Typo in the menu"]);
    // Holding the status mark drags too, and doesn't finish the task.
    await drag("Bat sprite", "Second cave", page.getByRole("button", { name: "Finish Bat sprite" }));
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Typo in the menu"]);
    // A drag isn't a click, so nothing opened.
    expect(new URL(page.url()).search).toBe("");
  });

  it("gives a task a priority from the keys and from its panel", async () => {
    await row("Typo in the menu").hover();
    await press("Shift+P");
    await page.getByRole("dialog").getByRole("option", { name: "Urgent" }).waitFor();
    await page.keyboard.type("urg");
    await press("Enter");
    await row("Typo in the menu").getByRole("img", { name: "Urgent priority" }).waitFor();
    await row("Second cave").click();
    await page.getByRole("button", { name: "Set a priority" }).click();
    await page.getByRole("menuitem", { name: "Low" }).click();
    await page.getByRole("button", { name: "Priority: Low" }).waitFor();
    await press("Escape");
  });

  it("sorts what's next, says why you can't move a task then, and keeps your own order", async () => {
    await sortBy("Priority");
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    await row("Second cave").hover();
    await press("Shift+J");
    await page.getByText("This list is sorted by priority").waitFor();
    expect(await rows()).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    await page.reload();
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    // Today offers the same two.
    await press("g", "t");
    await page.getByRole("heading", { level: 1, name: "Today" }).waitFor();
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave"]);
    await page.goBack();
    await sortBy("Your own order");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Typo in the menu"]);
  });

  it("shows what's done under the list, and this device remembers it", async () => {
    const done = page.getByRole("button", { name: "Done", exact: true });
    expect(await done.count()).toBe(0);
    await row("Bat sprite").hover();
    await press("Space");
    await done.waitFor();
    expect(await rows()).toEqual(["Second cave", "Typo in the menu"]);
    await done.click();
    await expect.poll(rows).toEqual(["Second cave", "Typo in the menu", "Bat sprite"]);
    // The latest comes first. The cursor stays with what's left, and doesn't follow the task down.
    await row("Second cave").hover();
    await press("Space");
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Typo in the menu");
    await page.reload();
    await expect.poll(rows).toEqual(["Typo in the menu", "Second cave", "Bat sprite"]);
    await page.getByRole("button", { name: "Reopen Second cave" }).click();
    await page.getByRole("button", { name: "Finish Second cave" }).waitFor();
    await done.click();
    await expect.poll(async () => (await rows()).includes("Bat sprite")).toBe(false);
    await done.click();
    await page.getByRole("button", { name: "Reopen Bat sprite" }).click();
    await done.waitFor({ state: "detached" });
    await row("Bat sprite").hover();
    await press("Shift+K", "Shift+K");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Typo in the menu"]);
  });

  it("cancels a task, from the keys and its status, and shows it under what's done", async () => {
    const canceled = page.getByRole("button", { name: "Canceled", exact: true });
    await row("Bat sprite").hover();
    await press("x");
    await canceled.waitFor();
    await expect.poll(rows).toEqual(["Second cave", "Typo in the menu"]);
    expect(await page.getByRole("button", { name: "Done", exact: true }).count()).toBe(0);
    await press("u");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Typo in the menu"]);
    await row("Bat sprite").click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("menuitem", { name: "Canceled" }).click();
    await page.getByRole("complementary").getByRole("button", { name: "Canceled", exact: true }).waitFor();
    await press("Escape");
    await canceled.click();
    await expect.poll(rows).toEqual(["Second cave", "Typo in the menu", "Bat sprite"]);
    await page.getByRole("button", { name: "Reopen Bat sprite" }).click();
    await canceled.waitFor({ state: "detached" });
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Typo in the menu"]);
  });

  it("puts sub-tasks in order, right in the project's list", async () => {
    await row("Second cave").click();
    await page.getByLabel("New sub-task").fill("Wet walls");
    await press("Enter");
    await page.keyboard.type("Echo");
    await press("Enter", "Escape", "Escape");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Wet walls", "Echo", "Typo in the menu"]);
    await row("Echo").hover();
    await press("Shift+K");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Echo", "Wet walls", "Typo in the menu"]);
    await drag("Wet walls", "Echo");
    await expect.poll(rows).toEqual(["Bat sprite", "Second cave", "Wet walls", "Echo", "Typo in the menu"]);
    // The big task takes them along.
    await row("Second cave").hover();
    await press("Shift+K");
    await expect.poll(rows).toEqual(["Second cave", "Wet walls", "Echo", "Bat sprite", "Typo in the menu"]);
  });

  it("puts Today in order, and leaves the project's list alone", async () => {
    for (const name of ["Echo", "Bat sprite", "Typo in the menu"]) {
      await row(name).hover();
      await press("t");
    }
    await press("g", "t");
    await expect.poll(rows).toEqual(["Echo", "Bat sprite", "Typo in the menu", "Wet walls"]);
    await drag("Typo in the menu", "Echo");
    await expect.poll(rows).toEqual(["Typo in the menu", "Echo", "Bat sprite", "Wet walls"]);
    await row("Echo").hover();
    await press("Shift+J");
    await expect.poll(rows).toEqual(["Typo in the menu", "Bat sprite", "Echo", "Wet walls"]);
    await page.goBack();
    await expect.poll(async () => (await rows()).filter((name) => name === "Wet walls" || name === "Echo")).toEqual(["Wet walls", "Echo"]);
  });

  it("gives one in the Inbox a priority, which stays when it gets a project", async () => {
    await press("c");
    await page.getByLabel("What do you want to remember?").fill("Torch goes out");
    await press("Enter");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await press("g", "i");
    await page.getByRole("button", { name: /Torch goes out/ }).first().waitFor();
    await press("Shift+P");
    await page.keyboard.type("high");
    await press("Enter");
    await page.getByRole("img", { name: "High priority" }).waitFor();
    await press("1");
    await page.getByText("Nothing to sort").waitFor();
    await page.getByRole("link", { name: "Cave game" }).click();
    await page.getByRole("link", { name: /^Tasks/ }).click();
    await row("Torch goes out").getByRole("img", { name: "High priority" }).waitFor();
  });

  it("had no errors on the way", () => expect(problems).toEqual([]));
});
