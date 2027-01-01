/** Documents and project pages in the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-documents-"));
const problems: Array<string> = [];
let server: RunningHub;
let browser: Browser;
let page: Page;

const openHub = async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block", acceptDownloads: true });
  const opened = await context.newPage();
  opened.setDefaultTimeout(8000);
  opened.on("pageerror", (error) => problems.push(error.message));
  await opened.goto(`${server.base}/#key=${encodeURIComponent(server.key)}`);
  await opened.getByRole("heading", { level: 1 }).waitFor();
  return opened;
};

const editor = (on = page) => on.getByRole("textbox", { name: "Document", exact: true });
/** Plate wraps text in elements without a box, which Playwright counts as hidden. So this reads it. */
const shows = (text: string, on = page) => expect.poll(() => editor(on).innerText()).toContain(text);
const row = (name: string, on = page) => on.locator("main [data-row]").filter({ hasText: name });
const side = (name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name });
const menu = async (item: string) => {
  await page.getByRole("button", { name: "Document options" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

/** What is saved, as someone else would read it. */
const markdown = async (): Promise<string> => {
  await menu("Edit as Markdown");
  const text = await page.locator(".cm-content").evaluate((element) => [...element.querySelectorAll(".cm-line")].map((line) => line.textContent).join("\n"));
  await menu("Edit as a page");
  await editor().waitFor();
  return text;
};

beforeAll(async () => {
  server = await serveHub(join(root, "data"));
  browser = await chromium.launch({ channel: "chrome" });
  page = await openHub();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("documents and project pages", { timeout: 40_000 }, () => {
  it("writes a document outside any project", async () => {
    await side("Documents").click();
    await page.keyboard.press("n");
    await page.keyboard.type("Reading list");
    await page.keyboard.press("Enter");
    await expect.poll(() => editor().evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.type("## Books\n- one\ntwo with **bold**");
    await shows("bold");
    expect(await markdown()).toContain("## Books\n\n- one\n- two with **bold**");
  });

  it("makes a page inside it, which links back", async () => {
    await editor().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/new page");
    await page.getByRole("option", { name: /New page/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Decision" }).waitFor();
    await page.getByLabel("Document name").fill("Cave books");
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: "Linked from" }).getByRole("link", { name: "Reading list" }).click();
    await page.getByText("Pages inside").waitFor();
    await editor().getByRole("link", { name: "Cave books" }).click();
    await page.getByRole("heading", { level: 1, name: "Cave books" }).waitFor();
  });

  it("starts from a template and moves into a project", async () => {
    await page.getByRole("button", { name: "Decision" }).click();
    await shows("Why this one");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Add", exact: true }).waitFor();
    await side("Projects").click();
    await page.getByRole("button", { name: "New project" }).first().click();
    await page.getByLabel("Name").fill("Cave game");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { name: "Cave game" }).waitFor();
    await side("Documents").click();
    await row("Reading list").click();
    await menu("Move to…");
    await page.getByRole("combobox").fill("cave game");
    await page.keyboard.press("Enter");
    await side("Cave game").click();
    // Its page came along.
    await row("Cave books").waitFor();
  });

  it("opens a project on its overview, with a page of its own and links", async () => {
    const home = page.getByRole("textbox", { name: "About this project" });
    await home.click();
    await page.keyboard.type("Everything is in [[read");
    await page.getByRole("option", { name: /Reading list/ }).click();
    await home.getByRole("link", { name: "Reading list" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.getByRole("textbox", { name: "Address", exact: true }).fill("example.com/sounds");
    await page.getByRole("textbox", { name: /^Name/ }).fill("Sounds");
    await page.getByRole("button", { name: "Add", exact: true }).last().click();
    expect(await page.getByRole("link", { name: "Sounds" }).getAttribute("href")).toBe("https://example.com/sounds");
    await page.keyboard.press("v");
    await page.getByLabel("New task").waitFor();
    expect(page.url()).toMatch(/\/tasks$/);
    await page.keyboard.press("v");
    await page.getByText("Nothing yet").waitFor();
    await page.keyboard.press("v");
    await home.getByRole("link", { name: "Reading list" }).waitFor();
  });

  it("keeps a task’s line a task while you write after it", async () => {
    await row("Reading list").click();
    await editor().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Buy the first one");
    await page.keyboard.press("Control+Enter");
    await shows("Next");
    await page.keyboard.press("End");
    await page.keyboard.type(" today");
    expect(await markdown()).toMatch(/Buy the first one today\s*Next/);
    await page.getByRole("checkbox", { name: /Buy the first one today/ }).click();
    await page.getByRole("checkbox", { name: /Buy the first one today/, checked: true }).waitFor();
    await page.getByRole("button", { name: "Skip" }).click();
  });

  it("gives a task a document", async () => {
    await side("Cave game").click();
    await page.getByLabel("Project name").waitFor();
    await page.keyboard.press("o");
    // The keyboard has to be in the line at once, or what you type would act on the page.
    await page.keyboard.type("Read it\n");
    await page.keyboard.press("Escape");
    await row("Read it").click();
    const panel = page.getByRole("complementary", { name: "Task: Read it" });
    await panel.getByRole("button", { name: "Add a document" }).click();
    await page.getByRole("combobox").fill("cave books");
    await page.keyboard.press("Enter");
    await panel.getByRole("link", { name: "Cave books" }).click();
    await page.getByRole("region", { name: "Linked from" }).getByRole("button", { name: "Read it" }).waitFor();
  });

  it("shows on another device what you write, and keeps both when they differ", async () => {
    const other = await openHub();
    await other.goto(page.url().replace(/\?.*/, ""));
    await editor(other).waitFor();
    await editor().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("Written here");
    await shows("Written here", other);
    await other.context().setOffline(true);
    await editor(other).click();
    await other.keyboard.press("Control+End");
    await other.keyboard.type(" and there");
    await page.keyboard.type(" and here");
    await page.waitForTimeout(1500);
    await other.context().setOffline(false);
    await page.getByText("This was edited in two places").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Keep both" }).click();
    await shows("and there");
    await other.context().close();
  });

  it("puts a document in the bin with its pages, and brings both back", async () => {
    await side("Documents").click();
    await page.getByRole("button", { name: "Options for Reading list" }).click();
    await page.getByRole("menuitem", { name: "Delete with its pages" }).click();
    await row("Cave books").waitFor({ state: "detached" });
    await page.goto(`${server.base}/bin`);
    await page.getByRole("listitem").filter({ hasText: "Reading list" }).getByRole("button", { name: "Restore" }).click();
    await side("Documents").click();
    await row("Cave books").waitFor();
  });

  it("still opens addresses from when documents were notes", async () => {
    await row("Cave books").click();
    const id = page.url().split("/documents/")[1];
    await page.goto(`${server.base}/projects/any/notes/${id}`);
    await page.getByRole("heading", { level: 1, name: "Cave books" }).waitFor();
    expect(page.url()).toContain(`/documents/${id}`);
  });

  it("shows a page that an agent wrote in HTML, and keeps it away from the hub", async () => {
    const ask = async (method: string, params: unknown, headers: Record<string, string> = {}) =>
      fetch(`${server.base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${server.key}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    const hello = await ask("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const session = { "mcp-session-id": hello.headers.get("mcp-session-id") ?? "", "mcp-protocol-version": "2025-11-25" };
    const text = `<!doctype html><html><head><title>Map</title></head><body><button onclick="this.textContent='Pressed'">Press</button>
      <a href="https://example.com/caves">Out</a><p id="found"></p><script>
      const attempt = async (name, run) => { let got = "refused"; try { got = String(await run()); } catch {} found.textContent += name + ":" + got + " "; };
      (async () => {
        await attempt("origin", () => origin);
        await attempt("storage", () => localStorage.length);
        await attempt("hub", () => parent.document.title);
        await attempt("api", async () => (await fetch("/api/whoami")).status);
        await attempt("picture", () => new Promise((yes, no) => { const image = new Image(); image.onload = () => yes("loaded"); image.onerror = no; image.src = "/icon.svg"; }));
        await attempt("mode", () => document.compatMode);
        parent.postMessage({ open: "https://example.com/unasked" }, "*");
        found.textContent += "end";
      })();
    </script></body></html>`;
    const made = await ask("tools/call", { name: "create_document", arguments: { title: "Cave map", format: "html", text } }, session);
    expect(await made.text()).toContain("Cave map");

    const opened: Array<string> = [];
    await page.context().route("https://example.com/**", (route) => { opened.push(route.request().url()); return route.fulfill({ body: "outside" }); });
    await side("Documents").click();
    await row("Cave map").click();
    const inside = page.frameLocator('iframe[title="Cave map"]');
    await expect.poll(() => inside.locator("#found").textContent()).toBe("origin:null storage:refused hub:refused api:refused picture:refused mode:CSS1Compat end");
    await inside.getByRole("button").click();
    await inside.getByRole("button", { name: "Pressed" }).waitFor();
    // Escape gives the keyboard back to the hub.
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const [outside] = await Promise.all([page.waitForEvent("popup"), inside.getByRole("link", { name: "Out" }).click()]);
    await outside.waitForURL("https://example.com/caves");
    await outside.close();
    expect(opened).toEqual(["https://example.com/caves"]);
    // Opened by itself, where it would be at the hub's own address, the frame takes no page.
    await page.goto(`${server.base}/page.html`);
    await page.evaluate(() => window.postMessage("<h1>Taken</h1>", "*"));
    await page.waitForTimeout(300);
    expect(await page.locator("h1").count()).toBe(0);
    await page.goBack();
  });

  it("edits that page, and starts another one from HTML", async () => {
    await page.getByRole("button", { name: "Edit the HTML" }).click();
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("<h1>A smaller map</h1>");
    await page.getByRole("button", { name: "Show the page" }).click();
    await page.frameLocator("iframe").getByRole("heading", { name: "A smaller map" }).waitFor();
    await page.getByRole("button", { name: "Document options" }).click();
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download as HTML" }).click()]);
    expect(file.suggestedFilename()).toBe("Cave map.html");
    await side("Documents").click();
    await page.keyboard.press("n");
    await page.keyboard.type("By hand");
    await page.getByRole("button", { name: "HTML", exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.activeElement?.className)).toContain("cm-content");
    await page.keyboard.type("<p>Typed</p>");
    await page.getByRole("button", { name: "Show the page" }).click();
    await page.frameLocator("iframe").getByText("Typed", { exact: true }).waitFor();
  });

  it("never threw an error in the browser", () => {
    expect(problems).toEqual([]);
  });
});
