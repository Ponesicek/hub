/** Several machines and their home hub, as a phone sees them: in a real Chrome, at the home hub. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import * as Endpoint from "../apps/server/src/Endpoint.ts";
import { makeClock } from "../packages/domain/src/clock.ts";
import * as Rules from "../packages/domain/src/rules.ts";
import { emptyState, stamp } from "../packages/domain/src/state.ts";
import { serveHub, type RunningHub } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "hub-machines-"));
const clock = makeClock("test");
let home: RunningHub;
let pc: RunningHub;
let laptop: RunningHub;
let browser: Browser;
let page: Page;

const call = <A>(hub: RunningHub, tag: string, payload: unknown = null) => Endpoint.call<A>({ port: hub.port }, hub.key, tag, payload);
const deviceId = async (hub: RunningHub) => (await call<{ deviceId: string }>(hub, "ServerInfo")).deviceId;
const act = (hub: RunningHub, changes: Rules.Changes) => call(hub, "Push", { records: stamp(changes, clock, Date.now()) });
const task = async (id: string) => {
  const { records } = await call<{ records: ReadonlyArray<{ id: string; fields: { handoff?: { deviceId: string; status: string } } }> }>(home, "Pull", { since: 0, withHistory: false });
  return records.find((record) => record.id === id)?.fields.handoff;
};

beforeAll(async () => {
  [home, pc, laptop] = await Promise.all([serveHub(join(root, "home")), serveHub(join(root, "pc")), serveHub(join(root, "laptop"))]);
  await act(home, [...Rules.createProject(emptyState, { name: "Cave game", color: "coral" }, Date.now(), "cave"), ...Rules.createTask(emptyState, { title: "Bats", projectId: "cave" }, Date.now(), "bats")]);
  for (const [name, hub] of [["Workshop PC", pc], ["Laptop", laptop]] as const) {
    const folder = join(root, `code-${name.length}`);
    mkdirSync(folder);
    await call(hub, "SaveDeviceSettings", { name, editorCommand: "", t3Command: "no-t3-in-tests", t3Model: "" });
    await call(hub, "ConnectSync", { url: home.base, key: home.key });
    await act(home, Rules.chooseFolder("cave", await deviceId(hub), folder, Date.now()));
  }
  browser = await chromium.launch({ channel: "chrome" });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" })).newPage();
  page.setDefaultTimeout(8000);
  const others = [await deviceId(pc), await deviceId(laptop)];
  const areKnown = async () => {
    const found = await call<ReadonlyArray<{ id: string; isOn: boolean; t3: boolean }>>(home, "ListMachines");
    return found.length === 3 && found.every(({ id, isOn, t3 }) => isOn && !(t3 && others.includes(id)));
  };
  for (let tries = 0; tries < 200 && !(await areKnown()); tries += 1) await sleep(100);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await Promise.all([home?.stop(), pc?.stop(), laptop?.stop()]);
  rmSync(root, { recursive: true, force: true });
});

describe("machines", { timeout: 30_000 }, () => {
  it("lists them, and whether they can work now", async () => {
    await page.goto(`${home.base}/settings#key=${encodeURIComponent(home.key)}`);
    const machines = page.locator("section", { has: page.getByRole("heading", { name: "Machines" }) });
    await machines.locator("label", { hasText: "Workshop PC" }).waitFor();
    await expect.poll(() => machines.getByText(/^On, version \d+\.\d+\.\d+/).count()).toBe(3);
    // The app asks once a minute, so ask again. The home hub may have T3 Code, as the computer this runs on does.
    await page.reload();
    await expect.poll(() => machines.getByText(/, without T3 Code$/).count()).toBeGreaterThanOrEqual(2);
  });

  it("gives a task to the one you choose, which then starts it", async () => {
    await page.goto(`${home.base}/projects/cave/tasks`);
    await page.getByRole("button", { name: "Bats", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Give to T3 Code on Laptop" }).click();
    await page.getByText("Given to T3 Code on Laptop").first().waitFor();
    // There's no T3 Code there, and hearing that means that this machine tried.
    await expect.poll(() => task("bats")).toMatchObject({ deviceId: await deviceId(laptop), status: "failed" });
  });

  it("adds a project to another machine in Settings", async () => {
    await page.goto(`${home.base}/settings`);
    await page.getByRole("button", { name: "Projects on Laptop" }).click();
    const dialog = page.getByRole("dialog", { name: "Projects on Laptop" });
    await dialog.getByText("Cave game").waitFor();
    await dialog.getByLabel("Code folder on Laptop").fill("code/site");
    await dialog.getByRole("button", { name: "Add" }).click();
    await page.getByText("Write the whole path").last().waitFor();
    await dialog.getByLabel("Code folder on Laptop").fill("/srv/code/site");
    await dialog.getByRole("button", { name: "Add" }).click();
    await dialog.getByText("/srv/code/site").waitFor();
    // The laptop hears of it from the home hub.
    const names = async () => (await call<{ records: ReadonlyArray<{ kind: string; fields: { name?: string } }> }>(laptop, "Pull", { since: 0, withHistory: false })).records.filter(({ kind }) => kind === "project").map(({ fields }) => fields.name);
    await expect.poll(names).toContain("site");
  });

  it("asks for the machine with Alt A, and prefers your default one", async () => {
    await act(home, ["one", "two"].flatMap((id) => Rules.createTask(emptyState, { title: `Task ${id}`, projectId: "cave" }, Date.now(), id)));
    const pick = async (name: string) => {
      await page.goto(`${home.base}/projects/cave/tasks`);
      await page.locator("main [data-row]").filter({ hasText: name }).focus();
    };
    await pick("Task one");
    await page.keyboard.press("Alt+a");
    const choices = page.getByRole("dialog", { name: "Which machine should T3 Code work on?" });
    await choices.getByRole("button", { name: /^Workshop PC/ }).waitFor();
    expect(await choices.getByRole("button", { name: /no folder yet/ }).count()).toBe(1);
    await choices.getByRole("button", { name: /^Laptop/ }).click();
    await expect.poll(() => task("one")).toMatchObject({ deviceId: await deviceId(laptop) });

    await page.goto(`${home.base}/settings`);
    await page.getByLabel("Default computer").selectOption({ label: "Workshop PC" });
    await pick("Task two");
    await page.keyboard.press("a");
    await expect.poll(() => task("two")).toMatchObject({ deviceId: await deviceId(pc) });
  });

  it("leaves out a machine that you hide", async () => {
    await page.goto(`${home.base}/settings`);
    await page.getByRole("button", { name: "Hide Workshop PC" }).click();
    await page.getByText("Hidden. Nothing is given to it.").waitFor();
    await act(home, Rules.createTask(emptyState, { title: "Caves", projectId: "cave" }, Date.now(), "caves"));
    await page.goto(`${home.base}/projects/cave/tasks`);
    await page.getByRole("button", { name: "Caves", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Give to T3 Code/ }).first().waitFor();
    expect(await page.getByRole("menuitem", { name: /Give to T3 Code on/ }).count()).toBe(0);
  });
});
