import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

import { findPortalName, guessPortalName, savedPortalName } from "./portalName.ts";

const OURS = "hub:4FEFC45528A97A9DE7A1884B95F18726-Ctrl+Shift+Space";
const other = (letter: string) => `hub:${letter.repeat(32)}-Ctrl+Shift+Space`;

it("knows its own shortcut from the profile, also when other copies came later", () => {
  const profile = mkdtempSync(join(tmpdir(), "hub-profile-"));
  try {
    expect(savedPortalName(profile)).toBeUndefined();
    writeFileSync(join(profile, "Preferences"), JSON.stringify({ electron: { global_shortcuts: { uuid: "11111111-2222-4333-8444-555555555555" } } }));
    const saved = savedPortalName(profile);
    expect(saved).toBe(OURS);
    // A test copy ran after the app's first start, and is gone. Hyprland still has its name.
    const names = ["discord:mute", OURS, other("A"), other("B")];
    expect(findPortalName(names, names, saved)).toBe(OURS);
    expect(findPortalName([other("A")], [], saved)).toBeUndefined();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

it("takes the new one at the very first start, and waits for it", () => {
  const before = [other("A"), other("B")];
  expect(findPortalName(before, before, undefined)).toBeUndefined();
  expect(findPortalName([...before, "discord:mute", other("C")], before, undefined)).toBe(other("C"));
  expect(guessPortalName(before, before)).toBe(other("B"));
  expect(guessPortalName(["discord:mute"], [])).toBeUndefined();
});
