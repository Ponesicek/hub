import type { HubState, Rec } from "./state.ts";

/** A line that became a task ends in ` ^<task id>`. The checkbox itself follows the task's state. */
export const taskLine = /^(\s*[-*+] )\[[ xX]\] (.*?) \^([0-9a-z]{16})\s*$/;

/** The versions of a note that nothing has replaced, newest first. More than one is a conflict. */
export const currentVersions = (
  versions: Iterable<Rec<"noteVersion">>,
): ReadonlyArray<Rec<"noteVersion">> => {
  const all = [...versions];
  const replaced = new Set(all.flatMap((version) => version.parents));
  return all
    .filter((version) => !version.superseded && !replaced.has(version.id))
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
};

const groups = new WeakMap<object, ReadonlyMap<string, ReadonlyArray<Rec<"noteVersion">>>>();

const versionsByNote = (state: HubState) => {
  const known = groups.get(state.noteVersion);
  if (known !== undefined) return known;
  const byNote = new Map<string, Array<Rec<"noteVersion">>>();
  for (const version of state.noteVersion.values()) {
    const list = byNote.get(version.noteId);
    if (list === undefined) byNote.set(version.noteId, [version]);
    else list.push(version);
  }
  const current = new Map([...byNote].map(([id, list]) => [id, currentVersions(list)]));
  groups.set(state.noteVersion, current);
  return current;
};

export const noteVersions = (state: HubState, noteId: string): ReadonlyArray<Rec<"noteVersion">> =>
  versionsByNote(state).get(noteId) ?? [];

export const noteBody = (state: HubState, noteId: string): string => noteVersions(state, noteId)[0]?.body ?? "";

/** The note as plain Markdown, for export and for T3 Code: real checkboxes and no ids. */
export const plainMarkdown = (state: HubState, body: string): string =>
  body
    .split("\n")
    .map((line) => {
      const match = taskLine.exec(line);
      if (match === null) return line;
      const [, bullet, text, id = ""] = match;
      return `${bullet}[${state.task.get(id)?.place === "done" ? "x" : " "}] ${text}`;
    })
    .join("\n");
