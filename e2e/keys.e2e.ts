/** Uses the built hub without a mouse, in a real Chrome. Runs beside `hub.e2e.ts`, with its own server. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const data = mkdtempSync(join(tmpdir(), "hub-keys-"));

let server: RunningHub;
let base = "";
let browser: Browser;
let page: Page;
const problems: Array<string> = [];

const press = async (...names: ReadonlyArray<string>) => {
  for (const name of names) await page.keyboard.press(name);
};
const row = (name: string): Locator => page.locator("main [data-row]").filter({ hasText: name });
const panel = (name: string) => page.getByRole("complementary", { name: `Task: ${name}` });
const heading = (name: string) => page.getByRole("main").getByRole("heading", { level: 1, name, exact: true }).waitFor();
/** The row that has the keyboard. */
const cursor = () => page.evaluate(() => (document.activeElement?.matches("[data-row]") === true ? document.activeElement.textContent : null));
const gone = (locator: Locator) => locator.waitFor({ state: "detached" });

const openTasks = async () => {
  await press("v");
  await page.getByLabel("New task").waitFor();
};

beforeAll(async () => {
  server = await serveHub(data);
  base = server.base;
  browser = await chromium.launch({ channel: "chrome" });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" })).newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${base}/#key=${encodeURIComponent(server.key)}`);
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name").fill("Cave game");
  await press("Enter");
  await heading("Cave game");
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(data, { recursive: true, force: true });
});

describe("a project from the keyboard", { timeout: 40_000 }, () => {
  // Three new tasks for each test: a, b and c.
  beforeEach(async () => {
    await press("g", "p");
    await heading("Projects");
    await press("j", "l");
    await heading("Cave game");
    await openTasks();
    for (const name of ["task a", "task b", "task c"]) {
      await press("o");
      await page.keyboard.type(name);
      await press("Enter", "Escape");
      await row(name).waitFor();
    }
  });
  afterEach(async () => {
    await page.goto(`${base}/`);
    await heading("Today");
    await page.getByRole("link", { name: "Cave game" }).first().click();
    await heading("Cave game");
    await openTasks();
    for (let left = await row("").count(); left > 0; left -= 1) {
      await row("").first().focus();
      await press("Delete");
      await expect.poll(() => row("").count()).toBe(left - 1);
    }
  });

  it("moves, and stops at the ends", async () => {
    await press("Shift+G");
    expect(await cursor()).toContain("task c");
    await press("j", "k");
    expect(await cursor()).toContain("task b");
    await press("g", "g", "ArrowUp");
    expect(await cursor()).toContain("task a");
    await press("Control+d");
    expect(await cursor()).toContain("task c");
  });

  it("does nothing for a key that doesn't follow what you started", async () => {
    await press("Shift+G", "g", "t");
    await heading("Today");
    await press("Control+o");
    await heading("Cave game");
    await press("Shift+G", "g");
    await page.getByRole("status").filter({ hasText: "Inbox" }).waitFor();
    // Neither hands over the task nor deletes it.
    await press("a", "d", "Escape", "Backspace");
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(await cursor()).toContain("task c");
  });

  it("deletes with dd and keeps the cursor in the list", async () => {
    await press("g", "g", "j", "d", "d");
    await gone(row("task b"));
    await expect.poll(cursor).toContain("task c");
    await press("u");
    await row("task b").waitFor();
  });

  it("has the same keys in an open task", async () => {
    await press("g", "g", "Enter");
    await panel("task a").waitFor();
    await press("j");
    await panel("task b").waitFor();
    await press("i");
    await page.keyboard.type(" renamed");
    await press("Escape");
    await panel("task b renamed").waitFor();
    await press("t");
    await panel("task b renamed").getByRole("button", { name: "Today" }).waitFor();
    await press("Escape");
    await gone(panel("task b renamed"));
    await expect.poll(cursor).toContain("task b renamed");
  });

  it("copies the prompt of a task, with what you were typing", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const copied = () => page.evaluate(() => navigator.clipboard.readText());
    await press("g", "g", "j", "Control+Shift+c");
    await expect.poll(copied).toMatch(/^task b\n\nThis task was sent from Hub, .+ project "Cave game"\.$/);
    await press("Enter");
    await panel("task b").waitFor();
    await press("i");
    await page.keyboard.type(" renamed");
    await press("Control+Shift+c");
    await expect.poll(copied).toMatch(/^task b renamed\n/);
    // It only copies: the task is where it was.
    await panel("task b renamed").getByRole("button", { name: "Next", exact: true }).waitFor();
    await press("Escape");
  });

  it("acts on the row you point at", async () => {
    await press("g", "g");
    await row("task c").hover();
    expect(await cursor()).toContain("task c");
    await press("t");
    await row("task c").waitFor();
    // Once you use the keys, a mouse that lies still doesn't offer its row's keys any more.
    await row("task b").hover();
    await press("k");
    expect(await row("task b").getByRole("button", { name: "T3 Code" }).isVisible()).toBe(false);
    await row("task c").hover();
    await press("Enter");
    await panel("task c").getByRole("button", { name: "Today" }).waitFor();
    // An open task keeps the keys, wherever the mouse is.
    await row("task a").hover();
    await press("b");
    await panel("task c").getByRole("button", { name: "Next", exact: true }).waitFor();
    await press("Escape");

    // Typing isn't interrupted, and C adds something from any page.
    await press("c");
    await page.getByLabel("What do you want to remember?").waitFor();
    await press("Escape");
    await press("o");
    await row("task b").hover();
    await page.keyboard.type("x");
    expect(await page.getByLabel("New task").inputValue()).toBe("x");
    await page.getByLabel("New task").fill("");
    await press("Escape");
  });

  it("has every action in the right-click menu and the search box", async () => {
    const menu = page.getByRole("menu", { name: "Task" });
    await row("task b").click({ button: "right" });
    await menu.getByRole("menuitem", { name: /Put in Today/ }).click();
    await gone(menu);
    await expect.poll(cursor).toContain("task b");
    await row("task b").click({ button: "right" });
    await menu.getByRole("menuitem", { name: /Put back in Next/ }).waitFor();
    // Only the menu closes, and its letters don't reach the page.
    await press("d", "d", "Escape");
    await gone(menu);
    expect(await row("").count()).toBe(3);

    await press("Control+k");
    await page.getByRole("group", { name: "task b" }).waitFor();
    await page.keyboard.type("delete");
    await press("Enter");
    await gone(row("task b"));
    await expect.poll(async () => (await cursor()) !== null).toBe(true);
    await press("p");
    await page.getByRole("heading", { name: "Which project?" }).waitFor();
    await press("Escape");
  });

  it("reads a day in words", async () => {
    await press("g", "g", "s", "i");
    await page.keyboard.type("in 2 weeks");
    await press("Enter");
    await gone(page.getByRole("dialog"));
    await page.getByRole("region", { name: "Notifications" }).getByText("Reminder set").waitFor();
    await expect.poll(cursor).toContain("task a");
  });

  it("chooses a project with # and Tab, also before you type its name", async () => {
    const line = page.getByLabel("What do you want to remember?");
    await press("c");
    await page.keyboard.type("dig #");
    await press("Tab");
    expect(await line.inputValue()).toBe("dig #cave-game ");
    // The keyboard stays in the line. Pressing the project's name asks again.
    await page.getByRole("button", { name: "Project: Cave game" }).click();
    expect(await line.inputValue()).toBe("dig #");
    await press("Enter");
    expect(await line.inputValue()).toBe("dig #cave-game ");
    await press("Enter");
    await row("Dig").waitFor();
  });

  it("leaves the keys to a dialog or menu", async () => {
    await press("g", "g", "s");
    await page.getByRole("dialog").getByRole("button", { name: /Tomorrow/ }).waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toContain("Tomorrow");
    await press("d", "d", "j", "Enter");
    await gone(page.getByRole("dialog"));
    await row("task a").waitFor();
    await press("Enter");
    await panel("task a").getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("menu").waitFor();
    await press("d", "d", "Escape");
    await gone(page.getByRole("menu"));
    // Esc closed the menu only.
    expect(await panel("task a").count()).toBe(1);
  });

  it("finishes one task however long you hold Space", async () => {
    await press("g", "g");
    for (let times = 0; times < 6; times += 1) await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    await gone(row("task a"));
    await expect.poll(cursor).toContain("task b");
    expect(await row("").count()).toBe(2);
  });

  it("answers or skips where you stopped", async () => {
    const question = page.getByRole("textbox", { name: /Where did you stop/ });
    await press("g", "g", "Space");
    await question.waitFor();
    await press("Escape");
    await gone(question);

    await press("Space");
    await question.waitFor();
    await press("g", "q");
    await page.keyboard.type("walls half done");
    // Esc keeps a half-typed answer, and `gq` goes back to it.
    await press("Escape");
    expect(await question.inputValue()).toBe("walls half done");
    await press("g", "q", "Enter");
    await gone(question);
    await expect.poll(cursor).toContain("task c");
    // Past the history, back to the overview.
    await press("v", "v");
    await expect.poll(() => page.getByRole("textbox", { name: "Where I stopped" }).inputValue()).toBe("walls half done");
  });

  it("searches, and closes again", async () => {
    await press("/");
    const highlighted = page.locator("[role=option][data-highlighted]");
    await highlighted.waitFor();
    const top = await highlighted.innerText();
    await press("Control+n");
    await expect.poll(() => highlighted.innerText()).not.toBe(top);
    await press("Control+p");
    await expect.poll(() => highlighted.innerText()).toBe(top);
    await press("Control+k");
    await gone(page.getByRole("dialog"));
    await press("?");
    await page.getByRole("dialog", { name: "Keyboard" }).waitFor();
    await press("Escape");
    await gone(page.getByRole("dialog"));
  });
});

describe("the Inbox from the keyboard", { timeout: 40_000 }, () => {
  it("brings up the next task, not the first", async () => {
    for (const name of ["sort a", "sort b", "sort c", "sort d"]) {
      await press("Control+Shift+Space");
      await page.getByLabel("What do you want to remember?").fill(name);
      await press("Enter");
      await gone(page.getByRole("dialog"));
    }
    await press("g", "i");
    const items = page.locator("[data-pick]");
    const current = page.locator("[data-pick][aria-current=true]");
    await expect.poll(() => items.count()).toBe(4);
    const names = await items.allInnerTexts();
    await press("j");
    await expect.poll(() => current.innerText()).toBe(names[1]);
    await press("d", "d");
    await expect.poll(() => current.innerText()).toBe(names[2]);
    // Hidden until later, so it's out of the way as well.
    await press("s");
    await page.getByRole("dialog").waitFor();
    await press("1");
    await gone(page.getByRole("dialog"));
    await expect.poll(() => current.innerText()).toBe(names[3]);
    await press("1");
    await page.getByRole("region", { name: "Notifications" }).getByText("Moved to Cave game").waitFor();
    await expect.poll(() => current.innerText()).toBe(names[0]);
  });
});

describe("the sidebar", { timeout: 40_000 }, () => {
  const link = () => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Cave game" });
  const hasRing = () => link().evaluate((element) => element.matches(":focus-visible"));

  it("shows no focus ring on what you clicked, also after you press a key", async () => {
    await page.goto(`${base}/`);
    await link().click();
    await heading("Cave game");
    await press("x");
    expect(await hasRing()).toBe(false);
  });

  it("shows the whole focus ring when you come with Tab", async () => {
    await page.getByRole("button", { name: "Add a project" }).focus();
    await press("Tab");
    expect(await hasRing()).toBe(true);
    const room = await link().evaluate((element) => element.getBoundingClientRect().top - (element.parentElement?.getBoundingClientRect().top ?? 0));
    expect(room).toBeGreaterThanOrEqual(2);
    await press("Enter");
    expect(await hasRing()).toBe(true);
  });
});

it("never threw an error in the browser", () => {
  expect(problems).toEqual([]);
});
