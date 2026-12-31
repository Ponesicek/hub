/** Tasks with sub-tasks in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-big-tasks-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const row = (name: string) => page.locator("main [data-row]").filter({ hasText: name });
const rows = () => page.locator("main [data-row]").evaluateAll((all) => all.map((item) => item.getAttribute("aria-label")));
const panel = (name: string) => page.getByRole("complementary", { name: `Task: ${name}` });
const plan = () => page.getByRole("textbox", { name: "Plan", exact: true });
const press = (...keys: ReadonlyArray<string>) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve());
const goToTasks = async () => {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Cave game" }).click();
  await page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: /Tasks/ }).click();
  await row("Second cave").first().waitFor();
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
  for (const title of ["Second cave", "Typo in the menu", "Bat sounds"]) {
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
describe("big tasks", { timeout: 40_000 }, () => {
  it("becomes one with its first sub-task, and keeps what the task said", async () => {
    await row("Second cave").click();
    await page.getByLabel("Details").fill("A darker cave.");
    await page.getByLabel("New sub-task").fill("Bat sprite");
    await press("Enter");
    await panel("Second cave").getByText("0 of 1").waitFor();
    // The cursor is already in the line for the next one.
    await page.keyboard.type("Door between the caves");
    await press("Enter", "Escape");
    await panel("Second cave").getByText("0 of 2").waitFor();
    await expect.poll(() => plan().innerText()).toContain("A darker cave.");
    // Beside the list it has all of that, and Enter again gives it the whole page.
    await press("Enter");
    await page.waitForURL(/\/tasks\//);
    await expect.poll(rows).toEqual(["Bat sprite", "Door between the caves"]);
    await expect.poll(() => plan().innerText()).toContain("A darker cave.");
  });

  it("turns a line of the plan into a sub-task", async () => {
    await plan().click();
    await press("Control+End", "Enter");
    await page.keyboard.type("Lantern scares them");
    await press("Control+Enter");
    await expect.poll(rows).toEqual(["Bat sprite", "Door between the caves", "Lantern scares them"]);
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText ?? "")).toContain("Lantern");
    await page.waitForTimeout(1200);
    await page.reload();
    await expect.poll(() => plan().innerText()).toMatch(/A darker cave\.[\s\S]*Lantern scares them/);
  });

  it("offers this project's tasks to link to before you type", async () => {
    await plan().click();
    await press("Control+End", "Enter", "Enter");
    await page.keyboard.type("Not before [[");
    const list = page.getByRole("listbox", { name: "Link to" });
    await list.getByRole("option", { name: /Typo in the menu/ }).click();
    await plan().getByRole("link", { name: "Typo in the menu" }).waitFor();
    await page.waitForTimeout(1200);
    await plan().getByRole("link", { name: "Typo in the menu" }).click();
    await panel("Typo in the menu").getByRole("button", { name: "Second cave" }).waitFor();
    await press("Escape");
  });

  it("shows the parts under it in the project, and folds them", async () => {
    await goToTasks();
    await expect.poll(rows).toEqual(["Second cave", "Bat sprite", "Door between the caves", "Lantern scares them", "Typo in the menu", "Bat sounds"]);
    await row("Door between").hover();
    await press("z", "a");
    await expect.poll(rows).toEqual(["Second cave", "Typo in the menu", "Bat sounds"]);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Second cave");
    await page.reload();
    await row("Bat sounds").waitFor();
    expect(await rows()).toHaveLength(3);
    await page.getByRole("button", { name: "Show the sub-tasks" }).click();
    await expect.poll(async () => (await rows()).length).toBe(6);
  });

  it("takes in a task that was already there", async () => {
    await row("Bat sounds").hover();
    await press("m");
    await page.getByRole("dialog").getByRole("option", { name: /Second cave/ }).click();
    await expect.poll(rows).toEqual(["Second cave", "Bat sprite", "Door between the caves", "Lantern scares them", "Bat sounds", "Typo in the menu"]);
    await row("Second cave").getByText("0 of 4").waitFor();
  });

  it("opens beside the list, and takes you to its parts and back", async () => {
    await row("Bat sprite").click();
    await press("k");
    await panel("Second cave").getByRole("button", { name: "Door between the caves", exact: true }).click();
    await panel("Door between the caves").getByRole("button", { name: "Second cave" }).click();
    // The rows in the open task aren't part of the list, so this goes to the first one below it there.
    await panel("Second cave").waitFor();
    await press("Escape", "j");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Bat sprite");
  });

  it("puts its next step in Today, with its name beside it", async () => {
    await row("Second cave").first().hover();
    await press("t");
    await page.getByText("“Bat sprite” is in Today").waitFor();
    await press("g", "t");
    await expect.poll(() => row("Bat sprite").innerText()).toContain("Second cave");
    await goToTasks();
  });

  it("asks whether it's finished after the last part", async () => {
    for (const name of ["Bat sprite", "Door between the caves", "Lantern scares them", "Bat sounds"]) await page.getByRole("button", { name: `Finish ${name}` }).click();
    await page.getByText("Every sub-task is done. Is it finished?").waitFor();
    await page.getByRole("button", { name: "Not yet" }).click();
    await expect.poll(() => page.getByText("Is it finished?").count()).toBe(0);
    await row("Second cave").click();
    await page.getByRole("button", { name: "4 done" }).click();
    await page.getByRole("button", { name: "Reopen Bat sounds" }).click();
    await panel("Second cave").getByText("3 of 4").waitFor();
  });

  it("finishes and deletes everything in it at once, and undoes that", async () => {
    await goToTasks();
    await row("Second cave").hover();
    await press("Space");
    await page.getByText("Done, with 1 open sub-task").waitFor();
    await expect.poll(rows).toEqual(["Typo in the menu"]);
    await press("u");
    await expect.poll(rows).toEqual(["Second cave", "Bat sounds", "Typo in the menu"]);
    await row("Second cave").click();
    await panel("Second cave").getByRole("button", { name: "Open as a page" }).click();
    await page.getByRole("button", { name: "Task options" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.waitForURL(/\/projects\/[^/]+\/tasks/);
    await expect.poll(rows).toEqual(["Typo in the menu"]);
    await page.goto(`${server.base}/bin`);
    await page.getByText("Second cave").waitFor();
    expect(await page.getByText("Bat sounds").count()).toBe(0);
    await page.getByRole("button", { name: "Restore" }).click();
    await goToTasks();
    await expect.poll(rows).toEqual(["Second cave", "Bat sounds", "Typo in the menu"]);
  });

  it("puts a task in progress without T3 Code, and back", async () => {
    const group = (name: string) => page.locator("main section").filter({ has: page.getByRole("heading", { name }) });
    await row("Typo in the menu").hover();
    await press("w");
    await group("In progress").getByRole("button", { name: "Typo in the menu", exact: true }).click();
    await panel("Typo in the menu").getByRole("button", { name: "In progress" }).click();
    await page.getByRole("menuitem", { name: /Give to T3 Code/ }).waitFor();
    await page.getByRole("menuitem", { name: /Next/ }).click();
    await group("Next").getByRole("button", { name: "Typo in the menu", exact: true }).waitFor();
    await press("Escape");
  });

  it("starts something from the Inbox once it has a project", async () => {
    await press("c");
    await page.keyboard.type("Lamp oil");
    await press("Enter", "g", "i");
    await page.getByRole("heading", { name: "Move to a project" }).waitFor();
    await press("w");
    await page.getByRole("dialog").getByRole("button", { name: /Cave game/ }).click();
    await page.getByText("In progress", { exact: true }).waitFor();
    await press("g", "t");
    await row("Lamp oil").waitFor();
  });

  it("asks the server again for what an older version left out", async () => {
    // An old tab that was still open saved the sub-tasks without the field it didn't know. The hub
    // isn't running meanwhile, because it could save where it is right after this.
    await page.goto(`${server.base}/icon.svg`);
    await page.evaluate(async () => {
      const wait = <A>(request: IDBRequest<A>) => new Promise<A>((resolve, reject) => { request.addEventListener("success", () => resolve(request.result)); request.addEventListener("error", () => reject(request.error)); });
      const transaction = (await wait(indexedDB.open("hub", 1))).transaction(["records", "meta"], "readwrite");
      const records = transaction.objectStore("records");
      for (const record of (await wait(records.getAll())) as Array<{ kind: string; id: string; fields: Record<string, unknown>; clocks: Record<string, string> }>) {
        if (record.kind !== "task") continue;
        delete record.fields["parentId"];
        delete record.clocks["parentId"];
        records.put(record, `task:${record.id}`);
      }
      const meta = transaction.objectStore("meta");
      const [cursor] = await wait(meta.getAll());
      meta.clear();
      meta.put(cursor, "cursor");
      await new Promise((resolve) => (transaction.oncomplete = resolve));
    });
    await page.goto(server.base);
    await goToTasks();
    await expect.poll(() => row("Second cave").getByText("3 of 4").count()).toBe(1);
  });

  it("had no errors", () => expect(problems).toEqual([]));
});
