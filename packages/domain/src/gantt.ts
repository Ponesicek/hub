/** A project's tasks by when they're planned. */
import type { Period } from "@hub/contracts/model";

import { tasksByColumn } from "./board.ts";
import { isCanceled, type HubState, type Rec } from "./state.ts";
import { plannedOf, subTasks } from "./tasks.ts";

type Task = Rec<"task">;

export interface GanttTask {
  readonly task: Task;
  readonly planned: Period | undefined;
}
export interface GanttLine extends GanttTask {
  /** The sub-tasks of a big task, as the steps they are and not by when they're planned. */
  readonly parts: ReadonlyArray<GanttTask>;
}
export interface Gantt {
  /** What starts first comes first. */
  readonly planned: ReadonlyArray<GanttLine>;
  /** What isn't planned yet, in the order of the list. */
  readonly unplanned: ReadonlyArray<GanttLine>;
}

/** Every task of a project, or only those with a label. What's done is in it only if it was planned, and what's canceled never is. */
export const ganttOf = (state: HubState, projectId: string, labelId?: string): Gantt => {
  const { next, today, t3, done } = tasksByColumn(state, projectId, labelId);
  const withDays = (task: Task): GanttTask => ({ task, planned: plannedOf(state, task) });
  const isShown = ({ task, planned }: GanttTask) => !isCanceled(task) && (planned !== undefined || task.place !== "done");
  const lines = [...t3, ...today, ...next, ...done]
    .map(withDays)
    .filter(isShown)
    .map((line): GanttLine => ({ ...line, parts: subTasks(state, line.task.id).map(withDays).filter(isShown) }));
  return {
    planned: lines
      .filter(({ planned }) => planned !== undefined)
      .sort((a, b) => (a.planned?.from ?? "").localeCompare(b.planned?.from ?? "") || (a.planned?.until ?? "").localeCompare(b.planned?.until ?? "")),
    unplanned: lines.filter(({ planned }) => planned === undefined),
  };
};
