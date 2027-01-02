import { NamedColor, type ProjectColor } from "@hub/contracts/model";

import { addDays, dayOf, daysBetween, startOfWeek } from "./days.ts";
import { documentsOf, homeId, isOwned, noteBody, noteVersions, titleOf, wordsOf } from "./notes.ts";
import { taskByShortId } from "./numbers.ts";
import { byOrder } from "./order.ts";
import {
  ASK_AFTER_INBOX_DAYS,
  ASK_AFTER_QUIET_DAYS,
  BIN_DAYS,
  isActive,
  isDropped,
  liveTasks,
  nextUp,
  settingsOf,
  STUCK_ON_DAY,
  todayTasks,
} from "./rules.ts";
import { isCanceled, type HubState, type Rec } from "./state.ts";
import { openSubTasks, placeOf, planOf, statusOf } from "./tasks.ts";

export type TaskRec = Rec<"task">;
export type ProjectRec = Rec<"project">;

export const WEEKS_SHOWN = 12;

/** One thing that happened in a project, for its history. */
export interface HistoryItem {
  readonly id: string;
  readonly at: number;
  readonly type: "task" | "commit" | "pull-request";
  readonly title: string;
  readonly url: string | null;
  readonly taskId: string | null;
}

export interface Activity {
  readonly lastWorkedAt: number;
  readonly open: number;
  readonly inT3: number;
  readonly history: ReadonlyArray<HistoryItem>;
  /** When something counted as work, for the weekly bars. */
  readonly moments: ReadonlyArray<number>;
}

const activities = new WeakMap<object, WeakMap<object, WeakMap<object, ReadonlyMap<string, Activity>>>>();

/** What happened in each project. Remembered until tasks, commits or notes change. */
export const activityOf = (state: HubState): ReadonlyMap<string, Activity> => {
  const byCommit = activities.get(state.task) ?? new WeakMap();
  activities.set(state.task, byCommit);
  const byVersion = byCommit.get(state.commit) ?? new WeakMap();
  byCommit.set(state.commit, byVersion);
  const known = byVersion.get(state.noteVersion);
  if (known !== undefined && known.size === state.project.size) return known;

  const all = new Map<
    string,
    { open: number; inT3: number; history: Array<HistoryItem>; moments: Array<number>; last: number }
  >();
  for (const project of state.project.values()) {
    all.set(project.id, { open: 0, inT3: 0, history: [], moments: [], last: project.createdAt });
  }
  const worked = (projectId: string, at: number) => {
    const item = all.get(projectId);
    if (item === undefined) return;
    item.moments.push(at);
    item.last = Math.max(item.last, at);
  };
  for (const task of liveTasks(state)) {
    const item = task.projectId === null ? undefined : all.get(task.projectId);
    if (item === undefined || task.projectId === null) continue;
    if (task.place === "t3") item.inT3 += 1;
    if (placeOf(state, task) !== "done") {
      // A big task counts as what's left of it.
      if (openSubTasks(state, task.id).length === 0) item.open += 1;
      continue;
    }
    if (isCanceled(task)) continue;
    const at = task.doneAt ?? task.createdAt;
    worked(task.projectId, at);
    item.history.push({
      id: task.id,
      at,
      type: task.pullRequest === null ? "task" : "pull-request",
      title: task.pullRequest === null ? task.title : `${task.title} (#${task.pullRequest.number})`,
      url: task.pullRequest?.url ?? null,
      taskId: task.id,
    });
  }
  for (const commit of state.commit.values()) {
    worked(commit.projectId, commit.at);
    all.get(commit.projectId)?.history.push({
      id: commit.id,
      at: commit.at,
      type: "commit",
      title: commit.subject,
      url: null,
      taskId: null,
    });
  }
  for (const note of state.note.values()) {
    const newest = note.deletedAt === null ? noteVersions(state, note.id)[0] : undefined;
    if (newest !== undefined && note.projectId !== null && !note.template) worked(note.projectId, newest.createdAt);
  }
  const result = new Map(
    [...all].map(([id, item]) => [
      id,
      {
        lastWorkedAt: item.last,
        open: item.open,
        inT3: item.inT3,
        history: item.history.sort((a, b) => b.at - a.at),
        moments: item.moments,
      },
    ]),
  );
  byVersion.set(state.noteVersion, result);
  return result;
};

/** How much was done in each of the last 12 weeks, oldest first. */
export const weeklyWork = (moments: ReadonlyArray<number>, today: string): ReadonlyArray<number> => {
  const first = addDays(startOfWeek(today), -7 * (WEEKS_SHOWN - 1));
  const weeks = Array.from({ length: WEEKS_SHOWN }, () => 0);
  for (const at of moments) {
    const index = Math.floor(daysBetween(first, dayOf(at)) / 7);
    if (index >= 0 && index < WEEKS_SHOWN) weeks[index] = (weeks[index] ?? 0) + 1;
  }
  return weeks;
};

export const visibleProjects = (state: HubState): ReadonlyArray<ProjectRec> =>
  [...state.project.values()].filter((project) => project.deletedAt === null).sort(byOrder);

/** The colour used least, so neighbours look different. */
export const freeColor = (used: ReadonlyArray<{ readonly color: ProjectColor }>): ProjectColor =>
  [...NamedColor.literals].sort(
    (a, b) => used.filter((item) => item.color === a).length - used.filter((item) => item.color === b).length,
  )[0] ?? "coral";

export const activeProjects = (state: HubState, today: string): ReadonlyArray<ProjectRec> =>
  visibleProjects(state).filter((project) => isActive(project, today));

export interface TodayView {
  readonly slots: ReadonlyArray<{ readonly task: TaskRec; readonly day: number; readonly stuck: boolean }>;
  readonly free: number;
  readonly inT3: ReadonlyArray<TaskRec>;
  readonly next: ReadonlyArray<{ readonly project: ProjectRec; readonly tasks: ReadonlyArray<TaskRec> }>;
  readonly quiet: ReadonlyArray<{ readonly project: ProjectRec; readonly days: number }>;
}

export const todayView = (state: HubState, today: string): TodayView => {
  const settings = settingsOf(state);
  const active = activeProjects(state, today);
  const activity = activityOf(state);
  const slots = todayTasks(state).map((task) => {
    const day = task.todaySince === null ? 1 : Math.max(1, daysBetween(task.todaySince, today) + 1);
    return { task, day, stuck: day >= STUCK_ON_DAY };
  });
  const tasks = liveTasks(state);
  return {
    slots,
    free: settings.todayLimit === null ? 1 : Math.max(0, settings.todayLimit - slots.length),
    inT3: tasks.filter((task) => task.place === "t3" && !isDropped(state, task.projectId)),
    next: active
      .map((project) => ({
        project,
        tasks: nextUp(state, project.id).slice(0, 2),
      }))
      .filter((group) => group.tasks.length > 0),
    quiet: !settings.asksAboutQuietProjects
      ? []
      : active
          .map((project) => {
            const last = Math.max(activity.get(project.id)?.lastWorkedAt ?? 0, project.quietAnsweredAt ?? 0);
            return { project, days: daysBetween(dayOf(last), today) };
          })
          .filter((item) => item.days >= ASK_AFTER_QUIET_DAYS),
  };
};

export interface InboxView {
  readonly tasks: ReadonlyArray<TaskRec>;
  readonly hidden: ReadonlyArray<TaskRec>;
}

export const inboxView = (state: HubState, today: string): InboxView => {
  const inbox = liveTasks(state)
    .filter((task) => task.place === "inbox")
    .sort((a, b) => a.createdAt - b.createdAt);
  return {
    tasks: inbox.filter((task) => task.date === null || task.date <= today),
    hidden: inbox.filter((task) => task.date !== null && task.date > today),
  };
};

/** Old Inbox entries ask whether they're still wanted. */
export const isOldInboxTask = (task: TaskRec, today: string): boolean =>
  daysBetween(dayOf(Math.max(task.createdAt, task.keptAt ?? 0)), today) >= ASK_AFTER_INBOX_DAYS;

export const taskAttachments = (state: HubState, taskId: string): ReadonlyArray<Rec<"attachment">> =>
  [...state.attachment.values()]
    .filter((item) => item.taskId === taskId && item.deletedAt === null)
    .sort((a, b) => a.createdAt - b.createdAt);

/** The pictures that can still be seen or brought back, by hash. What belonged to something long deleted isn't among them. */
export const keptPictures = (state: HubState, now: number): ReadonlySet<string> => {
  const since = now - BIN_DAYS * 86_400_000;
  const isGone = (item: { readonly deletedAt: number | null } | undefined) => item !== undefined && item.deletedAt !== null && item.deletedAt < since;
  const isOwnerGone = (owner: TaskRec | Rec<"note"> | undefined) =>
    isGone(owner) || (owner?.projectId != null && isGone(state.project.get(owner.projectId)));
  return new Set(
    [...state.attachment.values()]
      .filter((item) => !isGone(item) && !isOwnerGone(state.task.get(item.taskId ?? "")) && !isOwnerGone(state.note.get(item.noteId ?? "")))
      .map((item) => item.hash),
  );
};

export interface BinItem {
  readonly kind: "task" | "note" | "project";
  readonly id: string;
  readonly title: string;
  readonly deletedAt: number;
}

export const binView = (state: HubState, now: number): ReadonlyArray<BinItem> => {
  const since = now - BIN_DAYS * 86_400_000;
  const items: Array<BinItem> = [];
  const add = (kind: BinItem["kind"], id: string, title: string, deletedAt: number | null) => {
    if (deletedAt !== null && deletedAt > since) items.push({ kind, id, title, deletedAt });
  };
  for (const task of state.task.values()) {
    // What went to the bin inside something else comes back with it, so it isn't listed.
    const big = task.parentId === null ? undefined : state.task.get(task.parentId);
    if (big === undefined || big.deletedAt !== task.deletedAt) add("task", task.id, task.title, task.deletedAt);
  }
  for (const note of state.note.values()) {
    const around = note.parentId === null ? undefined : state.note.get(note.parentId);
    if (isOwned(note.id) || (around !== undefined && around.deletedAt === note.deletedAt)) continue;
    add("note", note.id, titleOf(note), note.deletedAt);
  }
  for (const project of state.project.values()) add("project", project.id, project.name, project.deletedAt);
  return items.sort((a, b) => b.deletedAt - a.deletedAt);
};

export interface SearchResult {
  readonly kind: "task" | "note" | "project";
  readonly id: string;
  readonly title: string;
  readonly projectId: string | null;
  readonly place: string;
}

/** Finds everything containing all the typed words. Titles that start with them come first, and a task's short id before anything else. */
export const search = (state: HubState, query: string, limit = 30): ReadonlyArray<SearchResult> => {
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "");
  if (terms.length === 0) return [];
  const found: Array<{ result: SearchResult; score: number }> = [];
  const consider = (result: SearchResult, body: string, weight: number) => {
    const title = result.title.toLowerCase();
    if (terms.every((term) => title.includes(term))) {
      found.push({ result, score: (title.startsWith(terms[0] ?? "") ? 0 : 10) + weight });
      return;
    }
    const text = `${title}\n${body.toLowerCase()}`;
    if (terms.every((term) => text.includes(term))) found.push({ result, score: 20 + weight });
  };
  for (const project of visibleProjects(state)) {
    consider(
      { kind: "project", id: project.id, title: project.name, projectId: project.id, place: project.status },
      `${project.goal}\n${noteBody(state, homeId(project.id))}`,
      0,
    );
  }
  const named = taskByShortId(state, query);
  for (const task of liveTasks(state)) {
    const result: SearchResult = { kind: "task", id: task.id, title: task.title, projectId: task.projectId, place: statusOf(state, task) };
    if (task === named) found.push({ result, score: -1 });
    else consider(result, planOf(state, task), task.place === "done" ? 5 : 1);
  }
  for (const { note } of documentsOf(state).byId.values()) {
    const body = noteBody(state, note.id);
    consider({ kind: "note", id: note.id, title: titleOf(note), projectId: note.projectId, place: "note" }, note.format === "html" ? wordsOf(body) : body, 2);
  }
  return found
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((item) => item.result);
};
