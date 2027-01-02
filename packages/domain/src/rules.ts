import type { Change, Handoff, Label, Models, NoteFormat, Period, Priority, Project, ProjectLink, PullRequest, Settings, Task } from "@hub/contracts/model";
import { SETTINGS_ID } from "@hub/contracts/model";

import { parseCapture } from "./capture.ts";
import { addDays, dayOf, daysBetween } from "./days.ts";
import { newId } from "./ids.ts";
import { homeId, noteVersions, pagesInside, planId } from "./notes.ts";
import { byOrder, orderAll, orderAt, orderAtEnd, orderAtStart, orderBetween } from "./order.ts";
import { sortOf, sortTasks } from "./sorts.ts";
import type { HubState, Rec } from "./state.ts";
import { bigOf, isBig, isHandedOver, openSubTasks, placeOf, plannedOf, plannedParts, subTasks } from "./tasks.ts";

/**
 * Every action the hub knows, as pure functions from the state to a list of changes. The browser
 * runs them for the user and the device server for its background work.
 */
export type Changes = ReadonlyArray<Change>;

const task = (id: string, fields: Partial<Task>): Change => ({ kind: "task", id, fields });
const project = (id: string, fields: Partial<Project>): Change => ({ kind: "project", id, fields });

// ---- Lists --------------------------------------------------------------------------------------

export const settingsOf = (state: HubState): Settings =>
  state.settings.get(SETTINGS_ID) ?? { todayLimit: 3, asksAboutQuietProjects: true, goesUntil: "merged", profiles: [] };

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

/** What you can start on, in the order the project shows. The sub-tasks of a big task stand in its place, unless T3 Code has all of it. */
export const nextUp = (state: HubState, projectId: string): ReadonlyArray<Rec<"task">> =>
  sortTasks(state, liveTasks(state).filter((item) => item.projectId === projectId), sortOf(state, projectId)).flatMap((item) => {
    if (bigOf(state, item) !== undefined) return [];
    const open = openSubTasks(state, item.id);
    if (open.length > 0) return isHandedOver(item) ? [] : open.filter((sub) => sub.place === "next");
    return placeOf(state, item) === "next" ? [item] : [];
  });

export const todayTasks = (state: HubState): ReadonlyArray<Rec<"task">> =>
  liveTasks(state)
    .filter((item) => item.place === "today" && !isDropped(state, item.projectId) && !isBig(state, item.id))
    // Without a position it came in before Today had them, so it's older than those that have one.
    .sort((a, b) => compareText(a.todayOrder ?? "", b.todayOrder ?? "") || compareText(a.todaySince ?? "", b.todaySince ?? "") || byOrder(a, b));

/** As computers compare text, which is what the positions are made for. */
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const inToday = (state: HubState): ReadonlyArray<{ readonly id: string; readonly order: string }> =>
  todayTasks(state).map((item) => ({ id: item.id, order: item.todayOrder ?? "" }));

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
  readonly labelIds?: ReadonlyArray<string>;
  readonly priority?: Priority | null;
  /** The bigger task it's part of. It then goes in that one's project. */
  readonly parentId?: string | null;
}

/** A big task isn't in Today itself, only its sub-tasks are. */
const leaveToday = (state: HubState, item: Rec<"task">): Changes => (item.place === "today" ? putBack(state, item.id) : []);

export const createTask = (state: HubState, input: NewTask, now: number, id = newId()): Changes => {
  const big = input.parentId == null ? undefined : state.task.get(input.parentId);
  const projectId = big === undefined ? (input.projectId ?? null) : big.projectId;
  // The first step of something you picked for today is for today too.
  const forToday = big?.place === "today" && !isBig(state, big.id);
  return [
    ...(big === undefined ? [] : leaveToday(state, big)),
    task(id, {
      title: input.title,
      details: input.details ?? "",
      links: input.links ?? [],
      place: projectId === null ? "inbox" : forToday ? "today" : "next",
      projectId,
      parentId: big?.id ?? null,
      order: orderAtEnd(projectId === null ? [] : nextTasks(state, projectId)),
      date: null,
      remindedFor: null,
      planned: null,
      todaySince: forToday ? big.todaySince : null,
      todayOrder: forToday ? big.todayOrder : null,
      priority: input.priority ?? null,
      keptAt: null,
      noteId: input.noteId ?? null,
      documentIds: input.documentIds ?? [],
      labelIds: input.labelIds ?? [],
      handoff: null,
      pullRequest: null,
      createdAt: now,
      doneAt: null,
      canceledAt: null,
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

/**
 * Gives a task another project. Only one from the Inbox moves to Next; the others stay where they
 * are. A big task takes its sub-tasks and plan along, and a sub-task leaves its big task.
 */
export const changeProject = (state: HubState, id: string, projectId: string): Changes => {
  const item = state.task.get(id);
  if (item === undefined || item.projectId === projectId) return [];
  if (item.place === "inbox") return moveToNext(state, id, projectId);
  return [
    task(id, { projectId, parentId: null, ...(item.place === "next" ? { order: orderAtEnd(nextTasks(state, projectId)) } : {}) }),
    ...subTasks(state, id).map((sub) => task(sub.id, { projectId })),
    ...(state.note.has(planId(id)) ? [{ kind: "note", id: planId(id), fields: { projectId } } as const] : []),
  ];
};

/** Whether a task can become part of another: there's one level, and only inside a project. */
export const fitsInto = (state: HubState, item: Rec<"task">, big: Rec<"task">): boolean =>
  item.id !== big.id && big.deletedAt === null && big.projectId !== null && bigOf(state, big) === undefined && !isBig(state, item.id);

/** Makes a task part of a bigger one, at the end. */
export const putInto = (state: HubState, id: string, bigId: string): Changes => {
  const item = state.task.get(id);
  const big = state.task.get(bigId);
  if (item === undefined || big === undefined || !fitsInto(state, item, big) || bigOf(state, item)?.id === bigId) return [];
  return [
    ...leaveToday(state, big),
    ...(big.parentId === null ? [] : [task(bigId, { parentId: null })]),
    task(id, {
      parentId: bigId,
      projectId: big.projectId,
      order: orderAtEnd([...nextTasks(state, big.projectId ?? ""), ...subTasks(state, bigId)].sort(byOrder)),
      ...(item.place === "inbox" ? { place: "next" as const, date: null } : {}),
    }),
  ];
};

/** Takes a task out of its big task. It goes right after it. */
export const takeOut = (state: HubState, id: string): Changes => {
  const item = state.task.get(id);
  const big = item === undefined ? undefined : bigOf(state, item);
  if (big === undefined) return [];
  const others = liveTasks(state).filter((other) => other.projectId === big.projectId && bigOf(state, other) === undefined);
  return [task(id, { parentId: null, order: orderBetween(big.order, others[others.indexOf(big) + 1]?.order ?? null) })];
};

/** Back from Today: to the top of Next, because it was already chosen once. */
export const putBack = (state: HubState, id: string): Changes => {
  const item = state.task.get(id);
  if (item === undefined) return [];
  if (item.projectId === null) return [task(id, { place: "inbox", todaySince: null, doneAt: null })];
  const others = nextTasks(state, item.projectId).filter((other) => other.id !== id);
  return [task(id, { place: "next", order: orderAtStart(others), todaySince: null, doneAt: null })];
};

/** The same for all of a big task. It's wherever its sub-tasks are, so they go back too, and stay in their order. */
export const putAllBack = (state: HubState, id: string): Changes => [
  ...putBack(state, id),
  ...openSubTasks(state, id).filter((sub) => sub.place !== "next").map((sub) => task(sub.id, { place: "next", todaySince: null })),
];

/** Moves a task to another place in a list, which has the tasks in the order you gave them. */
export const reorder = (list: ReadonlyArray<Rec<"task">>, id: string, to: number): Changes =>
  orderAt(list, id, to).map((item) => task(item.id, { order: item.order }));

/** The same in Today, which has an order of its own. */
export const reorderToday = (state: HubState, id: string, to: number): Changes => {
  const list = inToday(state);
  // The first time all of them get a position, because those from before Today had them need one too.
  if (list.some((item) => item.order === "")) {
    const ids = list.map((item) => item.id).filter((other) => other !== id);
    ids.splice(to, 0, id);
    return orderAll(ids).map((item) => task(item.id, { todayOrder: item.order }));
  }
  return orderAt(list, id, to).map((item) => task(item.id, { todayOrder: item.order }));
};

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
    todayOrder: orderAtEnd(inToday(state).filter((item) => item.order !== "")),
    doneAt: null,
    date: null,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
  }),
];

/** You work on it yourself. A hand-over that hasn't started is off; a thread that has stays with the task. */
export const start = (state: HubState, id: string): Changes => {
  const item = state.task.get(id);
  if (item === undefined) return [];
  const waits = item.handoff !== null && item.handoff.status !== "started";
  return [task(id, { place: "t3", todaySince: null, doneAt: null, ...(waits ? { handoff: null } : {}) })];
};

/** Ends a task, and the sub-tasks of it that are still open. */
const close = (state: HubState, id: string, now: number, canceledAt: number | null): Changes =>
  [id, ...openSubTasks(state, id).map((sub) => sub.id)].map((each) => task(each, { place: "done", doneAt: now, canceledAt, todaySince: null }));

/** Finishing a big task finishes what's left of it. */
export const complete = (state: HubState, id: string, now: number): Changes => close(state, id, now, null);

/** You won't do it. Of a big task, the sub-tasks that are done stay done. */
export const cancel = (state: HubState, id: string, now: number): Changes => close(state, id, now, now);

export const editTask = (
  id: string,
  fields: Partial<Pick<Task, "title" | "details" | "links" | "documentIds" | "labelIds" | "priority" | "date" | "planned">>,
): Changes => [task(id, fields)];

/** Plans a task for other days. A big task that goes by its sub-tasks takes them along, and keeps its length. */
export const planTask = (state: HubState, id: string, planned: Period | null): Changes => {
  const item = state.task.get(id);
  const before = item === undefined ? undefined : plannedOf(state, item);
  const parts = plannedParts(state, id);
  if (parts.length === 0) return before?.from === planned?.from && before?.until === planned?.until ? [] : [task(id, { planned })];
  if (planned === null || before === undefined || before.from === planned.from) return [];
  const days = daysBetween(before.from, planned.from);
  return parts.flatMap((part) => (part.planned === null ? [] : [task(part.id, { planned: { from: addDays(part.planned.from, days), until: addDays(part.planned.until, days) } })]));
};

export const snooze = (id: string, date: string): Changes => [task(id, { date })];
export const keep = (id: string, now: number): Changes => [task(id, { keptAt: now })];

/** Sub-tasks go to the bin with their big task, at the same moment, and come back with it. */
export const removeTask = (state: HubState, id: string, now: number): Changes =>
  [id, ...subTasks(state, id).map((sub) => sub.id)].map((each) => task(each, { deletedAt: now }));
export const restoreTask = (state: HubState, id: string): Changes => {
  const at = state.task.get(id)?.deletedAt ?? null;
  const together = at === null ? [] : [...state.task.values()].filter((item) => item.parentId === id && item.deletedAt === at);
  return [id, ...together.map((sub) => sub.id)].map((each) => task(each, { deletedAt: null }));
};

/**
 * Splits a task that got stuck: each line becomes a sub-task in Next. A sub-task can't have its own,
 * so its parts replace it.
 */
export const splitTask = (state: HubState, id: string, titles: ReadonlyArray<string>, now: number): Changes => {
  const item = state.task.get(id);
  const names = titles.map((title) => title.trim()).filter((title) => title !== "");
  if (item === undefined || names.length === 0) return [];
  const replaces = item.projectId === null || bigOf(state, item) !== undefined;
  const others = item.projectId === null ? [] : nextTasks(state, item.projectId);
  let before: string | null = null;
  const after = others[0]?.order ?? null;
  const parts = names.flatMap((title) => {
    const [created] = createTask(state, { title, projectId: item.projectId, noteId: replaces ? item.noteId : null, documentIds: replaces ? item.documentIds : [], priority: replaces ? item.priority : null }, now);
    if (created?.kind !== "task") return [];
    before = orderBetween(before, after);
    return [task(created.id, { ...created.fields, order: before, parentId: replaces ? item.parentId : id })];
  });
  return [...(replaces ? removeTask(state, id, now) : leaveToday(state, item)), ...parts];
};

// ---- T3 Code ------------------------------------------------------------------------------------

/** The devices that have the project's folder, the one where it was chosen last first. Hidden ones aren't among them. */
export const devicesFor = (state: HubState, projectId: string | null): ReadonlyArray<string> =>
  [...state.checkout.values()]
    .filter((item) => item.projectId === projectId && item.path !== "" && (state.device.get(item.deviceId)?.hiddenAt ?? null) === null)
    .sort((a, b) => b.chosenAt - a.chosenAt)
    .map((item) => item.deviceId);

/**
 * Which device starts the thread: the project's usual one, else this one, else the latest that has
 * the folder. One that's known to be off comes last. Undefined stands for a device that can't say.
 */
export const deviceFor = (
  state: HubState,
  projectId: string | null,
  thisDevice: string | null,
  isOn: (deviceId: string) => boolean | undefined = () => undefined,
): string | undefined => {
  const usual = projectId === null ? null : (state.project.get(projectId)?.usualDeviceId ?? null);
  const devices = devicesFor(state, projectId);
  const inOrder = [...devices.filter((id) => id === usual), ...devices.filter((id) => id === thisDevice), ...devices];
  // You're at this one, so it's on, whatever the home hub heard last.
  return inOrder.find((id) => id === thisDevice || isOn(id) !== false) ?? inOrder[0];
};

export const hideDevice = (id: string, hiddenAt: number | null): Changes => [{ kind: "device", id, fields: { hiddenAt } }];

/** What you can ask for when you give a task to T3 Code. */
export type HandoffWishes = Pick<Handoff, "worktree" | "until">;

/** `from` is the device whose own hub this is pressed on. */
export const handOver = (id: string, deviceId: string, now: number, { worktree = false, until }: HandoffWishes = {}, from: string | null = null): Changes => [
  task(id, {
    place: "t3",
    todaySince: null,
    doneAt: null,
    pullRequest: null,
    handoff: { deviceId, status: "queued", requestedAt: now, threadId: null, threadUrl: null, problem: null, worktree, ...(from === null ? {} : { from }), ...(until === undefined ? {} : { until }) },
  }),
];

export const updateHandoff = (
  item: Rec<"task">,
  fields: Partial<Handoff>,
): Changes => (item.handoff === null ? [] : [task(item.id, { handoff: { ...item.handoff, ...fields } })]);

/** Links a pull request to a task, or none. It counts as open until a computer has looked. */
export const linkPullRequest = (state: HubState, id: string, found: Omit<PullRequest, "state"> | null): Changes => {
  const item = state.task.get(id);
  if (item === undefined || item.pullRequest?.url === found?.url) return [];
  return [task(id, { pullRequest: found === null ? null : { ...found, state: "open" } })];
};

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
        ? complete(state, item.id, now)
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
    sort: "manual",
    createdAt: now,
    deletedAt: null,
    ...input,
  }),
];

export const editProject = (id: string, fields: Partial<Project>): Changes => [project(id, fields)];

/**
 * Moves a project to another place in a list, which may be only some of them: those of a profile, or the
 * paused ones. It goes right beside the one it passes, so the ones you don't see keep their places.
 */
export const reorderProject = (state: HubState, list: ReadonlyArray<Rec<"project">>, id: string, to: number): Changes => {
  const from = list.findIndex((item) => item.id === id);
  const passed = list[to];
  if (from === -1 || passed === undefined || from === to) return [];
  const all = [...state.project.values()].sort(byOrder);
  const place = all.filter((item) => item.id !== id).findIndex((item) => item.id === passed.id) + (to > from ? 1 : 0);
  return orderAt(all, id, place).map((item) => project(item.id, { order: item.order }));
};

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
  const top = nextUp(state, id)[0];
  return [
    ...resumeProject(id, now),
    ...(top === undefined || todayIsFull(state) ? [] : putInToday(state, top.id, now)),
  ];
};

export const chooseFolder = (projectId: string, deviceId: string, path: string, now: number): Changes => [
  { kind: "checkout", id: `${projectId}:${deviceId}`, fields: { projectId, deviceId, path, chosenAt: now } },
];

export const editSettings = (state: HubState, fields: Partial<Settings>): Changes => {
  // The first time it needs all of them. After that the others stay out of it, or this would undo what another device just changed.
  const { todayLimit, asksAboutQuietProjects, goesUntil } = settingsOf(state);
  const first = state.settings.has(SETTINGS_ID) ? {} : { todayLimit, asksAboutQuietProjects, goesUntil };
  return [{ kind: "settings", id: SETTINGS_ID, fields: { ...first, ...fields } }];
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

export const createLabel = (projectId: string, fields: Pick<Label, "name" | "color" | "date">, now: number, id = newId()): Changes => [
  { kind: "label", id, fields: { projectId, ...fields, createdAt: now, deletedAt: null } },
];
export const editLabel = (id: string, fields: Partial<Pick<Label, "name" | "color" | "date" | "deletedAt">>): Changes => [
  { kind: "label", id, fields },
];

// ---- Documents ----------------------------------------------------------------------------------

const version = (fields: Models["noteVersion"]): Change => ({ kind: "noteVersion", id: newId(), fields });

export const createNote = (
  projectId: string | null,
  title: string,
  body: string,
  author: string,
  now: number,
  id = newId(),
  { parentId = null, template = false, format = "markdown" }: { readonly parentId?: string | null; readonly template?: boolean; readonly format?: NoteFormat } = {},
): Changes => [
  { kind: "note", id, fields: { projectId, parentId, taskId: null, title, template, format, createdAt: now, deletedAt: null } },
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

/** For a document that has no text yet: nothing turns one kind of text into the other. */
export const setNoteFormat = (id: string, format: NoteFormat): Changes => [{ kind: "note", id, fields: { format } }];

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

/** Saves a page that belongs to something else. It exists from the first time you write there. */
const saveOwned = (
  state: HubState,
  id: string,
  owner: Pick<Models["note"], "projectId" | "taskId">,
  parents: ReadonlyArray<string>,
  body: string,
  author: string,
  now: number,
): Changes => {
  const save = saveNote(id, parents, body, author, now);
  if (state.note.get(id)?.deletedAt === null) return save;
  return [
    { kind: "note", id, fields: { ...owner, parentId: null, title: "", template: false, format: "markdown", createdAt: now, deletedAt: null } },
    ...save,
  ];
};

/** Saves the text of a project's own page. */
export const saveHome = (
  state: HubState,
  projectId: string,
  parents: ReadonlyArray<string>,
  body: string,
  author: string,
  now: number,
): Changes => saveOwned(state, homeId(projectId), { projectId, taskId: null }, parents, body, author, now);

/** Saves a big task's plan. It starts from the task's details and then replaces them. */
export const savePlan = (
  state: HubState,
  taskId: string,
  parents: ReadonlyArray<string>,
  body: string,
  author: string,
  now: number,
): Changes => {
  const item = state.task.get(taskId);
  if (item === undefined) return [];
  return [
    ...saveOwned(state, planId(taskId), { projectId: item.projectId, taskId }, parents, body, author, now),
    ...(item.details === "" ? [] : [task(taskId, { details: "" })]),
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
  return [...createNote(projectId, item.title, body, author, now), ...removeTask(state, id, now)];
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
    // Settings that nobody changed yet aren't stored, but they do have values.
    const before = (change.kind === "settings" ? settingsOf(state) : state[change.kind].get(change.id)) as Record<string, unknown> | undefined;
    if (before !== undefined) {
      const fields = Object.fromEntries(Object.keys(change.fields).map((name) => [name, before[name]]));
      return [{ ...change, fields } as Change];
    }
    return change.kind === "task" || change.kind === "note" || change.kind === "project" || change.kind === "attachment" || change.kind === "link" || change.kind === "label"
      ? [{ kind: change.kind, id: change.id, fields: { deletedAt: now } } as Change]
      : [];
  });

export const BIN_DAYS = 30;
export const ASK_AFTER_INBOX_DAYS = 14;
export const ASK_AFTER_QUIET_DAYS = 21;
export const STUCK_ON_DAY = 4;
export const tomorrow = (now: number): string => addDays(dayOf(now), 1);
