/** Uses the built hub the way a person does, in a real Chrome. Run `pnpm e2e` after `pnpm build`. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-e2e-"));
const data = join(root, "data");
const t3File = join(root, "t3.json");

const fakeT3 = `
import fs from "node:fs";
const file = ${JSON.stringify(t3File)};
const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
if (process.argv[3] === "start") {
  const threadId = "thread-" + (db.length + 1);
  db.push({ threadId, link: "https://app.t3.codes/threads/x/" + threadId, message: fs.readFileSync(0, "utf8"), pullRequests: [] });
  fs.writeFileSync(file, JSON.stringify(db));
  console.log(JSON.stringify({ threadId }));
} else console.log(process.argv[2] === "--version" ? "t3 fake" : JSON.stringify(db));
`;

let server: RunningHub;
let base = "";
let browser: Browser;
let page: Page;
let key = "";
const problems: Array<string> = [];

const startServer = async () => {
  // Once open, pages expect the server to come back on the same port.
  server = await serveHub(data, server?.port);
  ({ base, key } = server);
};
const stopServer = () => server.stop();

const openHub = async (options: Parameters<Browser["newContext"]>[0] = {}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block", ...options });
  const opened = await context.newPage();
  opened.setDefaultTimeout(10_000);
  opened.on("pageerror", (error) => problems.push(error.message));
  await opened.goto(`${base}/#key=${encodeURIComponent(key)}`);
  await opened.getByRole("heading", { level: 1 }).waitFor();
  return opened;
};

const row = (name: string, on = page): Locator => on.locator("main [data-row]").filter({ hasText: name });
const capture = async (text: string) => {
  await page.keyboard.press("Control+Shift+Space");
  await page.getByLabel("What do you want to remember?").fill(text);
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
};
/** The message itself. Screen readers get the same text a second time. */
const toast = (text: string) => page.getByRole("region", { name: "Notifications" }).getByText(text);
const go = (name: string, on = page) => on.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).first().click();

const openTab = (name: string, on = page) => on.getByRole("navigation", { name: "Project" }).getByRole("link", { name }).click();

beforeAll(async () => {
  writeFileSync(join(root, "t3.mjs"), fakeT3);
  await startServer();
  browser = await chromium.launch({ channel: "chrome" });
  page = await openHub();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await stopServer();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped, like a day of using the hub.
describe("a day with the hub", { timeout: 90_000 }, () => {
  it("asks a stranger for the key", async () => {
    const stranger = await (await browser.newContext()).newPage();
    await stranger.goto(`${base}/`);
    await stranger.getByLabel("Key").fill("wrong");
    await stranger.getByRole("button", { name: "Open" }).click();
    await stranger.getByText("That key isn’t right.").waitFor();
    await stranger.getByLabel("Key").fill(key);
    await stranger.getByRole("button", { name: "Open" }).click();
    await stranger.getByRole("heading", { name: "Today" }).waitFor();
    await stranger.context().close();
    expect(page.url()).not.toContain("key");
  });

  it("creates a project with a code folder", async () => {
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Name").fill("Cave game");
    await page.getByLabel("Goal").fill("Friends finish it");
    await page.getByLabel("Code folder on this computer").fill("/no/such/folder");
    await page.getByRole("button", { name: "Create" }).click();
    await toast("There's no folder at").waitFor();
    await page.getByLabel("Code folder on this computer").fill("");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { name: "Cave game" }).waitFor();
  });

  it("gives a project a colour of its own", async () => {
    const settings = page.getByRole("dialog", { name: "Project settings" });
    const openSettings = async () => {
      await page.getByRole("button", { name: "Project options" }).click();
      await page.getByRole("menuitem", { name: /settings/i }).click();
      await settings.waitFor();
    };
    const mark = () =>
      page.getByRole("link", { name: "Cave game" }).first().locator("span[style]").evaluate((item) => getComputedStyle(item).backgroundColor);
    const before = await mark();
    await openSettings();
    await settings.getByLabel("Custom colour").fill("#e2694c");
    expect(await settings.getByLabel("coral").isChecked()).toBe(true);
    await settings.getByLabel("Custom colour").fill("#12ab9f");
    await settings.getByLabel("coral").press("Space");
    expect(await settings.getByLabel("coral").isChecked()).toBe(true);
    expect(await settings.getByLabel("Custom colour").inputValue()).toBe("#12ab9f");
    await settings.getByLabel("Custom colour").click();
    expect(await settings.getByLabel("coral").isChecked()).toBe(false);
    await settings.getByRole("button", { name: "Save" }).click();
    await settings.waitFor({ state: "hidden" });
    await expect.poll(mark).toMatch(/^oklch/);
    expect(await mark()).not.toBe(before);

    // Another browser gets it from the server.
    const other = await openHub();
    const theirs = other.getByRole("link", { name: "Cave game" }).first().locator("span[style]");
    expect(await theirs.evaluate((item) => getComputedStyle(item).backgroundColor)).toBe(await mark());
    await other.context().close();
  });

  it("captures tasks and sorts the Inbox with the keyboard", async () => {
    await capture("bats follow the lantern #cave");
    await openTab("Tasks");
    await row("Bats follow the lantern").waitFor();
    await capture("darker walls for the cave");
    await capture("buy milk");
    await go("Inbox");
    await page.getByRole("button", { name: "Darker walls for the cave", exact: false }).first().waitFor();
    await page.keyboard.press("Enter");
    await toast("Moved to Cave game").waitFor();
    await page.getByRole("textbox", { name: "Task name" }).filter({ hasText: "Buy milk" }).waitFor();
    await page.keyboard.press("s");
    await page.getByRole("button", { name: /Tomorrow/ }).click();
    await page.getByText("The rest is hidden until its date.").waitFor();
    await page.getByRole("heading", { name: "Hidden until later" }).waitFor();
  });

  it("keeps a half-typed line for next time", async () => {
    await page.keyboard.press("Control+Shift+Space");
    await page.getByLabel("What do you want to remember?").fill("half a th");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.keyboard.press("Control+Shift+Space");
    expect(await page.getByLabel("What do you want to remember?").inputValue()).toBe("half a th");
    await page.getByLabel("What do you want to remember?").fill("");
    await page.keyboard.press("Escape");
  });

  it("fills Today, swaps when it's full, finishes and undoes", async () => {
    for (const name of ["one", "two"]) await capture(`${name} #cave`);
    await page.getByRole("link", { name: "Cave game" }).click();
    await openTab("Tasks");
    for (const name of ["Bats follow", "Darker walls", "One"]) {
      await row(name).focus();
      await page.keyboard.press("t");
    }
    await row("Two").focus();
    await page.keyboard.press("t");
    await page.getByRole("heading", { name: "Today is full" }).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "One" }).click();
    await go("Today");
    await row("Two").waitFor();
    await row("Two").focus();
    await page.keyboard.press("Space");
    await page.getByText("Where did you stop in Cave game?").waitFor();
    await row("Two").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Skip" }).click();
    await page.keyboard.press("Control+z");
    await row("Two").waitFor();
    await toast("Undone: Two").waitFor();
  });

  it("gives a task to T3 Code and follows its pull request to done", async () => {
    await go("Settings");
    await page.getByLabel("T3 Code command", { exact: true }).fill(`"${process.execPath}" "${join(root, "t3.mjs")}"`);
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await page.getByRole("button", { name: "Test T3 Code" }).click();
    await page.getByText("Found t3 fake").waitFor();
    await go("Today");
    await row("Bats follow").focus();
    await page.keyboard.press("a");
    await page.getByRole("heading", { name: "Where is Cave game's code?" }).waitFor();
    await page.getByLabel("Code folder on this computer").fill(root);
    await page.keyboard.press("Enter");
    const link = row("Bats follow").getByRole("link", { name: "Thread" });
    await link.waitFor();
    expect(await link.getAttribute("href")).toBe("https://app.t3.codes/threads/x/thread-1");
    await page.keyboard.press("Control+z");
    await toast("already started").waitFor();

    const pullRequest = (state: string) => {
      const threads = JSON.parse(readFileSync(t3File, "utf8")) as Array<Record<string, unknown>>;
      expect(threads).toHaveLength(1);
      threads[0]!["pullRequests"] = [{ url: "https://github.com/me/cave/pull/42", repository: "me/cave", number: 42, state }];
      writeFileSync(t3File, JSON.stringify(threads));
    };
    pullRequest("open");
    // The hub looks every 30 seconds; starting it again makes it look now.
    await stopServer();
    await startServer();
    await row("Bats follow").getByRole("link", { name: "Pull request #42, open" }).waitFor({ timeout: 15_000 });
    pullRequest("merged");
    await stopServer();
    await startServer();
    await row("Bats follow").waitFor({ state: "detached", timeout: 15_000 });
    await page.getByRole("link", { name: "Cave game" }).click();
    await openTab("History");
    await page.getByText("Bats follow the lantern (#42)").waitFor();
  });

  it("turns a line of a document into a task that ticks itself", async () => {
    await openTab("Overview");
    await page.getByRole("button", { name: "New document" }).click();
    await page.keyboard.type("Second cave");
    await page.keyboard.press("Enter");
    const editor = page.getByRole("textbox", { name: "Document", exact: true });
    await page.keyboard.type("Wet and cold\n- water sounds");
    await page.keyboard.press("Control+Enter");
    const box = page.getByRole("checkbox", { name: "Done: water sounds" });
    await box.waitFor();
    expect(await editor.innerText()).not.toContain("^");
    await box.click();
    await page.getByRole("checkbox", { name: "Done: water sounds", checked: true }).waitFor();
    await page.getByRole("button", { name: "Skip" }).click();
    await page.getByRole("link", { name: "Cave game" }).first().click();
    await page.locator("main [data-row]").filter({ hasText: "Second cave" }).click();
    await editor.getByText("Wet and cold").waitFor();
  });

  it("opens search results and runs commands", async () => {
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("darker");
    await page.getByRole("option", { name: /Darker walls/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.getByRole("complementary", { name: /Darker walls/ }).waitFor();
    await page.getByLabel("Details").fill("Much darker");
    await page.keyboard.press("Control+Enter");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("pause cave");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Until I start it again" }).click();
    await go("Projects");
    await page.getByRole("heading", { name: "Paused" }).waitFor();
    await page.keyboard.press("Control+z");
    await page.getByRole("heading", { name: "Paused" }).waitFor({ state: "detached" });
  });

  it("attaches a pasted picture and shows it to another device", async () => {
    await page.getByRole("link", { name: "Cave game" }).first().click();
    await openTab("Tasks");
    await row("One").click();
    await page.getByLabel("Details").evaluate((element) => {
      const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "shot.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.getByRole("img", { name: "shot.png" }).waitFor();
    const phone = await openHub({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await go("Projects", phone);
    await phone.getByRole("button", { name: "Cave game", exact: true }).click();
    await openTab("Tasks", phone);
    await row("One", phone).click();
    const picture = phone.getByRole("img", { name: "shot.png" });
    await picture.waitFor();
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

    // And back: what the phone does shows here without a reload.
    await phone.getByRole("button", { name: "Done", exact: true }).click();
    await row("One").waitFor({ state: "detached" });
    await phone.context().close();
  });

  it("keeps working while the server is gone, and catches up", async () => {
    await stopServer();
    await capture("written offline #cave");
    await row("Written offline").waitFor();
    await page.getByText("isn’t running").waitFor({ timeout: 15_000 });
    await page.reload().catch(() => undefined);
    await startServer();
    await page.goto(`${base}/`);
    await page.getByRole("link", { name: "Cave game" }).first().click();
    await openTab("Tasks");
    await row("Written offline").waitFor();
    const other = await openHub();
    await other.getByRole("link", { name: "Cave game" }).first().click();
    await openTab("Tasks", other);
    await row("Written offline", other).waitFor({ timeout: 10_000 });
    await other.context().close();
  });

  it("deletes to the bin and brings back", async () => {
    await row("Written offline").focus();
    await page.keyboard.press("Delete");
    await row("Written offline").waitFor({ state: "detached" });
    await page.goto(`${base}/bin`);
    await page.getByRole("listitem").filter({ hasText: "Written offline" }).getByRole("button", { name: "Restore" }).click();
    await page.getByRole("link", { name: "Cave game" }).first().click();
    await openTab("Tasks");
    await row("Written offline").waitFor();
  });

  it("never threw an error in the browser", () => {
    expect(problems).toEqual([]);
  });
});
