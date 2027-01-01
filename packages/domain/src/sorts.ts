/** Priorities, and the orders a project can show its Next list in. */
import { Priority, TaskSort } from "@hub/contracts/model";

import type { HubState, Rec } from "./state.ts";
import { bigOf } from "./tasks.ts";

type Task = Rec<"task">;

export const priorities = Priority.literals;
export const sorts = TaskSort.literals;

const rank = (task: Task): number => (task.priority === null ? priorities.length : priorities.indexOf(task.priority));

const comparisons: Record<Exclude<TaskSort, "manual">, (a: Task, b: Task) => number> = {
  priority: (a, b) => rank(a) - rank(b),
  date: (a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"),
  newest: (a, b) => b.createdAt - a.createdAt,
};

/**
 * Sorts tasks that are in the order you gave them, which still decides between equal ones. A sub-task
 * goes by its big task: its own place is a step of a plan, and no sorting changes that.
 */
export const sortTasks = (state: HubState, tasks: ReadonlyArray<Task>, sort: TaskSort): ReadonlyArray<Task> => {
  if (sort === "manual") return tasks;
  const compare = comparisons[sort];
  return [...tasks].sort((a, b) => compare(bigOf(state, a) ?? a, bigOf(state, b) ?? b));
};

export const sortOf = (state: HubState, projectId: string): TaskSort => state.project.get(projectId)?.sort ?? "manual";
