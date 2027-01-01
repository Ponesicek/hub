/** Profiles in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-profiles-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const sidebar = () => page.getByRole("navigation", { name: "Main" }).first();
const projects = () => sidebar().locator('a[href^="/projects/"]').allInnerTexts();
const rows = () => page.locator("main [data-row]").evaluateAll((all) => all.map((item) => item.getAttribute("aria-label")));
const dialog = (name: string) => page.getByRole("dialog", { name });
const switcher = (name: string) => page.getByRole("button", { name: `Profile: ${name}` });
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());

const newProfile = async (name: string, ...chosen: ReadonlyArray<string>) => {
  await sidebar().getByRole("button", { name: /^Profile:/ }).click();
  await page.getByRole("button", { name: "New profile" }).click();
  await dialog("New profile").getByLabel("Name").fill(name);
  for (const project of chosen) await dialog("New profile").getByText(project, { exact: true }).click();
  await dialog("New profile").getByRole("button", { name: "Create" }).click();
  await switcher(name).first().waitFor();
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
  for (const name of ["Job", "Side one", "Side two", "Hidden"]) {
    await press("g", "p");
    await page.getByRole("heading", { level: 1, name: "Projects" }).waitFor();
    await page.getByRole("button", { name: "New project" }).first().click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { level: 1, name }).waitFor();
    await press("o");
    await page.keyboard.type(`${name} task`);
    await press("Enter", "Escape");
    await page.locator("main [data-row]").filter({ hasText: `${name} task` }).waitFor();
  }
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("profiles", { timeout: 40_000 }, () => {
  it("makes one and shows only its projects, away from a page it hides", async () => {
    await expect.poll(projects).toEqual(["Job", "Side one", "Side two", "Hidden"]);
    await newProfile("Main", "Job", "Side one", "Side two");
    await page.getByRole("heading", { level: 1, name: "Today" }).waitFor();
    await expect.poll(projects).toEqual(["Job", "Side one", "Side two"]);
    await expect.poll(rows).toEqual(["Job task", "Side one task", "Side two task"]);
    await newProfile("Work", "Job");
    await expect.poll(projects).toEqual(["Job"]);
    await expect.poll(rows).toEqual(["Job task"]);
  });

  it("switches with the keys, and remembers it", async () => {
    await press("g", "f", "2");
    await switcher("Main").first().waitFor();
    await page.reload();
    await expect.poll(projects).toEqual(["Job", "Side one", "Side two"]);
    await press("g", "f", "1");
    await expect.poll(projects).toEqual(["Job", "Side one", "Side two", "Hidden"]);
    await press("g", "f", "3");
    await expect.poll(projects).toEqual(["Job"]);
  });

  it("finds and offers nothing that it hides", async () => {
    await press("/");
    await page.keyboard.type("task");
    await page.getByRole("option", { name: /Job task/ }).waitFor();
    expect(await page.getByRole("option", { name: /Hidden|Side/ }).count()).toBe(0);
    // The first one only clears what you typed.
    await press("Escape", "Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await press("c");
    await page.getByLabel("What do you want to remember?").fill("Call them #");
    await expect.poll(() => page.getByRole("dialog").getByRole("button").filter({ hasText: /Job|Side|Hidden/ }).allInnerTexts()).toEqual([expect.stringContaining("Job")]);
    await page.getByLabel("What do you want to remember?").fill("");
    await press("Escape");
  });

  it("still opens what it hides by its address", async () => {
    await press("g", "f", "1");
    await sidebar().getByRole("link", { name: "Hidden" }).click();
    const { pathname } = new URL(page.url());
    await press("g", "f", "3");
    await page.getByRole("heading", { level: 1, name: "Today" }).waitFor();
    await page.goto(server.base + pathname);
    await page.getByRole("heading", { level: 1, name: "Hidden" }).waitFor();
    await expect.poll(projects).toEqual(["Job"]);
  });

  it("puts a new project in the profile you see", async () => {
    await sidebar().getByRole("button", { name: "Add a project" }).click();
    await dialog("New project").getByLabel("Name", { exact: true }).fill("Job two");
    expect(await dialog("New project").getByLabel("Work").isChecked()).toBe(true);
    await dialog("New project").getByRole("button", { name: "Create" }).click();
    await expect.poll(projects).toEqual(["Job", "Job two"]);
  });

  it("changes one, says when it's empty, and deletes it", async () => {
    const edit = async () => {
      await sidebar().getByRole("button", { name: /^Profile:/ }).click();
      await page.getByRole("button", { name: /^Edit “/ }).click();
    };
    await press("g", "t");
    await edit();
    await dialog("Edit profile").getByLabel("Name").fill("Empty");
    for (const name of ["Job", "Job two"]) await dialog("Edit profile").getByText(name, { exact: true }).click();
    await dialog("Edit profile").getByRole("button", { name: "Save" }).click();
    await page.getByText("No projects in “Empty”").waitFor();
    await edit();
    await dialog("Edit profile").getByRole("button", { name: "Delete" }).click();
    await switcher("All projects").first().waitFor();
    await expect.poll(projects).toEqual(["Job", "Side one", "Side two", "Hidden", "Job two"]);
    await press("u");
    await switcher("Empty").first().waitFor();
  });

  it("has the switch on a phone too", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("main").getByRole("button", { name: "Profile: Empty" }).click();
    await page.getByRole("button", { name: /^Main/ }).click();
    await page.getByRole("main").getByRole("button", { name: "Profile: Main" }).waitFor();
    await expect.poll(rows).toEqual(["Job task", "Side one task", "Side two task"]);
  });

  it("had no errors on the way", () => expect(problems).toEqual([]));
});
