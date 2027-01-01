/**
 * Big tasks. Any task with sub-tasks is one; nothing else marks it. There is one level: a sub-task
 * can't have its own.
 */
import type { Period, Place } from "@hub/contracts/model";

import { daysBetween, earliest, latest } from "./days.ts";
import { noteBody, planId, plainMarkdown } from "./notes.ts";
import { byOrder } from "./order.ts";
import { isCanceled, type HubState, type Rec } from "./state.ts";

type Task = Rec<"task">;

/** What the hub shows for a task. Canceled is a way to be over, and not a place of its own. */
export type Status = Place | "canceled";

/**
 * The big task a task is part of. Two devices can each put a task into the other's while apart. A
 * task inside a task that's inside another then stands on its own, on every device.
 */
export const bigOf = (state: HubState, task: Task): Task | undefined => {
  const big = task.parentId === null ? undefined : state.task.get(task.parentId);
  return big !== undefined && big.deletedAt === null && big.parentId === null && big.projectId === task.projectId ? big : undefined;
};

const groups = new WeakMap<object, ReadonlyMap<string, ReadonlyArray<Task>>>();

const byBig = (state: HubState): ReadonlyMap<string, ReadonlyArray<Task>> => {
  const known = groups.get(state.task);
  if (known !== undefined) return known;
  const map = new Map<string, Array<Task>>();
  for (const task of state.task.values()) {
    const big = task.deletedAt === null ? bigOf(state, task) : undefined;
    if (big === undefined) continue;
    const list = map.get(big.id);
    if (list === undefined) map.set(big.id, [task]);
    else list.push(task);
  }
  for (const list of map.values()) list.sort(byOrder);
  groups.set(state.task, map);
  return map;
};

const none: ReadonlyArray<Task> = [];
export const subTasks = (state: HubState, id: string): ReadonlyArray<Task> => byBig(state).get(id) ?? none;
export const openSubTasks = (state: HubState, id: string): ReadonlyArray<Task> => subTasks(state, id).filter((task) => task.place !== "done");
export const isBig = (state: HubState, id: string): boolean => subTasks(state, id).length > 0;

/** How many sub-tasks are done, and how many there are. Those you canceled don't count, and nothing for a task without any other. */
export const progressOf = (state: HubState, id: string): { readonly done: number; readonly all: number } | undefined => {
  const subs = subTasks(state, id).filter((task) => !isCanceled(task));
  return subs.length === 0 ? undefined : { done: subs.filter((task) => task.place === "done").length, all: subs.length };
};

/** Where a task is. A big one is wherever its sub-tasks are furthest, unless you said it's in progress as a whole. */
export const placeOf = (state: HubState, task: Task): Place => {
  if (!isBig(state, task.id)) return task.place;
  const open = openSubTasks(state, task.id);
  if (open.length === 0) return task.place === "today" ? "next" : task.place;
  if (task.place === "t3") return "t3";
  return (["t3", "today"] as const).find((place) => open.some((sub) => sub.place === place)) ?? "next";
};

/** Whether both days exist, and the last one isn't before the first. */
export const isPeriod = ({ from, until }: Period): boolean => daysBetween(from, until) >= 0;

/** The sub-tasks that decide when a big task is planned. What you canceled doesn't. */
export const plannedParts = (state: HubState, id: string): ReadonlyArray<Task> =>
  subTasks(state, id).filter((sub) => !isCanceled(sub) && sub.planned !== null && isPeriod(sub.planned));

/** When a task is planned. For a big one that's from its first planned sub-task until its last, if it has any. */
export const plannedOf = (state: HubState, task: Task): Period | undefined => {
  const parts = plannedParts(state, task.id).flatMap(({ planned }) => planned ?? []);
  if (parts.length > 0) return parts.reduce((all, part) => ({ from: earliest(all.from, part.from), until: latest(all.until, part.until) }));
  return task.planned !== null && isPeriod(task.planned) ? task.planned : undefined;
};

/** The same, with what you canceled apart from what's done. */
export const statusOf = (state: HubState, task: Task): Status => {
  const place = placeOf(state, task);
  return place === "done" && isCanceled(task) ? "canceled" : place;
};

/** T3 Code works on it, or will as soon as it can. Something you do yourself is in progress too, but without this. */
export const isHandedOver = (task: Task): boolean => task.place === "t3" && task.handoff !== null && task.handoff.status !== "failed";

/** Every sub-task that you didn't cancel is done but the task isn't, and you haven't said yet that there's more to come. */
export const mayBeFinished = (state: HubState, task: Task): boolean => {
  const subs = subTasks(state, task.id).filter((sub) => !isCanceled(sub));
  return subs.length > 0 && task.place !== "done" && subs.every((sub) => sub.place === "done" && (sub.doneAt ?? 0) >= (task.keptAt ?? 0));
};

/**
 * What a task says about itself, as Markdown. A big task has a plan, which is a document of its own;
 * until you write there, it's the details the task already had.
 */
export const planOf = (state: HubState, task: Task): string =>
  state.note.get(planId(task.id))?.deletedAt === null ? noteBody(state, planId(task.id)) : task.details;

/** The same without the hub's own marks, for elsewhere. */
export const plainPlan = (state: HubState, task: Task, picture?: (hash: string) => string | undefined): string =>
  state.note.has(planId(task.id)) ? plainMarkdown(state, planOf(state, task), picture) : task.details;

/** Whether a task shows a plan and sub-tasks instead of a few details. It can then also open as a page. */
export const hasPlan = (state: HubState, task: Task): boolean => isBig(state, task.id) || noteBody(state, planId(task.id)).trim() !== "";
