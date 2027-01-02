import { shortIdOf } from "@hub/domain/numbers";
import { hasPlan, isBig, isHandedOver } from "@hub/domain/tasks";
import type { TaskRec } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { createMenuController, MenuContextTrigger } from "@ui-sdk/react/menu";
import { ArrowDown, ArrowUp, ArrowUpRight, Bot, Computer, Box, Calendar, ChartGantt, FilePlus, GitFork, GitPullRequest, Hash, ListTree, Maximize2, Rocket, Tag, Trash2, Undo2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { PriorityIcon } from "~/components/priority-icon.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "~/components/ui/dropdown-menu.tsx";

import { askForDays, canMoveOn, cancel, copyShortId, dialog, finish, handOver, machinesFor, moveOn, moveTask, nameOfKey, putBack, remove, reopen, start, t3Keys, toToday, wishesOf } from "../actions.ts";
import { hub, useHubState } from "../hub.ts";
import { canMove } from "../ui/arrange.ts";
import { settleCursor } from "../ui/cursor.ts";
import type { KeyId } from "../ui/keys.ts";
import { useOpenTask } from "./TaskRow.tsx";

export interface TaskAction {
  readonly title: string;
  readonly icon: ReactNode;
  readonly run: () => void;
  readonly shortcut?: KeyId;
  /** Starts a new part of the menu. */
  readonly starts?: true;
  readonly deletes?: true;
}

const t3Icons = { t3: <Bot />, t3Worktree: <GitFork />, t3Full: <Rocket />, t3FullWorktree: <Rocket /> };

/** What you can do with a task right now. The right-click menu and the search box both list this. */
export const useTaskActions = (): ((task: TaskRec) => ReadonlyArray<TaskAction>) => {
  const openTask = useOpenTask();
  const navigate = useNavigate();
  return (task) => {
    const { place, handoff, pullRequest } = task;
    const isOver = place === "done";
    const shortId = shortIdOf(hub.store.state, task);
    const key = (shortcut: KeyId, icon: ReactNode, run: () => void, title = nameOfKey(hub.store.state, shortcut)): TaskAction => ({ title, icon, shortcut, run: () => { run(); settleCursor(); } });
    const link = (title: string, icon: ReactNode, url: string): TaskAction => ({ title, icon, run: () => void window.open(url, "_blank", "noreferrer") });
    return [
      isOver ? key("done", <Undo2 />, () => reopen(task), "Reopen") : key("done", <StatusIcon place="done" />, () => { openTask(undefined); finish(task); }),
      ...(place === "today" ? [] : [key("today", <StatusIcon place="today" />, () => toToday(task))]),
      ...(isOver || place === "t3" ? [] : [key("start", <StatusIcon place="t3" />, () => start(task))]),
      ...(isOver || isHandedOver(task) ? [] : t3Keys.map((each) => key(each, t3Icons[each], () => handOver(task, wishesOf(each))))),
      ...(isOver || isHandedOver(task) || machinesFor(task).length < 2
        ? []
        : machinesFor(task).map(({ id, name, isOff }) => ({ title: `Give to T3 Code on ${name}${isOff ? " (off)" : ""}`, icon: <Computer />, run: () => { handOver(task, {}, task.projectId, id); settleCursor(); } }))),
      ...(canMoveOn(task)
        ? machinesFor(task)
            .filter(({ id }) => id !== handoff?.deviceId)
            .map(({ id, name, isOff }) => ({ title: `Give it to ${name} instead${isOff ? " (off)" : ""}`, icon: <Computer />, run: () => moveOn(task, id) }))
        : []),
      ...(place === "today" || place === "t3" ? [key("putBack", <StatusIcon place="next" />, () => putBack(task))] : []),
      ...(isOver ? [] : [key("cancel", <StatusIcon place="canceled" />, () => { openTask(undefined); cancel(task); })]),
      ...(hasPlan(hub.store.state, task) ? [{ title: "Open as a page", icon: <Maximize2 />, starts: true as const, run: () => void navigate({ to: "/tasks/$taskId", params: { taskId: task.id } }) }] : []),
      { ...key("project", <Box />, () => dialog.set({ type: "project", taskId: task.id, after: "next" })), starts: true },
      ...(isOver || isBig(hub.store.state, task.id) ? [] : [key("into", <ListTree />, () => dialog.set({ type: "into", taskId: task.id }))]),
      ...(task.projectId === null ? [] : [key("labels", <Tag />, () => dialog.set({ type: "labels", taskId: task.id }))]),
      ...(isOver ? [] : [key("priority", <PriorityIcon priority={task.priority} />, () => dialog.set({ type: "priority", taskId: task.id }))]),
      { title: "Add a document", icon: <FilePlus />, run: () => dialog.set({ type: "add-document", taskId: task.id }) },
      ...(isOver ? [] : [key("date", <Calendar />, () => dialog.set({ type: "date", taskId: task.id }), task.date === null ? "Set a date" : "Change the date")]),
      ...(isOver || task.projectId === null ? [] : [key("plan", <ChartGantt />, () => askForDays(task))]),
      ...(canMove(task.id, -1) ? [key("moveUp", <ArrowUp />, () => moveTask(task, -1), "Move up")] : []),
      ...(canMove(task.id, 1) ? [key("moveDown", <ArrowDown />, () => moveTask(task, 1), "Move down")] : []),
      ...(handoff?.threadUrl == null ? [] : [link("Open thread", <ArrowUpRight />, handoff.threadUrl)]),
      ...(pullRequest === null ? (isOver ? [] : [{ title: "Link a pull request", icon: <GitPullRequest />, run: () => dialog.set({ type: "pull-request", taskId: task.id }) }]) : [link(`Open pull request #${pullRequest.number}`, <GitPullRequest />, pullRequest.url)]),
      ...(shortId === undefined ? [] : [{ title: `Copy ${shortId}`, icon: <Hash />, run: () => copyShortId(shortId) }]),
      { ...key("remove", <Trash2 />, () => { openTask(undefined); remove(task); }), starts: true, deletes: true },
    ];
  };
};

/** One menu for every row, so a long list stays light. */
const controller = createMenuController<string>();

/** Makes an element open its task's menu, on a right-click, a long press or Shift F10. */
export const TaskMenuArea = ({ taskId, ...props }: { readonly taskId: string } & Omit<ComponentProps<typeof MenuContextTrigger>, "controller" | "payload">) => (
  <MenuContextTrigger controller={controller} payload={taskId} {...props} />
);

export const TaskMenuItems = ({ taskId }: { readonly taskId: string }) => {
  const task = useHubState().task.get(taskId);
  const actionsFor = useTaskActions();
  if (task === undefined) return null;
  return actionsFor(task).map(({ title, icon, run, shortcut, starts, deletes }) => [
    starts && <DropdownMenuSeparator key={`before ${title}`} />,
    <DropdownMenuItem key={title} label={title} variant={deletes ? "destructive" : "default"} onSelect={run}>
      <span className="grid size-3.5 place-items-center text-fg-3">{icon}</span>
      <span className="flex-1 pr-6">{title}</span>
      {shortcut !== undefined && <KeyHint of={shortcut} />}
    </DropdownMenuItem>,
  ]);
};

export const TaskMenu = () => (
  <DropdownMenu controller={controller}>
    <DropdownMenuContent aria-label="Task">{({ payload }) => (typeof payload === "string" ? <TaskMenuItems taskId={payload} /> : null)}</DropdownMenuContent>
  </DropdownMenu>
);
