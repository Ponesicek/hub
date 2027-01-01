import { describe, expect, it } from "vite-plus/test";

import { hyprlandKeys } from "./hyprlandKeys.ts";

describe("a shortcut in Hyprland's words", () => {
  it("names the modifiers and the key", () => {
    expect(hyprlandKeys("Control+Shift+Space")).toEqual({ text: "SHIFT + CTRL + space", modmask: 5, key: "space" });
    expect(hyprlandKeys("Super+Alt+Enter")).toEqual({ text: "ALT + SUPER + return", modmask: 72, key: "return" });
    expect(hyprlandKeys("F9")).toEqual({ text: "f9", modmask: 0, key: "f9" });
    expect(hyprlandKeys("Ctrl+,")?.key).toBe("comma");
  });

  it("refuses what isn't a shortcut, and anything that could be code", () => {
    for (const text of ["", "Control+", "Control+Shift", "Nonsense+A", 'Control+a")os.exit("', "not a shortcut"]) expect(hyprlandKeys(text)).toBeUndefined();
  });
});
