/** Uses the built hub the way a person does, in a real Chrome. Run `pnpm e2e` after `pnpm build`. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  db.push({ threadId, link: "https://app.t3.codes/threads/x/" + threadId, message: fs.readFileSync(0, "utf8"), args: process.argv.slice(7), pullRequests: [] });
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

const ghFile = join(root, "gh.json");
/** GitHub's program, before the real one in the PATH. */
const fakeGh = `#!${process.execPath}
const states = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(ghFile)}, "utf8"));
const state = process.argv[2] === "api" ? "me" : states[process.argv[4]];
if (state === undefined) process.exit(1);
console.log(state);
`;

const startServer = async () => {
  // Once open, pages expect the server to come back on the same port.
  server = await serveHub(data, server?.port, { env: { PATH: `${join(root, "bin")}:${process.env["PATH"] ?? ""}` } });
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
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/gh"), fakeGh, { mode: 0o755 });
  writeFileSync(ghFile, "{}");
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

  it("gives a task a worktree with Shift, a full send with Ctrl, and both with both", async () => {
    const given = () => (JSON.parse(readFileSync(t3File, "utf8")) as Array<{ message: string; args: Array<string> }>).at(-1)!;
    await openTab("Tasks");
    for (const [key, name, isWorktree, isFullSend] of [
      ["Shift+A", "Moss", true, false],
      ["Control+a", "Fern", false, true],
      ["Alt+Shift+A", "Lichen", true, true],
      ["Control+Shift+A", "Liverwort", true, true],
    ] as const) {
      await page.keyboard.press("c");
      const line = page.getByLabel("What do you want to remember?");
      await line.fill(`${name} #cave`);
      // In a text field it still selects the text.
      await page.keyboard.press("Control+a");
      expect(await line.evaluate((field: HTMLInputElement) => (field.selectionEnd ?? 0) - (field.selectionStart ?? 0))).toBe(`${name} #cave`.length);
      await page.keyboard.press("Enter");
      await row(name).focus();
      await page.keyboard.press(key);
      await row(name).getByRole("link", { name: "Thread" }).waitFor();
      expect(given().message.split("\n")[0]).toBe(name);
      expect(given().args.includes("--worktree")).toBe(isWorktree);
      expect(given().message.includes("Full send")).toBe(isFullSend);
      await row(name).focus();
      await page.keyboard.press("Space");
      await row(name).waitFor({ state: "detached" });
    }
  });

  it("sends a quick prompt to T3 Code without making a task", async () => {
    const threads = () => JSON.parse(readFileSync(t3File, "utf8")) as Array<{ message: string }>;
    const before = threads().length;
    const field = page.getByLabel("What should T3 Code do?");
    const dialog = page.getByRole("dialog");
    await openTab("Tasks");
    const rows = await row("").count();
    // On a project's page it goes to that project.
    await page.keyboard.press("q");
    await dialog.getByRole("button", { name: "Project: Cave game" }).waitFor();
    await page.keyboard.type("Merge all open PRs");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("but not #42");
    // Closing keeps the text.
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press("q");
    expect(await field.inputValue()).toBe("Merge all open PRs\nbut not #42");
    await page.keyboard.press("Enter");
    await toast("Sent to T3 Code in Cave game").waitFor();
    await dialog.waitFor({ state: "hidden" });
    expect(threads().slice(before).map((thread) => thread.message)).toEqual(["Merge all open PRs\nbut not #42"]);
    expect(await row("").count()).toBe(rows);

    // Elsewhere it asks, and sends nothing until you've chosen.
    await go("Settings");
    await page.keyboard.press("q");
    expect(await field.inputValue()).toBe("");
    await page.keyboard.type("Release it");
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Cave game" }).waitFor();
    await page.keyboard.type("ca");
    await page.keyboard.press("Tab");
    await dialog.getByRole("button", { name: "Project: Cave game" }).waitFor();
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    expect(threads().slice(before + 1).map((thread) => thread.message)).toEqual(["Release it"]);
    await page.getByRole("link", { name: "Cave game" }).click();
  });

  it("asks for a full stop instead when Settings say so", async () => {
    await go("Settings");
    const choice = page.getByRole("radiogroup", { name: "How far an agent goes on its own" });
    expect(await choice.getByRole("radio", { name: "Full send" }).isChecked()).toBe(true);
    await page.getByText("Full send with T3 Code").waitFor();
    await choice.getByText("Full stop").click();
    await page.getByText("Full stop with T3 Code").waitFor();
    await page.getByRole("link", { name: "Cave game" }).click();
    await openTab("Tasks");
    await page.keyboard.press("c");
    await page.getByLabel("What do you want to remember?").fill("Reed #cave");
    await page.keyboard.press("Enter");
    await row("Reed").click({ button: "right" });
    await page.getByRole("menuitem", { name: /Full stop in a worktree/ }).waitFor();
    await page.keyboard.press("Escape");
    await row("Reed").focus();
    await page.keyboard.press("Control+a");
    await toast("Full stop: given to T3 Code").waitFor();
    await row("Reed").getByRole("link", { name: "Thread" }).waitFor();
    const message = (JSON.parse(readFileSync(t3File, "utf8")) as Array<{ message: string }>).at(-1)!.message;
    expect(message).toContain("Full stop: ");
    expect(message).not.toContain("Full send");
    await row("Reed").focus();
    await page.keyboard.press("Space");
    await row("Reed").waitFor({ state: "detached" });
  });

  it("follows a pull request that you link yourself", async () => {
    await openTab("Tasks");
    await page.keyboard.press("c");
    await page.getByLabel("What do you want to remember?").fill("Owls #cave");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const url = "https://github.com/me/cave/pull/7";
    writeFileSync(ghFile, JSON.stringify({ [url]: "OPEN" }));
    const link = async (address: string) => {
      await row("Owls").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Link a pull request" }).click();
      await page.getByLabel("Address on GitHub").fill(address);
      await page.keyboard.press("Enter");
    };
    await link("https://github.com/me/cave/issues/7");
    await toast("isn’t the address of a pull request").waitFor();
    await page.getByLabel("Address on GitHub").fill(`${url}/files`);
    await page.keyboard.press("Enter");
    await row("Owls").getByRole("link", { name: "Pull request #7, open" }).waitFor();
    // Dragging the task by its link doesn't open the link.
    const held = await row("Owls").getByRole("link", { name: "Pull request #7, open" }).boundingBox();
    if (held === null) throw new Error("Nothing to drag");
    const opened = page.context().waitForEvent("page", { timeout: 1000 }).then(() => true, () => false);
    await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
    await page.mouse.down();
    await page.mouse.move(held.x + held.width / 2 - 20, held.y + held.height / 2, { steps: 5 });
    await page.mouse.up();
    expect(await opened).toBe(false);
    await page.keyboard.press("Control+z");
    await row("Owls").getByRole("link", { name: "Pull request #7" }).waitFor({ state: "detached" });

    await row("Owls").focus();
    await page.keyboard.press("w");
    writeFileSync(ghFile, JSON.stringify({ [url]: "MERGED" }));
    // It knows this one already, so it would look again in two minutes. After a restart it looks now.
    await link(url);
    await stopServer();
    await startServer();
    await row("Owls").waitFor({ state: "detached", timeout: 15_000 });
    await openTab("History");
    await page.getByText("Owls (#7)").waitFor();
  });

  it("lets an agent in when you say so, and out again", async () => {
    const post = async (path: string, body: string, headers: Record<string, string>) => (await fetch(base + path, { method: "POST", body, headers })).json() as Promise<Record<string, string>>;
    const callback = "http://localhost:9/callback";
    const { client_id: clientId = "" } = await post("/oauth/register", JSON.stringify({ client_name: "Helper", redirect_uris: [callback] }), { "content-type": "application/json" });
    const verifier = "v".repeat(50);
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
    const question = new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s1", resource: `${base}/mcp` });
    // A browser that isn't signed in asks for the key first, and then goes on with the question.
    const context = await browser.newContext({ serviceWorkers: "block" });
    const other = await context.newPage();
    other.setDefaultTimeout(10_000);
    await other.route(`${callback}*`, (route) => route.fulfill({ body: "back" }));
    await other.goto(`${base}/connect?${question}`);
    await other.getByLabel("Key").fill(key);
    await other.getByRole("button", { name: "Open" }).click();
    await other.getByRole("heading", { name: "Let Helper use your hub?" }).waitFor();
    await other.getByText("a program on this computer").waitFor();
    await other.getByRole("button", { name: "Don’t allow" }).click();
    await other.waitForURL(`${callback}*`);
    expect(new URL(other.url()).searchParams.get("error")).toBe("access_denied");

    await other.goto(`${base}/connect?${question}`);
    await other.getByRole("button", { name: "Allow", exact: true }).click();
    await other.waitForURL(`${callback}*`);
    const answer = new URL(other.url()).searchParams;
    await context.close();
    expect(answer.get("state")).toBe("s1");
    const form = new URLSearchParams({ grant_type: "authorization_code", code: answer.get("code") ?? "", code_verifier: verifier, client_id: clientId, redirect_uri: callback });
    const { access_token: token } = await post("/oauth/token", String(form), { "content-type": "application/x-www-form-urlencoded" });
    const status = async (path: string) => (await fetch(base + path, { method: "POST", body: "{}", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" } })).status;
    expect(await status("/mcp")).not.toBe(401);
    expect(await status("/api/rpc")).toBe(401);

    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Remove Helper" }).click();
    await toast("can’t use your hub any more").waitFor();
    expect(await status("/mcp")).toBe(401);
    await go("Cave game");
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

    // The prompt for another agent says where the picture is on this computer.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await expect.poll(async () => {
      await page.keyboard.press("Control+Shift+c");
      await toast("Prompt copied").waitFor();
      return page.evaluate(() => navigator.clipboard.readText());
    }).toContain("Pictures (local files):");
    const [file = ""] = /\/\S+\.png/.exec(await page.evaluate(() => navigator.clipboard.readText())) ?? [];
    expect(readFileSync(file).subarray(1, 4).toString()).toBe("PNG");

    const phone = await openHub({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await go("Projects", phone);
    await phone.getByRole("button", { name: "Cave game", exact: true }).click();
    await openTab("Tasks", phone);
    await row("One", phone).click();
    const picture = phone.getByRole("img", { name: "shot.png" });
    await picture.waitFor();
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

    // And back: what the phone does shows here without a reload.
    await phone.locator("aside").getByRole("button", { name: "Done", exact: true }).click();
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

  it("signs out every other browser with a new key, and stays signed in", async () => {
    const other = await openHub();
    await page.goto(`${base}/settings`);
    await page.getByRole("button", { name: "Rotate key" }).click();
    await page.getByRole("button", { name: "Sign them out" }).click();
    await toast("Every other device is signed out").waitFor();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    // Nobody has to touch it: its connection ends, and it may not come back.
    await other.getByLabel("Key").waitFor();
    await other.getByLabel("Key").fill(key);
    await other.getByRole("button", { name: "Open" }).click();
    await other.getByText("That key isn’t right.").waitFor();

    const before = key;
    ({ accessKey: key } = JSON.parse(readFileSync(join(data, "identity.json"), "utf8")) as { accessKey: string });
    expect(key).not.toBe(before);
    await other.getByLabel("Key").fill(key);
    await other.getByRole("button", { name: "Open" }).click();
    await capture("after the new key");
    await go("Inbox", other);
    await other.getByRole("button", { name: "After the new key" }).waitFor();
    await other.context().close();
    await page.reload();
    await go("Inbox");
    await page.getByRole("button", { name: "After the new key" }).waitFor();
  });

  it("never threw an error in the browser", () => {
    expect(problems).toEqual([]);
  });
});
