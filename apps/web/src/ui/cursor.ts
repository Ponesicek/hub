/**
 * Where you are in a list. The cursor is the row with the keyboard focus, or the row of the task
 * that's open beside the list. It's remembered, so it survives a dialog, a panel or a row that leaves.
 */

import { keysAreTaken } from "./keys.ts";

const SCROLL_STEP = 60;

let last: { readonly path: string; readonly id: string; readonly index: number; readonly finished: boolean } | undefined;

const page = () => document.querySelector<HTMLElement>("#page");
const inRange = (index: number, count: number) => Math.min(count - 1, Math.max(0, index));

/** The task that's open beside the page. */
export const openTaskId = (): string | undefined => new URLSearchParams(window.location.search).get("task") ?? undefined;
export const noTaskOpen = (): boolean => openTaskId() === undefined;

/** The rows you move through. Those in a task that's open beside them aren't part of the list. */
const rows = () => [...document.querySelectorAll<HTMLElement>("#main [data-row]")].filter((row) => row.offsetParent !== null);
/** Puts the cursor on something's row, if it has one here. */
export const goToRow = (id: string): void => rows().find((row) => row.dataset["row"] === id)?.focus();

/** Whether a row is under what a list has of finished tasks. */
const isFinished = (row: HTMLElement): boolean => row.closest("[data-finished]") !== null;

const remember = (row: HTMLElement): void => {
  last = { path: window.location.pathname, id: row.dataset["row"] ?? "", index: rows().indexOf(row), finished: isFinished(row) };
};
/** Whether the list had the focus last. A menu or dialog over it doesn't count, and neither does the task beside it. */
let cameFromRow = false;
document.addEventListener("focusin", ({ target }) => {
  if (!(target instanceof HTMLElement) || target.closest("[role=dialog], [role=menu], aside") !== null) return;
  cameFromRow = target.dataset["row"] !== undefined;
  if (cameFromRow) remember(target);
});

const currentRow = (): HTMLElement | undefined => {
  const all = rows();
  const open = openTaskId();
  return all.find((row) => (open === undefined ? row === document.activeElement : row.dataset["row"] === open));
};

export const isTyping = (): boolean => document.activeElement?.matches("input, textarea, select, [contenteditable='true']") === true;

/** Marks the page while you use the keys. A mouse that lies still over a row then doesn't mark a second one. */
document.addEventListener("keydown", () => (document.documentElement.dataset["keys"] = ""), true);

let pointer = { x: -1, y: -1 };

/**
 * Pointing at a row puts the cursor there, so a key acts on the row you see it on. Only when the
 * mouse itself moves: a list that scrolls or changes under a still mouse leaves the cursor alone.
 */
document.addEventListener("pointermove", ({ pointerType, buttons, screenX, screenY, target }) => {
  const moved = screenX !== pointer.x || screenY !== pointer.y;
  pointer = { x: screenX, y: screenY };
  if (moved) delete document.documentElement.dataset["keys"];
  if (!moved || pointerType !== "mouse" || buttons !== 0 || !noTaskOpen() || !(target instanceof Element)) return;
  const row = target.closest<HTMLElement>("[data-row]");
  if (row === null || row === document.activeElement || isTyping() || keysAreTaken()) return;
  row.focus({ preventScroll: true });
});

/** The task or project the cursor is on. */
export const currentId = (): string | undefined => openTaskId() ?? currentRow()?.dataset["row"];

/** The row you were on, or the one that took its place. */
const rememberedRow = (): HTMLElement | undefined => {
  if (last?.path !== window.location.pathname) return undefined;
  const { id, index, finished } = last;
  const all = rows();
  // A task you just finished went to the end of the list. You stay where you were, at what's left.
  return all.find((row) => row.dataset["row"] === id && (finished || !isFinished(row))) ?? all[inRange(index, all.length)];
};

/** Puts the focus back on the list, if this page still has the row or its neighbours. */
export const returnToList = (): void => rememberedRow()?.focus();

/** Where the focus goes when a menu or dialog closes, if it came from a list. What you chose in it may have moved or removed the row. */
export const afterPopup = (): HTMLElement | undefined => (cameFromRow && noTaskOpen() ? rememberedRow() : undefined);

const goTo = (row: HTMLElement | undefined): void => {
  if (row === undefined) return;
  const changes = row !== currentRow();
  row.focus();
  // An open task follows the cursor.
  if (changes && !noTaskOpen()) row.click();
};

/** The rows that are above and below this one. On a board those are its column's. */
const rowsAround = (row: HTMLElement | undefined): ReadonlyArray<HTMLElement> => {
  const column = row?.closest("[data-column]");
  return column == null ? rows() : rows().filter((other) => column.contains(other));
};

/** Moves by rows. A page without rows scrolls instead. */
export const moveBy = (step: number): void => {
  const row = currentRow();
  const all = rowsAround(row);
  if (all.length === 0) page()?.scrollBy({ top: step * SCROLL_STEP });
  // Coming from somewhere else, the first press only shows where you are.
  else if (row === undefined) goTo(rememberedRow() ?? all[0]);
  else goTo(all[inRange(all.indexOf(row) + step, all.length)]);
};

export const moveHalfPage = (direction: 1 | -1): void => {
  const half = (page()?.clientHeight ?? 0) / 2;
  moveBy(direction * Math.max(1, Math.round(half / (rows()[0]?.offsetHeight ?? SCROLL_STEP))));
};

export const moveToEnd = (end: "first" | "last"): void => {
  const all = rowsAround(currentRow());
  goTo(all.at(end === "first" ? 0 : -1));
  if (end === "first") page()?.scrollTo({ top: 0 });
  else if (all.length === 0) page()?.scrollTo({ top: page()?.scrollHeight ?? 0 });
};

/** Moves to the next column of a board that has something in it, to what's level with where you are. */
export const moveAcross = (direction: 1 | -1): void => {
  const row = currentRow();
  if (row === undefined) return goTo(rememberedRow() ?? rows()[0]);
  const columns = [...new Set(rows().map((other) => other.closest("[data-column]")))];
  const column = columns[columns.indexOf(row.closest("[data-column]")) + direction];
  if (column == null) return;
  const distance = (other: HTMLElement) => Math.abs(other.getBoundingClientRect().top - row.getBoundingClientRect().top);
  goTo(rows().filter((other) => column.contains(other)).sort((a, b) => distance(a) - distance(b))[0]);
};

/** Opens the row under the cursor, the same way a click does. */
export const openRow = (): void => currentRow()?.click();
export const isOnRow = (): boolean => currentRow() !== undefined;

/** Does something that may take the row out of its list. The cursor follows the row, or moves to the next one. */
export const keepCursor = (action: () => void): void => {
  const row = currentRow();
  if (row !== undefined) remember(row);
  action();
  requestAnimationFrame(() => {
    // Only when the row took the focus away with it; you may already be somewhere else.
    if (document.activeElement === document.body) returnToList();
  });
};

/** Moves a row in its list, and scrolls along with it. */
export const followRow = (id: string, move: () => void): void => {
  move();
  requestAnimationFrame(() => rows().find((row) => row.dataset["row"] === id)?.scrollIntoView({ block: "nearest" }));
};

/** The same after a menu or the search box, which give the focus back only once they have closed. */
export const settleCursor = (): void => {
  const until = performance.now() + 400;
  const look = () => {
    if (document.activeElement === document.body && !keysAreTaken() && noTaskOpen()) returnToList();
    else if (performance.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};

let editsNext = false;

const focusEnd = (field: HTMLTextAreaElement): void => {
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
};

/** Starts editing the name in the open task or the Inbox, or opens the current row to do so. */
export const editName = (): void => {
  // An open task comes after the Inbox's pane, and the name is the first field in both.
  const field = [...document.querySelectorAll("[data-place]")].at(-1)?.querySelector("textarea");
  if (field != null) return focusEnd(field);
  editsNext = isOnRow();
  openRow();
};

/** Focuses a pane that just opened, or the name in it when that's what you asked for. */
export const enterPane = (pane: HTMLElement | null): void => {
  const field = editsNext ? pane?.querySelector("textarea") : undefined;
  editsNext = false;
  if (field == null) pane?.focus({ preventScroll: true });
  else focusEnd(field);
};

/** Stops typing. What you typed is saved, and the keys work again. Says whether you were typing. */
export const leaveField = (): boolean => {
  const { activeElement } = document;
  if (!(activeElement instanceof HTMLElement) || !isTyping()) return false;
  activeElement.blur();
  const pane = activeElement.closest<HTMLElement>("[data-place]");
  if (pane === null) returnToList();
  else pane.focus({ preventScroll: true });
  return true;
};
