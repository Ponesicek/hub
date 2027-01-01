import type { NoteFormat } from "@hub/contracts/model";

import { isCanceled, type HubState, type Rec } from "./state.ts";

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

/** A project's own page is the document with this id, so two devices can't each start one. */
export const homeId = (projectId: string): string => `home:${projectId}`;
export const isHome = (id: string): boolean => id.startsWith("home:");
/** The same for a big task's plan. */
export const planId = (taskId: string): string => `plan:${taskId}`;
export const isPlan = (id: string): boolean => id.startsWith("plan:");
/** Belongs to a project or a task, so it isn't in any list of documents. */
export const isOwned = (id: string): boolean => isHome(id) || isPlan(id);

export const titleOf = (note: { readonly title: string }): string => note.title.trim() || "Untitled";

/** The same for a page that belongs to a project or a big task, which goes by its name. */
export const nameOf = (state: HubState, note: Rec<"note">): string =>
  (isHome(note.id) ? state.project.get(note.projectId ?? "")?.name : isPlan(note.id) ? state.task.get(note.taskId ?? "")?.title : undefined) ?? titleOf(note);

// ---- Pages inside pages -------------------------------------------------------------------------

/** A document you can open: not in the bin, not a template, and not the page of a project or a task. */
const isDocument = (note: Rec<"note">): boolean => note.deletedAt === null && !note.template && !isOwned(note.id);

const statedParent = (state: HubState, note: Rec<"note">): Rec<"note"> | undefined => {
  const parent = note.parentId === null ? undefined : state.note.get(note.parentId);
  return parent !== undefined && isDocument(parent) ? parent : undefined;
};

/**
 * The document a page is in. Two devices can each move a page into the other's while apart, which
 * makes a circle. The page in it with the lowest id then counts as the outermost, on every device.
 */
export const parentOf = (state: HubState, note: Rec<"note">): Rec<"note"> | undefined => {
  const seen = new Set<string>();
  let lowest = note.id;
  for (let at = statedParent(state, note); at !== undefined && !seen.has(at.id); at = statedParent(state, at)) {
    if (at.id === note.id) return lowest === note.id ? undefined : statedParent(state, note);
    if (at.id < lowest) lowest = at.id;
    seen.add(at.id);
  }
  return statedParent(state, note);
};

/** The documents around a page, outermost first. */
export const pathTo = (state: HubState, note: Rec<"note">): ReadonlyArray<Rec<"note">> => {
  const path: Array<Rec<"note">> = [];
  for (let at = parentOf(state, note); at !== undefined; at = parentOf(state, at)) path.unshift(at);
  return path;
};

export interface DocumentNode {
  readonly note: Rec<"note">;
  readonly editedAt: number;
  readonly pages: ReadonlyArray<DocumentNode>;
}

export interface Documents {
  /** The outermost documents of each project, last edited first. The key null has those without one. */
  readonly byProject: ReadonlyMap<string | null, ReadonlyArray<DocumentNode>>;
  readonly byId: ReadonlyMap<string, DocumentNode>;
}

const trees = new WeakMap<object, WeakMap<object, { readonly projects: object; readonly documents: Documents }>>();

/** Every document in its place. Those of a deleted project are left out, as its tasks are. */
export const documentsOf = (state: HubState): Documents => {
  const byVersion = trees.get(state.note) ?? new WeakMap();
  trees.set(state.note, byVersion);
  const known = byVersion.get(state.noteVersion);
  if (known?.projects === state.project) return known.documents;

  const inside = new Map<string | null, Array<Rec<"note">>>();
  for (const note of state.note.values()) {
    if (!isDocument(note)) continue;
    const parentId = parentOf(state, note)?.id ?? null;
    const list = inside.get(parentId);
    if (list === undefined) inside.set(parentId, [note]);
    else list.push(note);
  }
  const byId = new Map<string, DocumentNode>();
  const grow = (note: Rec<"note">): DocumentNode => {
    const pages = (inside.get(note.id) ?? []).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).map(grow);
    const node = { note, editedAt: noteVersions(state, note.id)[0]?.createdAt ?? note.createdAt, pages };
    byId.set(note.id, node);
    return node;
  };
  const byProject = new Map<string | null, Array<DocumentNode>>();
  for (const note of inside.get(null) ?? []) {
    const project = note.projectId === null ? undefined : state.project.get(note.projectId);
    if (project !== undefined && project.deletedAt !== null) continue;
    const projectId = project?.id ?? null;
    byProject.set(projectId, [...(byProject.get(projectId) ?? []), grow(note)]);
  }
  for (const list of byProject.values()) list.sort((a, b) => b.editedAt - a.editedAt);
  const documents = { byProject, byId };
  byVersion.set(state.noteVersion, { projects: state.project, documents });
  return documents;
};

/** All pages inside a document, however deep. */
export const pagesInside = (state: HubState, id: string): ReadonlyArray<Rec<"note">> => {
  const all = (nodes: ReadonlyArray<DocumentNode>): ReadonlyArray<Rec<"note">> => nodes.flatMap((node) => [node.note, ...all(node.pages)]);
  return all(documentsOf(state).byId.get(id)?.pages ?? []);
};

export const templatesOf = (state: HubState): ReadonlyArray<Rec<"note">> =>
  [...state.note.values()].filter((note) => note.template && note.deletedAt === null).sort((a, b) => titleOf(a).localeCompare(titleOf(b)));

// ---- Links between documents --------------------------------------------------------------------

export type LinkKind = "note" | "task" | "project";
export interface LinkTarget {
  readonly kind: LinkKind;
  readonly id: string;
}

/**
 * `[[id|Title]]` for a document, `[[task:id|Title]]` and `[[project:id|Name]]`. The id finds it, so
 * renaming never breaks a link. The title is for reading the text elsewhere; the hub shows today's.
 */
const linkPattern = /\[\[(?:(task|project):)?([A-Za-z0-9_-]{1,128})(?:\|([^\]\n]*))?\]\]/g;

export const parseTarget = (text: string): LinkTarget | undefined => {
  const [, kind, id] = /^(?:(task|project):)?([A-Za-z0-9_-]{1,128})$/.exec(text) ?? [];
  return id === undefined ? undefined : { kind: kind === "task" || kind === "project" ? kind : "note", id };
};
export const targetText = ({ kind, id }: LinkTarget): string => (kind === "note" ? id : `${kind}:${id}`);

/** The name of what a link points at, or nothing when it's gone. */
export const linkName = (state: HubState, { kind, id }: LinkTarget): string | undefined => {
  const found = state[kind].get(id);
  if (found === undefined || found.deletedAt !== null) return undefined;
  return "name" in found ? found.name : titleOf(found);
};

const withoutCode = (body: string): string => body.replace(/^(```|~~~)[\s\S]*?(?:^\1|(?![\s\S]))/gm, "").replace(/`[^`\n]+`/g, "");

const linkMaps = new WeakMap<object, ReadonlyMap<string, ReadonlySet<string>>>();

/** For each thing that's linked to, the documents that do so. */
const linksIn = (state: HubState): ReadonlyMap<string, ReadonlySet<string>> => {
  const known = linkMaps.get(state.noteVersion);
  if (known !== undefined) return known;
  const map = new Map<string, Set<string>>();
  for (const [noteId, versions] of versionsByNote(state)) {
    for (const version of versions) {
      for (const [, kind = "note", id = ""] of withoutCode(version.body).matchAll(linkPattern)) {
        const target = targetText({ kind: kind as LinkKind, id });
        const from = map.get(target) ?? new Set();
        map.set(target, from.add(noteId));
      }
    }
  }
  linkMaps.set(state.noteVersion, map);
  return map;
};

export interface Backlinks {
  readonly documents: ReadonlyArray<Rec<"note">>;
  /** Projects whose own page has the link. */
  readonly projects: ReadonlyArray<Rec<"project">>;
  readonly tasks: ReadonlyArray<Rec<"task">>;
}

/** What links to something. A task links from its plan, and to the documents that belong to it. */
export const backlinksTo = (state: HubState, target: LinkTarget): Backlinks => {
  const { byId } = documentsOf(state);
  const from = [...(linksIn(state).get(targetText(target)) ?? [])].filter((id) => id !== target.id && id !== homeId(target.id) && id !== planId(target.id));
  const plans = new Set(from.filter(isPlan));
  return {
    documents: from.flatMap((id) => byId.get(id)?.note ?? []),
    projects: from.flatMap((id) => {
      const project = isHome(id) ? state.project.get(id.slice(homeId("").length)) : undefined;
      return project === undefined || project.deletedAt !== null ? [] : [project];
    }),
    tasks: [...state.task.values()].filter(
      (task) =>
        task.deletedAt === null &&
        (plans.has(planId(task.id)) || (target.kind === "note" && (task.noteId === target.id || task.documentIds.includes(target.id)))),
    ),
  };
};

// ---- Text for elsewhere -------------------------------------------------------------------------

const picturePattern = /\/api\/files\/([0-9a-f]{64})/g;

/** The pictures a text shows, by the hash of their content. */
export const picturesIn = (body: string): ReadonlyArray<string> => [
  ...new Set([...body.matchAll(picturePattern)].map(([, hash = ""]) => hash)),
];

/** A line that's a task, with a real checkbox instead of its id. What you canceled is crossed out. */
const plainLine = (state: HubState, line: string): string => {
  const match = taskLine.exec(line);
  if (match === null) return line;
  const [, bullet, text = "", id = ""] = match;
  const task = state.task.get(id);
  if (task !== undefined && isCanceled(task) && text.trim() !== "") return `${bullet}[x] ~~${text.trim()}~~`;
  return `${bullet}[${task?.place === "done" ? "x" : " "}] ${text}`;
};

/**
 * A document as plain Markdown, for export and for T3 Code: real checkboxes, names instead of ids,
 * and pictures at the address that `picture` gives them.
 */
export const plainMarkdown = (state: HubState, body: string, picture?: (hash: string) => string | undefined): string =>
  body
    .split("\n")
    .map((line) => plainLine(state, line))
    .join("\n")
    .replace(linkPattern, (link: string, kind: LinkKind = "note", id: string, title: string | undefined) => {
      const name = linkName(state, { kind, id }) ?? title;
      return name === undefined ? link : kind === "note" ? `[[${name}]]` : name;
    })
    // The page editor writes a space at the end of a line like this, so that Markdown keeps it.
    .replace(/&#x20;$/gm, "")
    .replace(picturePattern, (address: string, hash: string) => picture?.(hash) ?? address);

/**
 * A document for someone who can read only this one. What it links to appears under the name that is
 * written in the text: today's name could say more than you meant to share.
 */
export const sharedMarkdown = (state: HubState, body: string, picture: (hash: string) => string): string =>
  body
    .split("\n")
    .map((line) => plainLine(state, line))
    .join("\n")
    .replace(linkPattern, (_link, _kind, _id, title: string | undefined) => title ?? "…")
    .replace(/&#x20;$/gm, "")
    .replace(picturePattern, (_address, hash: string) => picture(hash));

/** A document's text for elsewhere. HTML has nothing of the hub's in it, so it stays as it is. */
export const plainText = (state: HubState, { format }: { readonly format: NoteFormat }, body: string, picture?: (hash: string) => string | undefined): string =>
  format === "html" ? body : plainMarkdown(state, body, picture);

/** What you'd read on an HTML page, for searching: a word in its code isn't what it's about. */
export const wordsOf = (html: string): string => html.replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)|<!--[\s\S]*?(?:-->|$)|<[^<>]*>/gi, " ");

/** A text to start another document from: the tasks in it become plain checkboxes. */
export const asTemplate = ({ format }: { readonly format: NoteFormat }, body: string): string => (format === "html" ? body : body.replace(new RegExp(taskLine, "gm"), "$1[ ] $2"));
