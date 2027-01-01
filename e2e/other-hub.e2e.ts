/** Connecting to a hub with other data, and a browser that still has the old one's. In a real Chrome. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-other-"));
let mine: RunningHub;
let other: RunningHub;
let browser: Browser;
let context: BrowserContext;
let page: Page;

const open = async (hub: RunningHub, path = "/") => {
  const opened = await context.newPage();
  opened.setDefaultTimeout(8000);
  await opened.goto(`${hub.base}${path}#key=${encodeURIComponent(hub.key)}`);
  await opened.getByRole("heading", { level: 1 }).first().waitFor();
  return opened;
};
const add = async (to: Page, title: string) => {
  await to.keyboard.press("c");
  await to.getByLabel("What do you want to remember?").fill(title);
  await to.keyboard.press("Enter");
};

beforeAll(async () => {
  [mine, other] = await Promise.all([serveHub(join(root, "mine")), serveHub(join(root, "other"))]);
  browser = await chromium.launch({ channel: "chrome" });
  context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block", acceptDownloads: true });
  page = await open(mine);
  await add(page, "mine alone");
  const there = await open(other);
  await add(there, "theirs alone");
  await there.goto(`${other.base}/inbox`);
  await there.getByRole("button", { name: "Theirs alone" }).waitFor();
  await there.close();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await Promise.all([mine?.stop(), other?.stop()]);
  rmSync(root, { recursive: true, force: true });
});

describe("another hub", { timeout: 30_000 }, () => {
  it("asks what should happen with the data, and takes the other hub's", async () => {
    // A window that opens sends what closed ones left, so this one is open first.
    await page.goto(`${mine.base}/settings`);
    await page.getByRole("button", { name: "Connect", exact: true }).waitFor();
    // This window hears of nothing, and has something that it never sent.
    const away = await open(mine, "/inbox");
    await away.getByRole("button", { name: "Mine alone" }).waitFor();
    await away.route("**/api/**", (route) => route.abort());
    await add(away, "never sent <b>");
    await away.getByRole("button", { name: "Never sent <b>" }).waitFor();

    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByLabel("Address", { exact: true }).fill(other.base);
    await page.getByLabel("Key", { exact: true }).fill(other.key);
    await page.getByRole("dialog").getByRole("button", { name: "Connect" }).click();
    await page.getByText("That hub has other data than this computer.").waitFor();
    await page.getByRole("button", { name: "Use what’s there" }).click();
    // Nothing is unsent in this window, but starting over would clear what the other one saved.
    await page.getByRole("heading", { name: "Another hub is at this address now" }).waitFor();
    await page.getByText("1 change").waitFor();
    await page.getByRole("button", { name: "Open the hub without them" }).click();
    await page.getByText("Up to date").waitFor();
    await page.goto(`${mine.base}/inbox`);
    await page.getByRole("button", { name: "Theirs alone" }).waitFor();
    expect(await page.getByRole("button", { name: "Mine alone" }).count()).toBe(0);

    await away.unroute("**/api/**");
    await away.getByRole("heading", { name: "Another hub is at this address now" }).waitFor({ timeout: 15_000 });
    const download = away.waitForEvent("download");
    await away.getByRole("button", { name: "Save them as a file" }).click();
    const file = readFileSync(await (await download).path(), "utf8");
    expect(file).toContain("ever sent &#60;b&#62;");
    expect(file).not.toContain("<b>");
    await away.getByRole("button", { name: "Open the hub" }).click();
    await away.getByRole("button", { name: "Theirs alone" }).waitFor();
    expect(await away.getByRole("button", { name: "Never sent <b>" }).count()).toBe(0);

    // A copy from before hubs had an id, which can be of anything.
    await away.route("**/api/**", (route) => route.abort());
    await add(away, "from before");
    await away.getByRole("button", { name: "From before" }).waitFor();
    await Promise.all(context.pages().filter((other) => other !== away).map((other) => other.close()));
    await away.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open("hub");
          request.addEventListener("error", () => reject(new Error("No saved copy")));
          request.addEventListener("success", () => {
            const transaction = request.result.transaction("meta", "readwrite");
            transaction.objectStore("meta").clear();
            transaction.addEventListener("complete", () => resolve());
          });
        }),
    );
    await away.unroute("**/api/**");
    await away.reload();
    await away.getByRole("heading", { name: "Another hub is at this address now" }).waitFor({ timeout: 15_000 });
    await away.getByRole("button", { name: "Open the hub without them" }).click();
    await away.getByRole("button", { name: "Theirs alone" }).waitFor();
    expect(await away.getByRole("button", { name: "From before" }).count()).toBe(0);
  });
});
