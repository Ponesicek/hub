/** Puts the built hub on a stand-in for Cloudflare that runs the real worker, from a real Chrome. */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { DOMAIN_TOKEN, playCloudflare, TOKEN } from "./cloudflare.ts";
import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-cloudflare-"));
const data = join(root, "data");
const problems: Array<string> = [];
let cloudflare: Awaited<ReturnType<typeof playCloudflare>>;
let hub: RunningHub;
let browser: Browser;
let page: Page;

const heading = (name: string) => page.getByRole("heading", { level: 1, name });
const choose = (name: string) => page.getByRole("button", { name, exact: true }).click();
const saved = () => JSON.parse(readFileSync(join(data, "cloudflare.json"), "utf8")) as { token: string; url: string; key: string };
const start = () => serveHub(data, hub?.port ?? 0, { isNew: true, env: { HUB_CLOUDFLARE_STAND_IN: cloudflare.origin } });
const uploads = () => cloudflare.log.filter((line) => line === "PUT /accounts/acc/workers/scripts/hub").length;
/** Asks the hub on Cloudflare itself. */
const online = (path: string, init: RequestInit = {}, headers: Record<string, string> = {}) =>
  fetch(cloudflare.origin + path, { ...init, headers: { authorization: `Bearer ${saved().key}`, "content-type": "application/json", ...headers } });
const call = async (tag: string, payload: unknown = null) => {
  const response = await online("/api/rpc", { method: "POST", body: JSON.stringify([{ _tag: "Request", id: "1", tag, payload, headers: [] }]) });
  return JSON.stringify(await response.json());
};

beforeAll(async () => {
  cloudflare = await playCloudflare(join(root, "cloudflare"));
  hub = await start();
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${hub.base}/#key=${encodeURIComponent(hub.key)}`);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await hub?.stop();
  await cloudflare?.stop();
  rmSync(root, { recursive: true, force: true });
});

// Each step continues where the one before it stopped.
describe("a hub on Cloudflare", { timeout: 40_000 }, () => {
  it("says when the token isn't right, and saves nothing", async () => {
    await page.getByRole("button", { name: "Set up a new one on Cloudflare" }).click();
    expect(await page.getByRole("link", { name: "Open Cloudflare" }).getAttribute("href")).toContain("workers_scripts");
    await page.getByLabel("Token").fill("nonsense");
    await choose("Put my hub online");
    await page.getByRole("alert").getByText("Cloudflare didn't accept this token.").waitFor();
    expect(existsSync(join(data, "cloudflare.json"))).toBe(false);
  });

  it("puts the hub online with only a token, and connects to it", async () => {
    cloudflare.accounts.push({ id: "other", name: "Somebody else's" });
    await page.getByLabel("Token").fill(TOKEN);
    await choose("Put my hub online");
    await choose("My account");
    cloudflare.accounts.pop();
    await heading("Your hub is online").waitFor({ timeout: 20_000 });
    await page.getByText(cloudflare.origin).waitFor();
    expect(cloudflare.log).toContain("PUT /accounts/acc/workers/subdomain");
    expect(statSync(join(data, "cloudflare.json")).mode & 0o777).toBe(0o600);
    expect((await fetch(cloudflare.origin)).headers.get("content-type")).toContain("text/html");
    expect((await fetch(`${cloudflare.origin}/api/whoami`)).status).toBe(401);
    expect((await online("/api/whoami")).status).toBeLessThan(300);

    await choose("Continue");
    const background = heading("Keep the hub running in the background?");
    await background.or(heading("Today")).waitFor();
    if (await background.isVisible()) await choose("Not now");
    await heading("Today").waitFor();
  });

  it("syncs with it, and keeps pictures there without a bucket", async () => {
    await page.keyboard.press("c");
    await page.getByLabel("What do you want to remember?").fill("from the computer");
    await page.keyboard.press("Enter");
    await expect.poll(() => call("Pull", { since: 0, withHistory: false })).toContain("rom the computer");
    // Bigger than one row may be, so it's kept in parts.
    const picture = new Uint8Array(3_000_000).fill(7);
    picture.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", picture)).toString("hex");
    expect((await online(`/api/files/${hash}`, { method: "PUT", body: picture })).status).toBe(204);
    expect(Buffer.from(await (await online(`/api/files/${hash}`)).arrayBuffer()).equals(picture)).toBe(true);
    expect(await call("BackUpNow")).toContain("Success");
    expect(await call("ListBackups")).toContain(".json.gz");
  });

  it("answers agents there", async () => {
    const ask = (method: string, params: unknown, headers: Record<string, string> = {}) =>
      online("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }, { accept: "application/json, text/event-stream", ...headers });
    expect((await fetch(`${cloudflare.origin}/mcp`, { method: "POST", body: "{}" })).status).toBe(401);
    // A client has to find the way in by itself, and must not get the web page for an answer.
    const metadata = (await (await fetch(`${cloudflare.origin}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string };
    expect(metadata.resource).toBe(`${cloudflare.origin}/mcp`);
    expect((await fetch(`${cloudflare.origin}/.well-known/openid-configuration`)).status).toBe(404);
    const hello = await ask("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const session = { "mcp-session-id": hello.headers.get("mcp-session-id") ?? "", "mcp-protocol-version": "2025-11-25" };
    const answer = await ask("tools/call", { name: "create_task", arguments: { title: "From an agent" } }, session);
    expect(await answer.text()).toContain("From an agent");
    expect(await call("Pull", { since: 0, withHistory: false })).toContain("From an agent");
  });

  it("has the frame for HTML documents there too", async () => {
    const frame = await fetch(`${cloudflare.origin}/page.html`);
    expect(await frame.text()).toContain("default-src 'none'; script-src 'unsafe-inline'");
  });

  it("puts it there again without losing the key or the data", async () => {
    await page.goto(`${hub.base}/settings`);
    await page.getByText("This computer puts new versions there by itself.").waitFor();
    const before = uploads();
    await choose("Put it there again");
    await page.getByText("It’s on Cloudflare").first().waitFor({ timeout: 20_000 });
    expect(uploads()).toBe(before + 1);
    expect(await call("Pull", { since: 0, withHistory: false })).toContain("rom the computer");
  });

  it("moves to a domain of yours, and asks for a token that can do that", async () => {
    const own = `http://hub.localhost:${new URL(cloudflare.origin).port}`;
    await page.getByText("Find the hub at a name like hub.example.com.").waitFor();
    await choose("Use a domain");
    await page.getByLabel("Token").fill(TOKEN);
    await choose("Use this token");
    await page.getByRole("alert").getByText("This token sees no domain.").waitFor();
    await page.getByLabel("Token").fill(DOMAIN_TOKEN);
    await choose("Use this token");
    await page.getByRole("dialog").getByLabel("Name").fill("taken");
    await choose("Use this name");
    await page.getByRole("alert").getByText("already has externally managed DNS records").waitFor();
    await page.getByRole("dialog").getByLabel("Name").fill("Hub");
    await choose("Use this name");
    await page.getByText("Your hub has a new address").first().waitFor({ timeout: 15_000 });
    await page.getByText(`They ask for the address, ${own}`).waitFor();
    await page.getByText(`${own}/mcp`).waitFor();
    await page.reload();
    await page.getByText(`${own}/mcp`).waitFor();
    // What the computer syncs through, and the address that always works.
    expect(saved()).toMatchObject({ token: DOMAIN_TOKEN, url: cloudflare.origin });
    expect(await call("ServerInfo")).toContain(`"address":"${own}","fallback":"${cloudflare.origin}"`);

    // Cloudflare loses the name. Everything goes on through the other address, and Settings says why.
    const lost = [...cloudflare.domains];
    cloudflare.domains.clear();
    await hub.stop();
    hub = await start();
    await page.reload();
    await page.getByText("doesn’t lead to your hub now").waitFor({ timeout: 15_000 });
    await page.getByText("Up to date", { exact: true }).waitFor();
    for (const [id, domain] of lost) cloudflare.domains.set(id, domain);
    await hub.stop();
    hub = await start();
    await page.reload();
    await page.getByText("Your computers, phones and agents find the hub there.").waitFor({ timeout: 15_000 });
  });

  it("shares a document with someone who isn't signed in", async () => {
    await page.goto(`${hub.base}/documents`);
    await page.getByRole("heading", { level: 1, name: "Documents" }).waitFor();
    await page.keyboard.press("n");
    await page.getByLabel("Document name").fill("For a friend");
    const text = page.getByRole("textbox", { name: "Document", exact: true });
    await text.click();
    await page.keyboard.type("Have a look at this.");
    await expect.poll(() => call("Pull", { since: 0, withHistory: false }), { timeout: 15_000 }).toContain("Have a look at this.");
    await page.getByRole("button", { name: "Document options" }).click();
    await page.getByRole("menuitem", { name: "Share" }).click();
    await choose("Make a link");
    const link = await page.getByRole("link", { name: /\/s\// }).getAttribute("href");
    expect(link).toMatch(/^http:\/\/hub\.localhost:\d+\/s\/[0-9a-z]{32}$/);
    const friend = await (await browser.newContext()).newPage();
    await friend.goto(link ?? "");
    await friend.getByRole("heading", { name: "For a friend" }).waitFor();
    await friend.getByText("Have a look at this.").waitFor();
    await choose("Turn the link off");
    await page.getByRole("button", { name: "Make a link" }).waitFor();
    await friend.reload();
    await friend.getByRole("heading", { name: "This link doesn’t work any more" }).waitFor();
    await friend.context().close();
    await page.goto(`${hub.base}/settings`);
    await page.getByText("Nothing is shared").waitFor();
  });

  it("goes back to its first address when you don't want the domain any more", async () => {
    cloudflare.trouble.detaching = true;
    await choose("Stop using it");
    await page.getByText("Your devices don't use it any more, but Cloudflare still has it").first().waitFor();
    await page.getByText("Find the hub at a name like hub.example.com.").waitFor({ timeout: 15_000 });
    await page.getByText(`They ask for the address, ${cloudflare.origin}`).waitFor();
    await page.getByText(`${cloudflare.origin}/mcp`).waitFor();
    expect(cloudflare.domains.size).toBe(1);
    // It remembers that, also when it closes in between.
    cloudflare.trouble.detaching = false;
    await hub.stop();
    hub = await start();
    await expect.poll(() => cloudflare.domains.size, { timeout: 15_000 }).toBe(0);
    await page.reload();
    await page.getByText("Find the hub at a name like hub.example.com.").waitFor({ timeout: 15_000 });
  });

  it("signs out everyone else there, from the computer and from a phone", async () => {
    const openOnline = async (key: string) => {
      const opened = await (await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" })).newPage();
      opened.setDefaultTimeout(8000);
      await opened.goto(`${cloudflare.origin}/#key=${encodeURIComponent(key)}`);
      await opened.getByRole("heading", { level: 1, name: "Today" }).waitFor();
      return opened;
    };
    const first = saved().key;
    const lost = await openOnline(first);
    await choose("Rotate key");
    await choose("Sign them out");
    await page.getByRole("heading", { name: "Every other device is signed out" }).waitFor();
    await page.getByRole("dialog").getByText(cloudflare.origin).waitFor();
    await choose("Done");
    expect(saved().key).not.toBe(first);
    expect((await fetch(`${cloudflare.origin}/api/whoami`, { headers: { authorization: `Bearer ${first}` } })).status).toBe(401);
    expect(await call("Pull", { since: 0, withHistory: false })).toContain("rom the computer");
    await lost.reload();
    await lost.getByLabel("Key").waitFor();
    await lost.context().close();

    // The hub there can't show its key, so the phone that makes a new one has to.
    const phone = await openOnline(saved().key);
    await phone.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await phone.goto(`${cloudflare.origin}/settings`);
    await phone.getByRole("button", { name: "Rotate key" }).click();
    await phone.getByRole("button", { name: "Sign them out" }).click();
    await phone.getByText("the hub won’t show it later").waitFor();
    await phone.getByRole("button", { name: "Copy key" }).click();
    await phone.getByRole("button", { name: "Copied" }).waitFor();
    const key = await phone.evaluate(() => navigator.clipboard.readText());
    await phone.reload();
    await phone.getByRole("button", { name: "Rotate key" }).waitFor();
    await phone.context().close();

    // The computer finds out on its next round, and keeps its token for Cloudflare meanwhile.
    await hub.stop();
    hub = await start();
    await page.reload();
    await choose("Enter the new key");
    await page.getByLabel("Key", { exact: true }).fill(first);
    await choose("Connect");
    await page.getByRole("alert").getByText("Your hub didn't accept this key.").waitFor();
    await page.getByLabel("Key", { exact: true }).fill(key);
    await choose("Connect");
    await page.getByText("Up to date", { exact: true }).waitFor();
    expect(saved()).toMatchObject({ key, url: cloudflare.origin });
    await page.getByText("This computer puts new versions there by itself.").waitFor();
  });

  // The worker there is this one under an old number. A real 0.3.4 was tried by hand.
  it("puts a new version there by itself after an update", async () => {
    await cloudflare.pretendVersion("0.0.1");
    expect(await call("ServerInfo")).toContain('"0.0.1"');
    const before = uploads();
    await hub.stop();
    hub = await start();
    await expect.poll(() => call("ServerInfo"), { timeout: 20_000 }).not.toContain('"0.0.1"');
    expect(uploads()).toBe(before + 1);
    expect(await call("Pull", { since: 0, withHistory: false })).toContain("rom the computer");
  });

  it("says so when it can't, and goes on once it has a new token", async () => {
    await hub.stop();
    writeFileSync(join(data, "cloudflare.json"), JSON.stringify({ ...saved(), token: "taken back" }));
    await cloudflare.pretendVersion("0.0.1");
    hub = await start();
    await page.goto(`${hub.base}/settings`);
    await page.getByText(/Couldn't put version .* on Cloudflare/).waitFor({ timeout: 15_000 });
    await choose("New token");
    await page.getByLabel("Token").fill(TOKEN);
    await choose("Save the token");
    await expect.poll(() => call("ServerInfo"), { timeout: 20_000 }).not.toContain('"0.0.1"');
    await expect.poll(() => saved().token).toBe(TOKEN);
  });

  it("never replaces a newer version", async () => {
    await cloudflare.pretendVersion("99.0.0");
    const before = uploads();
    await page.reload();
    await choose("Put it there again");
    await page.getByText("The hub on Cloudflare is newer.").first().waitFor();
    expect(uploads()).toBe(before);
  });

  it("forgets the token when you disconnect, and doesn't make a second hub", async () => {
    await choose("Disconnect");
    await page.getByText("A new hub on Cloudflare").waitFor();
    expect(existsSync(join(data, "cloudflare.json"))).toBe(false);
    await choose("Set it up");
    await page.getByLabel("Token").fill(TOKEN);
    await choose("Put my hub online");
    await page.getByRole("alert").getByText("This account already has a hub").waitFor();
    expect(problems).toEqual([]);
  });
});
