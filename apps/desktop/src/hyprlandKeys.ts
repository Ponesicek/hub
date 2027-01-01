const modifiers: Record<string, readonly [name: string, bit: number]> = {
  shift: ["SHIFT", 1],
  control: ["CTRL", 4], ctrl: ["CTRL", 4], commandorcontrol: ["CTRL", 4], cmdorctrl: ["CTRL", 4],
  alt: ["ALT", 8], option: ["ALT", 8],
  super: ["SUPER", 64], meta: ["SUPER", 64],
};

/** Keys that Electron and Chromium call something else than the keyboard layout does. */
const names: Record<string, string> = {
  enter: "return", esc: "escape", pageup: "page_up", pagedown: "page_down", plus: "plus",
  ",": "comma", ".": "period", "/": "slash", "\\": "backslash", ";": "semicolon", "'": "apostrophe",
  "`": "grave", "-": "minus", "=": "equal", "[": "bracketleft", "]": "bracketright",
};

export interface Keys {
  /** What a bind in Hyprland's configuration calls them. */
  readonly text: string;
  readonly modmask: number;
  readonly key: string;
}

/** A shortcut as Electron writes it, in Hyprland's words. Undefined if Hyprland can't have it. */
export const hyprlandKeys = (shortcut: string): Keys | undefined => {
  const parts = shortcut.split("+").map((part) => part.trim().toLowerCase());
  const last = parts.pop() ?? "";
  const key = names[last] ?? last;
  const held = parts.map((part) => modifiers[part]);
  // This ends up in code that Hyprland runs, so nothing but a plain name may pass.
  if (!/^\w+$/.test(key) || key in modifiers || held.includes(undefined)) return undefined;
  const unique = [...new Map(held.filter((item) => item !== undefined)).entries()].sort((a, b) => a[1] - b[1]);
  return { text: [...unique.map(([name]) => name), key].join(" + "), modmask: unique.reduce((sum, [, bit]) => sum + bit, 0), key };
};
