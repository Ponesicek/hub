import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { hyprlandKeys } from "./hyprlandKeys.ts";
import { findPortalName, guessPortalName, savedPortalName } from "./portalName.ts";

interface Bind {
  readonly modmask: number;
  readonly key: string;
}

/** Takes back our key and no other, also one from a hub that was killed. Hyprland keeps the variable until it reloads. */
const unbindOurs = "if hub_capture_key then hub_capture_key:unbind() hub_capture_key = nil end";

/**
 * Hyprland gives the focus to the window under the mouse, so the capture box would lose it as soon as
 * the mouse moves, close, and the rest of what you type would end up in another program.
 */
const keepFocus = (title: string) =>
  `if hub_capture_focus then hub_capture_focus:set_enabled(true) else hub_capture_focus = hl.window_rule({ name = "hub-capture-focus", match = { title = "^${title}$" }, stay_focused = true }) end`;
const dropFocus = "if hub_capture_focus then hub_capture_focus:set_enabled(false) end";

/**
 * The portal's shortcuts are only names on Hyprland: it leaves it to you to bind a key to each.
 * You already chose the key in the hub, so this binds it, for as long as the hub runs. Your
 * configuration stays as it is.
 */
export const connectHyprland = (profile: string) => {
  const { XDG_RUNTIME_DIR: runtime, HYPRLAND_INSTANCE_SIGNATURE: instance } = process.env;
  if (!runtime || !instance) return undefined;
  const folder = join(runtime, "hypr", instance);

  const ask = (request: string) =>
    new Promise<string>((resolve, reject) => {
      let answer = "";
      const socket = createConnection(join(folder, ".socket.sock"), () => socket.write(request));
      socket.setEncoding("utf8").setTimeout(2000, () => socket.destroy(new Error("Hyprland didn't answer")));
      socket.on("data", (text: string) => (answer += text)).on("end", () => resolve(answer)).on("error", reject);
    });
  const run = async (code: string) => (await ask(`/eval ${code}`)).trim() === "ok";

  const names = async () => (JSON.parse(await ask("j/globalshortcuts")) as ReadonlyArray<{ readonly name: string }>).map(({ name }) => name);
  let before: ReadonlyArray<string> = [];

  /** The portal answers in its own time, and at login it may still have to start. */
  const findName = async () => {
    for (let tries = 0; tries < 50; tries += 1) {
      const found = findPortalName(await names(), before, savedPortalName(profile));
      if (found !== undefined) return found;
      await sleep(100);
    }
    return guessPortalName(await names(), before);
  };

  return {
    /**
     * What to register with Electron, once and whichever key you chose: here it's only a name.
     * A second one in the same run doesn't get a name that works.
     */
    registers: "Control+Shift+Space",
    /** Call it before registering, to know afterwards which name is new. */
    prepare: async () => {
      before = await names().catch(() => []);
    },
    /** Gives the key of this shortcut to the hub, instead of the one before. False if something else has it. */
    bind: async (shortcut: string): Promise<boolean> => {
      await run(unbindOurs);
      const keys = hyprlandKeys(shortcut);
      const name = keys && (await findName());
      if (keys === undefined || name === undefined) return false;
      const binds = JSON.parse(await ask("j/binds")) as ReadonlyArray<Bind>;
      if (binds.some((bind) => bind.modmask === keys.modmask && bind.key.toLowerCase() === keys.key)) return false;
      // There is no bind, and no error either, for a key that doesn't exist.
      return run(
        `hub_capture_key = hl.bind("${keys.text}", hl.dsp.global("${name}"), { description = "Hub: add something" }) ` +
          `if not hub_capture_key then error("no such key") end`,
      );
    },
    /** Lets the window with this title keep the focus while it's open. Only plain words: Hyprland runs it. */
    keepFocus: (title: string) => run(keepFocus(title)),
    /** Takes back all that we changed. */
    undo: async () => {
      await run(unbindOurs);
      await run(dropFocus);
    },
    /** Reloading its configuration makes Hyprland forget our key. Returns how to stop listening. */
    onReload: (reloaded: () => void) => {
      const events = createConnection(join(folder, ".socket2.sock"));
      let rest = "";
      events.setEncoding("utf8").on("error", () => undefined).on("data", (text: string) => {
        const lines = (rest + text).split("\n");
        rest = lines.pop() ?? "";
        if (lines.some((line) => line.startsWith("configreloaded>>"))) reloaded();
      });
      return () => events.destroy();
    },
  };
};
