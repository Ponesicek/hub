/** Labels of a project's tasks. Some have a date, and then say what those tasks are for. */
import { isCanceled, type HubState, type Rec } from "./state.ts";
import { bigOf, isBig, placeOf } from "./tasks.ts";

type Label = Rec<"label">;

/** What comes first in time, then those without a date in the order you made them. */
const bySoonest = (a: Label, b: Label): number =>
  (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.createdAt - b.createdAt || a.id.localeCompare(b.id);

export const labelsIn = (state: HubState, projectId: string): ReadonlyArray<Label> =>
  [...state.label.values()].filter((label) => label.projectId === projectId && label.deletedAt === null).sort(bySoonest);

/** The labels of a task. A sub-task has those of its big task, because it's work for the same thing. */
export const labelsOf = (state: HubState, task: Rec<"task">): ReadonlyArray<Label> =>
  (bigOf(state, task) ?? task).labelIds
    .flatMap((id) => state.label.get(id) ?? [])
    .filter((label) => label.deletedAt === null && label.projectId === task.projectId)
    .sort(bySoonest);

export interface LabelProgress {
  readonly done: number;
  /** A big task counts as its sub-tasks, and what you canceled doesn't count. */
  readonly all: number;
  /** It had work, and none of it is open. */
  readonly finished: boolean;
}

export const labelProgress = (state: HubState, id: string): LabelProgress => {
  const tasks = [...state.task.values()].filter((task) => task.deletedAt === null && labelsOf(state, task).some((label) => label.id === id));
  const steps = tasks.filter((task) => !isBig(state, task.id) && !isCanceled(task));
  return {
    done: steps.filter((task) => task.place === "done").length,
    all: steps.length,
    finished: tasks.length > 0 && tasks.every((task) => placeOf(state, task) === "done"),
  };
};
