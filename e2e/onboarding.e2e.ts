/** The first start of the built hub, in a real Chrome. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-onboarding-"));
const problems: Array<string> = [];
let fresh: RunningHub;
let other: RunningHub;
let browser: Browser;
let page: Page;

const heading = (name: string) => page.getByRole("heading", { level: 1, name });
const choose = (name: string) => page.getByRole("button", { name }).click();

beforeAll(async () => {
  fresh = await serveHub(join(root, "fresh"), 0, { isNew: true });
  other = await serveHub(join(root, "other"));
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${fresh.base}/#key=${encodeURIComponent(fresh.key)}`);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await Promise.all([fresh?.stop(), other?.stop()]);
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("the first start", { timeout: 40_000 }, () => {
  it("shows how to set up Cloudflare, with a key that is ready to use", async () => {
    await heading("Where should your hub be?").waitFor();
    await choose("Set up a new one on Cloudflare");
    await page.getByText("pnpm cloud:deploy").waitFor();
    expect(await page.getByLabel("Key", { exact: true }).inputValue()).toMatch(/^[\w-]{43}$/);
    await choose("Back");
  });

  it("closes the hub to other devices again when you choose something else", async () => {
    await choose("Host it here for my other devices");
    await choose("Let my devices in");
    await page.getByRole("button", { name: "Continue" }).waitFor();
    await choose("Back");
    await heading("Where should your hub be?").waitFor();
  });

  it("connects to a hub you already have", async () => {
    await choose("Connect to a hub I already have");
    await page.getByLabel("Address").fill(other.base);
    await page.getByLabel("Key", { exact: true }).fill("not the key");
    await choose("Connect");
    await page.getByRole("alert").getByText("The cloud didn't accept this key.").waitFor();
    await page.getByLabel("Key", { exact: true }).fill(other.key);
    await choose("Connect");
    // Only a computer that can start it at login asks about that. The test must not turn it on there.
    const background = heading("Keep the hub running in the background?");
    await background.or(heading("Today")).waitFor();
    if (await background.isVisible()) await choose("Not now");
    await heading("Today").waitFor();
  });

  it("doesn't ask again, and Settings shows what you chose", async () => {
    await page.reload();
    await heading("Today").waitFor();
    await page.goto(`${fresh.base}/settings`);
    await page.getByText("Up to date").waitFor();
    expect(await page.getByRole("switch", { name: "Let my other devices in" }).isChecked()).toBe(false);
    expect(problems).toEqual([]);
  });
});
