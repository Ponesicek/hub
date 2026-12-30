import type { Change, Handoff, Models, Project, ProjectLink, PullRequest, Settings, Task } from "@hub/contracts/model";
import { SETTINGS_ID } from "@hub/contracts/model";

import { parseCapture } from "./capture.ts";
import { addDays, dayOf } from "./days.ts";
import { newId } from "./ids.ts";
import { homeId, noteVersions, pagesInside } from "./notes.ts";
import { byOrder, orderAtEnd, orderAtStart, orderBetween } from "./order.ts";
import type { HubState, Rec } from "./state.ts";

/**
 * Every action the hub knows, as pure functions from the state to a list of changes. The browser
 * runs them for the user and the device server for its background work.
 */
export type Changes = ReadonlyArray<Change>;

const task = (id: string, fields: Partial<Task>): Change => ({ kind: "task", id, fields });
const project = (id: string, fields: Partial<Project>): Change => ({ kind: "project", id, fields });

// ---- Lists --------------------------------------------------------------------------------------

export const settingsOf = (state: HubState): Settings =>
  state.settings.get(SETTINGS_ID) ?? { todayLimit: 3, asksAboutQuietProjects: true };

export const liveTasks = (state: HubState): ReadonlyArray<Rec<"task">> => {
  const known = live.get(state.task);
  if (known !== undefined) return known;
  const list = [...state.task.values()].filter((item) => item.deletedAt === null).sort(byOrder);
  live.set(state.task, list);
  return list;
};
const live = new WeakMap<object, ReadonlyArray<Rec<"task">>>();

export const nextTasks = (state: HubState, projectId: string): ReadonlyArray<Rec<"task">> =>
  liveTasks(state).filter((item) => item.place === "next" && item.projectId === projectId);

export const todayTasks = (state: HubState): ReadonlyArray<Rec<"task">> =>
  liveTasks(state)
    .filter((item) => item.place === "today" && !isDropped(state, item.projectId))
    .sort((a, b) => (a.todaySince ?? "").localeCompare(b.todaySince ?? "") || byOrder(a, b));

export const isDropped = (state: HubState, projectId: string | null): boolean => {
  if (projectId === null) return false;
  const found = state.project.get(projectId);
  return found !== undefined && (found.status === "dropped" || found.deletedAt !== null);
};

/** A pause ends by itself on its date, without anything having to write that down. */
export const isActive = (item: Project, today: string): boolean =>
  item.deletedAt === null &&
  (item.status === "active" ||
    (item.status === "paused" && item.pausedUntil !== null && item.pausedUntil <= today));

// ---- Tasks --------------------------------------------------------------------------------------

export interface NewTask {
  readonly title: string;
  readonly projectId?: string | null;
  readonly details?: string;
  readonly links?: ReadonlyArray<string>;
  readonly noteId?: string | null;
  readonly documentIds?: ReadonlyArray<string>;
}

export const createTask = (state: HubState, input: NewTask, now: number, id = newId()): Changes => {
  const projectId = input.projectId ?? null;
  return [
    task(id, {
      title: input.title,
      details: input.details ?? "",
      links: input.links ?? [],
      place: projectId === null ? "inbox" : "next",
      projectId,
      order: orderAtEnd(projectId === null ? [] : nextTasks(state, projectId)),
      date: null,
      remindedFor: null,
      todaySince: null,
      keptAt: null,
      noteId: input.noteId ?? null,
      documentIds: input.documentIds ?? [],
      handoff: null,
      pullRequest: null,
      createdAt: now,
      doneAt: null,
      deletedAt: null,
    }),
  ];
};

export const capture = (state: HubState, text: string, now: number, id = newId()): Changes =>
  createTask(state, parseCapture(state, text), now, id);

/** Moves a task to a project's Next list, at the end or right after another task. */
export const moveToNext = (state: HubState, id: string, projectId: string): Changes => {
  const others = nextTasks(state, projectId).filter((item) => item.id !== id);
  return [
    task(id, { place: "next", projectId, order: orderAtEnd(others), todaySince: null, doneAt: null, date: null }),
  ];
};

/** Gives a task another project. Only one from the Inbox moves to Next; the others stay where they are. */
export const changeProject = (state: HubState, id: string, projectId: string): Changes => {
  const item = state.task.get(id);
  if (item === undefined || item.projectId === projectId) return [];
  if (item.place === "inbox") return moveToNext(state, id, projectId);
  return [task(id, { projectId, ...(item.place === "next" ? { order: orderAtEnd(nextTasks(state, projectId)) } : {}) })];
};

/** Back from Today: to the top of Next, because it was already chosen once. */
export const putBack = (state: HubState, id: string): Changes => {
  const item = state.task.get(id);
  if (item === undefined) return [];
  if (item.projectId === null) return [task(id, { place: "inbox", todaySince: null, doneAt: null })];
  const others = nextTasks(state, item.projectId).filter((other) => other.id !== id);
  return [task(id, { place: "next", order: orderAtStart(others), todaySince: null, doneAt: null })];
};

export const reorder = (id: string, before: string | null, after: string | null): Changes => [
  task(id, { order: orderBetween(before, after) }),
];

export const todayIsFull = (state: HubState): boolean => {
  const limit = settingsOf(state).todayLimit;
  return limit !== null && todayTasks(state).length >= limit;
};

/** Puts a task in Today. When Today is full, `replacing` names the task that goes back. */
export const putInToday = (
  state: HubState,
  id: string,
  now: number,
  options: { readonly replacing?: string; readonly projectId?: string } = {},
): Changes => [
  ...(options.replacing === undefined ? [] : putBack(state, options.replacing)),
  task(id, {
    place: "today",
    todaySince: dayOf(now),
    doneAt: null,
    date: null,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
  }),
];

export const complete = (id: string, now: number): Changes => [
  task(id, { place: "done", doneAt: now, todaySince: null }),
];

export const editTask = (
  id: string,
  fields: Partial<Pick<Task, "title" | "details" | "links" | "documentIds" | "date">>,
): Changes => [task(id, fields)];

export const snooze = (id: string, date: string): Changes => [task(id, { date })];
export const keep = (id: string, now: number): Changes => [task(id, { keptAt: now })];
export const removeTask = (id: string, now: number): Changes => [task(id, { deletedAt: now })];
export const restoreTask = (id: string): Changes => [task(id, { deletedAt: null })];

/** Splits a task that got stuck: each line becomes its own Next task and the original leaves. */
export const splitTask = (state: HubState, id: string, titles: ReadonlyArray<string>, now: number): Changes => {
  const item = state.task.get(id);
  const names = titles.map((title) => title.trim()).filter((title) => title !== "");
  if (item === undefined || names.length === 0) return [];
  const others = item.projectId === null ? [] : nextTasks(state, item.projectId);
  let before: string | null = null;
  const after = others[0]?.order ?? null;
  const parts = names.flatMap((title) => {
    const [created] = createTask(state, { title, projectId: item.projectId, noteId: item.noteId, documentIds: item.documentIds }, now);
    if (created?.kind !== "task") return [];
    before = orderBetween(before, after);
    return [task(created.id, { ...created.fields, order: before })];
  });
  return [...parts, ...removeTask(id, now)];
};

// ---- T3 Code ------------------------------------------------------------------------------------

/** Which device starts the thread: this one if it has the project's folder, else the latest that does. */
export const deviceFor = (
  state: HubState,
  projectId: string | null,
  thisDevice: string | null,
): string | undefined => {
  const checkouts = [...state.checkout.values()].filter(
    (item) => item.projectId === projectId && item.path !== "",
  );
  return (
    checkouts.find((item) => item.deviceId === thisDevice) ??
    checkouts.sort((a, b) => b.chosenAt - a.chosenAt)[0]
  )?.deviceId;
};

export const handOver = (id: string, deviceId: string, now: number): Changes => [
  task(id, {
    place: "t3",
    todaySince: null,
    doneAt: null,
    pullRequest: null,
    handoff: { deviceId, status: "queued", requestedAt: now, threadId: null, threadUrl: null, problem: null },
  }),
];

export const updateHandoff = (
  item: Rec<"task">,
  fields: Partial<Omit<Handoff, "deviceId" | "requestedAt">>,
): Changes => (item.handoff === null ? [] : [task(item.id, { handoff: { ...item.handoff, ...fields } })]);

/** What a pull request's state means for its task: merged finishes it, closed returns it to Next. */
export const pullRequestSeen = (
  state: HubState,
  item: Rec<"task">,
  seen: PullRequest,
  now: number,
): Changes => {
  const known = item.pullRequest;
  if (known?.url === seen.url && known.state === seen.state) return [];
  const outcome =
    item.place !== "t3"
      ? []
      : seen.state === "merged"
        ? complete(item.id, now)
        : seen.state === "closed"
          ? putBack(state, item.id)
          : [];
  return [task(item.id, { pullRequest: seen }), ...outcome];
};

// ---- Projects -----------------------------------------------------------------------------------

export const createProject = (
  state: HubState,
  input: Pick<Project, "name" | "color"> & Partial<Project>,
  now: number,
  id = newId(),
): Changes => [
  project(id, {
    goal: "",
    finishedWhen: "",
    stoppedAt: "",
    repoUrl: "",
    siteUrl: "",
    asksForPullRequest: false,
    status: "active",
    pausedUntil: null,
    quietAnsweredAt: null,
    order: orderAtEnd([...state.project.values()].sort(byOrder)),
    createdAt: now,
    deletedAt: null,
    ...input,
  }),
];

export const editProject = (id: string, fields: Partial<Project>): Changes => [project(id, fields)];

export const pauseProject = (id: string, until: string | null, now: number): Changes => [
  project(id, { status: "paused", pausedUntil: until, quietAnsweredAt: now }),
];

export const dropProject = (id: string, now: number): Changes => [
  project(id, { status: "dropped", pausedUntil: null, quietAnsweredAt: now }),
];

export const resumeProject = (id: string, now: number): Changes => [
  project(id, { status: "active", pausedUntil: null, quietAnsweredAt: now }),
];

/** Makes the project active and moves its top task into Today, if there's a task and room for it. */
export const carryOn = (state: HubState, id: string, now: number): Changes => {
  const top = nextTasks(state, id)[0];
  return [
    ...resumeProject(id, now),
    ...(top === undefined || todayIsFull(state) ? [] : putInToday(state, top.id, now)),
  ];
};

export const chooseFolder = (projectId: string, deviceId: string, path: string, now: number): Changes => [
  { kind: "checkout", id: `${projectId}:${deviceId}`, fields: { projectId, deviceId, path, chosenAt: now } },
];

export const editSettings = (state: HubState, fields: Partial<Settings>): Changes => {
  const { todayLimit, asksAboutQuietProjects } = settingsOf(state);
  return [{ kind: "settings", id: SETTINGS_ID, fields: { todayLimit, asksAboutQuietProjects, ...fields } }];
};

export const createLink = (
  state: HubState,
  projectId: string,
  fields: Pick<ProjectLink, "url" | "title">,
  now: number,
  id = newId(),
): Changes => [
  {
    kind: "link",
    id,
    fields: { projectId, ...fields, order: orderAtEnd(projectLinks(state, projectId)), createdAt: now, deletedAt: null },
  },
];
export const editLink = (id: string, fields: Partial<Pick<ProjectLink, "url" | "title" | "deletedAt">>): Changes => [
  { kind: "link", id, fields },
];

export const projectLinks = (state: HubState, projectId: string): ReadonlyArray<Rec<"link">> =>
  [...state.link.values()].filter((item) => item.projectId === projectId && item.deletedAt === null).sort(byOrder);

// ---- Documents ----------------------------------------------------------------------------------

const version = (fields: Models["noteVersion"]): Change => ({ kind: "noteVersion", id: newId(), fields });

export const createNote = (
  projectId: string | null,
  title: string,
  body: string,
  author: string,
  now: number,
  id = newId(),
  { parentId = null, template = false }: { readonly parentId?: string | null; readonly template?: boolean } = {},
): Changes => [
  { kind: "note", id, fields: { projectId, parentId, title, template, createdAt: now, deletedAt: null } },
  version({ noteId: id, parents: [], body, createdAt: now, author, superseded: false }),
];

/** Saves a note's text on top of the version it was edited from. */
export const saveNote = (
  noteId: string,
  parents: ReadonlyArray<string>,
  body: string,
  author: string,
  now: number,
): Changes => [version({ noteId, parents, body, createdAt: now, author, superseded: false })];

export const renameNote = (id: string, title: string): Changes => [{ kind: "note", id, fields: { title } }];

const withPages = (state: HubState, id: string): ReadonlyArray<string> => [id, ...pagesInside(state, id).map((page) => page.id)];

/** The pages inside a document go to the bin with it, at the same moment, and come back with it. */
export const removeNote = (state: HubState, id: string, now: number): Changes =>
  withPages(state, id).map((noteId) => ({ kind: "note", id: noteId, fields: { deletedAt: now } }));

export const restoreNote = (state: HubState, id: string): Changes => {
  const at = state.note.get(id)?.deletedAt ?? null;
  if (at === null) return [];
  const together = [...state.note.values()].filter((note) => note.deletedAt === at);
  const back = new Set([id]);
  for (let before = 0; before !== back.size; ) {
    before = back.size;
    for (const note of together) if (note.parentId !== null && back.has(note.parentId)) back.add(note.id);
  }
  return [...back].map((noteId) => ({ kind: "note", id: noteId, fields: { deletedAt: null } }));
};

/** Puts a document in another project or inside another document, with all its pages. */
export const moveNote = (
  state: HubState,
  id: string,
  to: { readonly projectId: string | null } | { readonly parentId: string },
): Changes => {
  const pages = withPages(state, id);
  const parent = "parentId" in to ? state.note.get(to.parentId) : undefined;
  if ("parentId" in to && (parent === undefined || pages.includes(parent.id))) return [];
  const projectId = "parentId" in to ? (parent?.projectId ?? null) : to.projectId;
  return pages.map((noteId) => ({
    kind: "note",
    id: noteId,
    fields: noteId === id ? { projectId, parentId: parent?.id ?? null } : { projectId },
  }));
};

/** Saves the text of a project's own page. It exists from the first time you write there. */
export const saveHome = (
  state: HubState,
  projectId: string,
  parents: ReadonlyArray<string>,
  body: string,
  author: string,
  now: number,
): Changes => {
  const id = homeId(projectId);
  const save = saveNote(id, parents, body, author, now);
  if (state.note.get(id)?.deletedAt === null) return save;
  return [
    { kind: "note", id, fields: { projectId, parentId: null, title: "", template: false, createdAt: now, deletedAt: null } },
    ...save,
  ];
};

/** Settles a conflict: the chosen text replaces every current version. */
export const resolveNote = (
  state: HubState,
  noteId: string,
  body: string,
  author: string,
  now: number,
): Changes => saveNote(noteId, noteVersions(state, noteId).map((item) => item.id), body, author, now);

/** Turns an Inbox entry that isn't work to do into a document. */
export const inboxToNote = (
  state: HubState,
  id: string,
  projectId: string | null,
  author: string,
  now: number,
): Changes => {
  const item = state.task.get(id);
  if (item === undefined) return [];
  const body = [item.details, ...item.links].filter((part) => part !== "").join("\n\n");
  return [...createNote(projectId, item.title, body, author, now), ...removeTask(id, now)];
};

// ---- Reminders and undo -------------------------------------------------------------------------

export const dueReminders = (state: HubState, today: string): ReadonlyArray<Rec<"task">> =>
  liveTasks(state).filter(
    (item) =>
      item.date !== null && item.date <= today && item.remindedFor !== item.date && item.place !== "done",
  );

export const markReminded = (items: ReadonlyArray<Rec<"task">>): Changes =>
  items.map((item) => task(item.id, { remindedFor: item.date }));

/** Changes that put everything back. New records go to the bin, because others may have seen them. */
export const inverse = (state: HubState, changes: Changes, now: number): Changes =>
  changes.flatMap((change): Changes => {
    const before = state[change.kind].get(change.id) as Record<string, unknown> | undefined;
    if (before !== undefined) {
      const fields = Object.fromEntries(Object.keys(change.fields).map((name) => [name, before[name]]));
      return [{ ...change, fields } as Change];
    }
    return change.kind === "task" || change.kind === "note" || change.kind === "project" || change.kind === "attachment" || change.kind === "link"
      ? [{ kind: change.kind, id: change.id, fields: { deletedAt: now } } as Change]
      : [];
  });

export const BIN_DAYS = 30;
export const ASK_AFTER_INBOX_DAYS = 14;
export const ASK_AFTER_QUIET_DAYS = 21;
export const STUCK_ON_DAY = 4;
export const tomorrow = (now: number): string => addDays(dayOf(now), 1);
