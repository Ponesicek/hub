import { getHotkeyManager, hotkey, useHotkeyHint, useHotkeys, type HotkeyChord, type RegisterableHotkey, type UseHotkeyDefinition } from "@tanstack/react-hotkeys";

import { hasOwnWindow } from "../desktop.ts";

interface Key {
  readonly hotkey: RegisterableHotkey;
  readonly name: string;
  /** Goes on while you hold it. Everything else happens once for each press. */
  readonly repeats?: true;
  /** Text fields and editors keep this one, because it already means something there. */
  readonly notInFields?: true;
  /** Enter and Space, which a focused button or link needs for itself. */
  readonly needsPlace?: true;
}

const define = <Id extends string>(keys: Record<Id, Key>) => keys;

/** Every key in the hub. Labels, tooltips, the help and the bindings all read this. */
export const keys = define({
  down: { hotkey: hotkey({ default: "J", alternates: ["ArrowDown"] }), name: "Down", repeats: true },
  up: { hotkey: hotkey({ default: "K", alternates: ["ArrowUp"] }), name: "Up", repeats: true },
  left: { hotkey: hotkey({ default: "H", alternates: ["ArrowLeft"] }), name: "To the left, on a board or Gantt chart", repeats: true },
  right: { hotkey: hotkey({ default: "L", alternates: ["ArrowRight"] }), name: "To the right, on a board or Gantt chart", repeats: true },
  first: { hotkey: hotkey({ default: ["G", "G"], alternates: ["Home"] }), name: "First" },
  last: { hotkey: hotkey({ default: "Shift+G", alternates: ["End"] }), name: "Last" },
  halfDown: { hotkey: "Control+D", name: "Half a page down", repeats: true, notInFields: true },
  halfUp: { hotkey: "Control+U", name: "Half a page up", repeats: true, notInFields: true },
  moveDown: { hotkey: hotkey({ default: "Shift+J", alternates: ["Alt+ArrowDown"] }), name: "Move the task down", repeats: true, notInFields: true },
  moveUp: { hotkey: hotkey({ default: "Shift+K", alternates: ["Alt+ArrowUp"] }), name: "Move the task up", repeats: true, notInFields: true },
  open: { hotkey: hotkey({ default: "Enter", alternates: ["L"] }), name: "Open", needsPlace: true },
  close: { hotkey: hotkey({ default: "Escape", alternates: ["H"] }), name: "Close, or stop typing" },

  done: { hotkey: "Space", name: "Done", needsPlace: true },
  cancel: { hotkey: "X", name: "Cancel the task" },
  today: { hotkey: "T", name: "Put in Today" },
  start: { hotkey: "W", name: "Put in progress" },
  t3: { hotkey: "A", name: "Give to T3 Code" },
  t3Worktree: { hotkey: "Shift+A", name: "Give to T3 Code in a worktree" },
  /** Settings say which of the two it is; `nameOfKey` knows. */
  t3Full: { hotkey: "Control+A", name: "Full send or full stop", notInFields: true },
  /** Helium keeps Ctrl Shift A for its tab search, and the page never sees it. So that one is only the second way. */
  t3FullWorktree: { hotkey: hotkey({ default: "Alt+Shift+A", alternates: ["Control+Shift+A"] }), name: "Full send or full stop, in a worktree", notInFields: true },
  putBack: { hotkey: "B", name: "Put back in Next" },
  project: { hotkey: "P", name: "Move to a project" },
  into: { hotkey: "M", name: "Make part of a bigger task" },
  labels: { hotkey: "Shift+L", name: "Label" },
  priority: { hotkey: "Shift+P", name: "Set the priority" },
  fold: { hotkey: hotkey(["Z", "A"]), name: "Show or hide sub-tasks" },
  date: { hotkey: "S", name: "Set a date" },
  plan: { hotkey: "Shift+S", name: "Plan its days" },
  edit: { hotkey: "I", name: "Edit" },
  remove: { hotkey: hotkey({ default: ["D", "D"], alternates: ["Delete"] }), name: "Delete" },
  newTask: { hotkey: "O", name: "New task" },

  accept: { hotkey: "Enter", name: "Move to the suggested project", needsPlace: true },
  note: { hotkey: "N", name: "Save as a document" },

  newDocument: { hotkey: "N", name: "New document" },
  nextLabel: { hotkey: "F", name: "Show only the next label" },
  switchTab: { hotkey: "V", name: "Next tab of a project" },
  board: { hotkey: "Shift+V", name: "Tasks as a list, a board or a Gantt chart" },

  goToday: { hotkey: hotkey(["G", "T"]), name: "Today" },
  goInbox: { hotkey: hotkey(["G", "I"]), name: "Inbox" },
  goProjects: { hotkey: hotkey(["G", "P"]), name: "Projects" },
  goDocuments: { hotkey: hotkey(["G", "D"]), name: "Documents" },
  goSettings: { hotkey: hotkey(["G", "S"]), name: "Settings" },
  goProfile: { hotkey: hotkey(["G", "F"]), name: "Another profile" },
  goQuestion: { hotkey: hotkey(["G", "Q"]), name: "Where did you stop?" },
  back: { hotkey: "Control+O", name: "Back", notInFields: true },
  forward: { hotkey: "Control+I", name: "Forward", notInFields: true },

  search: { hotkey: hotkey({ default: "/", alternates: [":", "Mod+K"] }), name: "Search and commands" },
  capture: { hotkey: hotkey({ default: "C", alternates: ["Mod+Shift+Space"] }), name: "Add from anywhere" },
  prompt: { hotkey: "Q", name: "Quick prompt to T3 Code" },
  undo: { hotkey: hotkey({ default: "U", alternates: ["Mod+Z"] }), name: "Undo", notInFields: true },
  help: { hotkey: "?", name: "Show these keys" },

  /** In the search box, where letters are text. */
  resultDown: { hotkey: hotkey({ default: "Control+N", alternates: ["Control+J"] }), name: "Next result", repeats: true },
  resultUp: { hotkey: "Control+P", name: "Previous result", repeats: true },
  /** The editors handle this one themselves. */
  lineToTask: { hotkey: "Mod+Enter", name: "Line of a document to task" },
});

export type KeyId = keyof typeof keys;

/** Long enough to read what can come next. The keys on screen show that the hub is waiting. */
const SEQUENCE_MS = 3000;

/** Whether you're halfway through something like `g t`. */
const isMidSequence = (): boolean =>
  [...getHotkeyManager().registrations.state.values()].some((item) => item.kind === "sequence" && item.currentIndex > 0);

/** Rows and panes take the focus only to mark where you are, so no key is theirs. */
const isOnPlace = (): boolean => {
  const { activeElement } = document;
  return activeElement === null || activeElement === document.body || activeElement.matches("[data-row], [data-place]");
};

/** Whether a dialog or menu has the keyboard. */
export const keysAreTaken = (): boolean => getHotkeyManager().scopes.state.exclusive !== null;

const always = (): boolean => true;

const definition = ({ hotkey, name, repeats, notInFields, needsPlace }: Key, run: () => void, when = always): UseHotkeyDefinition => ({
  hotkey,
  callback: (event, { kind }) => {
    if (event.repeat && repeats !== true) return;
    // As in Vim, a key that doesn't continue what you started only cancels it. `g a` must not hand over a task.
    if (kind === "sequence" || !isMidSequence()) run();
  },
  options: {
    meta: { name },
    ignoreDefaultPrevented: true,
    ...(needsPlace === true ? { ignoreInputs: false } : notInFields === true ? { ignoreInputs: true } : {}),
    enabled: () => (needsPlace !== true || isOnPlace()) && when(),
  },
});

export type Binding = readonly [id: KeyId, run: () => void, when?: () => boolean];

/**
 * Turns on keys while the component is there. A page's keys win over the hub's own, and an open
 * dialog or menu turns off everything outside it.
 */
export const useKeys = (bindings: ReadonlyArray<Binding>): void => {
  useHotkeys(bindings.map(([id, run, when]) => definition(keys[id], run, when)), { timeout: SEQUENCE_MS });
};

const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const satisfies ReadonlyArray<HotkeyChord>;

/** The keys 1 to 9, for a list whose items show their number. */
export const useNumbers = (picks: ReadonlyArray<() => void>, when?: () => boolean): void => {
  useHotkeys(digits.slice(0, picks.length).map((digit, index) => definition({ hotkey: digit, name: `Choose ${digit}` }, () => picks[index]?.(), when)));
};

/**
 * Ctrl 1 to Ctrl 9, or with ⌘ on a Mac, for the projects in the sidebar. A browser's tab leaves them to the
 * browser, which switches tabs with them. Says whether to show the numbers: while you hold Ctrl.
 */
export const useProjectNumbers = (picks: ReadonlyArray<() => void>): boolean => {
  useHotkeys(digits.slice(0, picks.length).map((digit, index) => definition({ hotkey: `Mod+${digit}`, name: `Open project ${digit}` }, () => picks[index]?.(), hasOwnWindow)));
  return useHotkeyHint("Mod+1");
};
