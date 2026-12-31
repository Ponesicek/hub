/** Labels in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-labels-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const row = (name: string) => page.locator("main [data-row]").filter({ hasText: name });
const rows = () => page.locator("main [data-row]").evaluateAll((all) => all.map((item) => item.getAttribute("aria-label")));
const panel = (name: string) => page.getByRole("complementary", { name: `Task: ${name}` });
const bar = () => page.getByRole("group", { name: "Show only one label" });
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());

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
describe("labels", { timeout: 40_000 }, () => {
  it("makes one with a date from the keys, for the task you're on", async () => {
    expect(await bar().count()).toBe(0);
    await row("Second cave").hover();
    await press("Shift+L");
    await page.keyboard.type("Demo");
    await press("Enter");
    const dialog = page.getByRole("dialog", { name: "New label" });
    expect(await dialog.getByLabel("Name").inputValue()).toBe("Demo");
    await dialog.getByLabel("Date").fill("2099-02-14");
    await dialog.getByRole("button", { name: "Create" }).click();
    await row("Second cave").getByRole("button", { name: "Show only Demo" }).waitFor();
    await bar().getByRole("button", { name: /Demo.*2099/ }).waitFor();
  });

  it("adds one that's there to another task, and takes it off again", async () => {
    const pick = async () => {
      await panel("Bat sprite").getByRole("button", { name: /label/i }).click();
      await page.getByRole("dialog").getByRole("option", { name: /Demo/ }).click();
    };
    await row("Bat sprite").click();
    await pick();
    await panel("Bat sprite").getByRole("button", { name: "Labels: Demo" }).waitFor();
    await pick();
    await panel("Bat sprite").getByRole("button", { name: "Add a label" }).waitFor();
    await press("Escape");
  });

  it("shows only its tasks, and gives it to what you add there", async () => {
    await press("f");
    await expect.poll(rows).toEqual(["Second cave"]);
    await page.getByText("0 of 1 done").waitFor();
    await press("o");
    await page.keyboard.type("Lantern");
    await press("Enter", "Escape");
    await expect.poll(rows).toEqual(["Second cave", "Lantern"]);
    await page.getByRole("button", { name: "Finish Lantern" }).click();
    await page.getByText("1 of 2 done").waitFor();
    // Going somewhere else and back keeps it.
    await press("g", "t");
    await page.getByRole("heading", { level: 1, name: "Today" }).waitFor();
    await page.goBack();
    await expect.poll(rows).toEqual(["Second cave"]);
    await press("Escape");
    await expect.poll(rows).toEqual(["Second cave", "Bat sprite", "Typo in the menu"]);
  });

  it("counts for the sub-tasks of a big task", async () => {
    await row("Second cave").click();
    await page.getByLabel("New sub-task").fill("Wet walls");
    await press("Enter", "Escape", "Escape");
    await row("Second cave").getByRole("button", { name: "Show only Demo" }).click();
    await expect.poll(rows).toEqual(["Second cave", "Wet walls"]);
    await page.getByText("1 of 2 done").waitFor();
    expect(await row("Wet walls").getByRole("button", { name: /Show only/ }).count()).toBe(0);
  });

  it("puts a finished one away", async () => {
    await row("Second cave").hover();
    await press("Space");
    await page.getByText("2 of 2 done").waitFor();
    await press("f");
    await expect.poll(rows).toEqual(["Bat sprite", "Typo in the menu"]);
    await expect.poll(() => bar().getByRole("button", { name: /Demo/ }).count()).toBe(0);
    await bar().getByRole("button", { name: "1 finished" }).click();
    await bar().getByRole("button", { name: /Demo/ }).click();
  });

  it("renames and deletes one, and keeps the tasks", async () => {
    const dialog = page.getByRole("dialog", { name: "Edit label" });
    await page.getByRole("button", { name: "Edit label" }).click();
    await dialog.getByLabel("Name").fill("Demo night");
    await dialog.getByRole("button", { name: "Save" }).click();
    await bar().getByRole("button", { name: /Demo night/ }).waitFor();
    await page.getByRole("button", { name: "Edit label" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect.poll(rows).toEqual(["Bat sprite", "Typo in the menu"]);
    expect(await bar().count()).toBe(0);
    await press("u");
    await bar().waitFor();
  });

  it("had no errors on the way", () => expect(problems).toEqual([]));
});
