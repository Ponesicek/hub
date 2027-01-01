import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** What Electron registers on Hyprland, whichever key you chose; see `hyprland.ts`. */
const COMMAND = "Ctrl+Shift+Space";
const isHubs = (name: string) => /^hub:\w+-Ctrl\+Shift\+Space$/.test(name);

/**
 * What the portal calls our shortcut. Electron keeps an id for it in the profile, and Chromium makes
 * the name from that (`GetShortcutPrefix` in `global_accelerator_listener_linux.cc`). So it's the same
 * each time that the app starts, and a copy with another profile has another one.
 */
export const portalName = (id: string): string =>
  `hub:${createHash("sha256").update(`${COMMAND}+${id}${id}`).digest("hex").slice(0, 32).toUpperCase()}-${COMMAND}`;

/** Undefined until Electron has saved its id, some seconds after the very first start. */
export const savedPortalName = (profile: string): string | undefined => {
  try {
    const saved = JSON.parse(readFileSync(join(profile, "Preferences"), "utf8")) as { electron?: { global_shortcuts?: { uuid?: unknown } } };
    const id = saved.electron?.global_shortcuts?.uuid;
    return typeof id === "string" && id !== "" ? portalName(id) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Our name among those that Hyprland has. It keeps the names of copies that are gone, in the order in
 * which they first came, so the last one can be another copy's. Without a saved id ours is new.
 */
export const findPortalName = (names: ReadonlyArray<string>, before: ReadonlyArray<string>, saved: string | undefined): string | undefined =>
  saved === undefined ? names.find((name) => isHubs(name) && !before.includes(name)) : names.find((name) => name === saved);

/** The best guess if an update of Electron changes how it makes the name. */
export const guessPortalName = (names: ReadonlyArray<string>, before: ReadonlyArray<string>): string | undefined =>
  findPortalName(names, before, undefined) ?? names.findLast(isHubs);
