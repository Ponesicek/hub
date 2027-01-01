/** A project's tasks by where they are. The list and the board both show this. */
import { liveTasks } from "./rules.ts";
import { sortOf, sortTasks } from "./sorts.ts";
import type { HubState, Rec } from "./state.ts";
import { bigOf, statusOf, type Status } from "./tasks.ts";

type Task = Rec<"task">;

/** The columns of a board, in the order a task goes through them. */
export const columns = ["next", "today", "t3", "done", "canceled"] as const satisfies ReadonlyArray<Status>;
export type Column = (typeof columns)[number];

/**
 * Every task of a project, by where it is, or only those with a label. Sub-tasks aren't in it: their
 * big task stands for them, wherever they are furthest. What's over has the latest first.
 */
export const tasksByColumn = (state: HubState, projectId: string, labelId?: string): Readonly<Record<Column, ReadonlyArray<Task>>> => {
  const tasks = liveTasks(state).filter((task) => task.projectId === projectId && bigOf(state, task) === undefined && (labelId === undefined || task.labelIds.includes(labelId)));
  const inPlace = (place: Column) => tasks.filter((task) => statusOf(state, task) === place);
  const latestFirst = (place: Column) => inPlace(place).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  return {
    next: sortTasks(state, inPlace("next"), sortOf(state, projectId)),
    today: inPlace("today"),
    t3: inPlace("t3"),
    done: latestFirst("done"),
    canceled: latestFirst("canceled"),
  };
};
