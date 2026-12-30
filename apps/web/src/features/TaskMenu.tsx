import type { TaskRec } from "@hub/domain/views";
import { createMenuController, MenuContextTrigger } from "@ui-sdk/react/menu";
import { ArrowUpRight, Box, Calendar, GitPullRequest, Trash2, Undo2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "~/components/ui/dropdown-menu.tsx";

import { dialog, finish, handOver, putBack, remove, reopen, toToday } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { settleCursor } from "../ui/cursor.ts";
import { keys, type KeyId } from "../ui/keys.ts";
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

/** What you can do with a task right now. The right-click menu and the search box both list this. */
export const useTaskActions = (): ((task: TaskRec) => ReadonlyArray<TaskAction>) => {
  const openTask = useOpenTask();
  return (task) => {
    const { place, handoff, pullRequest } = task;
    const isOver = place === "done";
    const key = (shortcut: KeyId, icon: ReactNode, run: () => void, title = keys[shortcut].name): TaskAction => ({ title, icon, shortcut, run: () => { run(); settleCursor(); } });
    const link = (title: string, icon: ReactNode, url: string): TaskAction => ({ title, icon, run: () => void window.open(url, "_blank", "noreferrer") });
    return [
      isOver ? key("done", <Undo2 />, () => reopen(task), "Reopen") : key("done", <StatusIcon place="done" />, () => { openTask(undefined); finish(task); }),
      ...(place === "today" ? [] : [key("today", <StatusIcon place="today" />, () => toToday(task))]),
      ...(isOver || (place === "t3" && handoff?.status !== "failed") ? [] : [key("t3", <StatusIcon place="t3" />, () => handOver(task))]),
      ...(place === "today" || place === "t3" ? [key("putBack", <StatusIcon place="next" />, () => putBack(task))] : []),
      { ...key("project", <Box />, () => dialog.set({ type: "project", taskId: task.id, after: "next" })), starts: true },
      ...(isOver ? [] : [key("date", <Calendar />, () => dialog.set({ type: "date", taskId: task.id }), task.date === null ? "Set a date" : "Change the date")]),
      ...(handoff?.threadUrl == null ? [] : [link("Open thread", <ArrowUpRight />, handoff.threadUrl)]),
      ...(pullRequest === null ? [] : [link(`Open pull request #${pullRequest.number}`, <GitPullRequest />, pullRequest.url)]),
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

const Items = ({ taskId }: { readonly taskId: string }) => {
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
    <DropdownMenuContent aria-label="Task">{({ payload }) => (typeof payload === "string" ? <Items taskId={payload} /> : null)}</DropdownMenuContent>
  </DropdownMenu>
);
