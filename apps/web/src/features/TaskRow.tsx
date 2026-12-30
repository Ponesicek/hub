import type { ProjectColor } from "@hub/contracts/model";
import type { TaskRec } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Calendar, Check, Image, Undo2 } from "lucide-react";
import { memo, type KeyboardEvent, type ReactNode } from "react";

import { finish, handOver, putBack, remove, reopen, toToday } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { Button, IconButton, Key } from "../ui/Button.tsx";
import { relativeDay } from "../ui/format.ts";
import { Ribbon } from "../ui/Ribbon.tsx";

/** Opens a task beside the current page, so closing it returns you to where you were. */
export const useOpenTask = () => {
  const navigate = useNavigate();
  return (id: string | undefined) => void navigate({ to: ".", search: id === undefined ? {} : { task: id } });
};

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-task-row]")].filter((row) => row.offsetParent !== null);

/** Moves the keyboard to the row above or below, or to the first row. */
export const focusRow = (step: 1 | -1): void => {
  const all = rows();
  const index = all.findIndex((row) => row === document.activeElement);
  all[index === -1 ? 0 : Math.min(all.length - 1, Math.max(0, index + step))]?.focus();
};

/** After a task leaves its list, the next one takes the keyboard. */
const keepFocus = (row: HTMLElement, action: () => void): void => {
  const all = rows();
  const index = all.indexOf(row);
  const heir = (all[index + 1] ?? all[index - 1])?.dataset["taskRow"];
  const own = row.dataset["taskRow"];
  action();
  requestAnimationFrame(() => {
    // Only when the row took the focus away with it; you may already be somewhere else.
    if (document.activeElement !== document.body || document.querySelector('[role="dialog"]') !== null) return;
    const find = (id: string | undefined) => rows().find((item) => item.dataset["taskRow"] === id);
    (find(own) ?? find(heir))?.focus();
  });
};

/** One key per action, the same on every list. */
export const taskKeys = (event: KeyboardEvent<HTMLElement>, task: TaskRec, open: (id: string) => void): void => {
  if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
  const row = event.currentTarget;
  const actions: Record<string, (() => void) | undefined> = {
    " ": () => (task.place === "done" ? reopen(task) : finish(task)),
    a: task.place === "done" ? undefined : () => handOver(task),
    t: task.place === "today" ? undefined : () => toToday(task),
    b: task.place === "today" || task.place === "t3" ? () => putBack(task) : undefined,
    delete: () => remove(task),
    backspace: () => remove(task),
  };
  const key = event.key.toLowerCase();
  if (key === "enter") {
    event.preventDefault();
    open(task.id);
  } else if (key === "arrowdown" || key === "j" || key === "arrowup" || key === "k") {
    event.preventDefault();
    focusRow(key === "arrowdown" || key === "j" ? 1 : -1);
  } else if (actions[key] !== undefined) {
    event.preventDefault();
    event.stopPropagation();
    keepFocus(row, actions[key]);
  }
};

export const DoneBox = ({ task }: { readonly task: TaskRec }) => (
  <button
    type="button"
    tabIndex={-1}
    aria-label={task.place === "done" ? `Reopen ${task.title}` : `Finish ${task.title}`}
    title={task.place === "done" ? "Reopen" : "Done (Space)"}
    onClick={(event) => {
      event.stopPropagation();
      if (task.place === "done") reopen(task);
      else finish(task);
    }}
    className="group/box -m-2 grid size-10 shrink-0 place-items-center"
  >
    <span
      className={`grid size-5 place-items-center rounded-md border-2 transition-colors ${
        task.place === "done" ? "border-strong bg-strong text-on-strong" : "border-muted/60 text-transparent group-hover/box:border-strong group-hover/box:text-strong"
      }`}
    >
      <Check size={14} strokeWidth={3} />
    </span>
  </button>
);

export const T3Status = ({ task }: { readonly task: TaskRec }) => {
  const devices = useHubState().device;
  const { handoff, pullRequest } = task;
  if (handoff === null) return null;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  if (handoff.status === "failed") return <span className="text-sm font-semibold text-danger">Didn't start</span>;
  if (handoff.status !== "started") {
    return <span className="text-sm text-muted">{handoff.status === "queued" ? `Waiting for ${devices.get(handoff.deviceId)?.name ?? "your computer"}` : "Starting"}</span>;
  }
  return (
    <span className="flex shrink-0 items-center gap-1 text-sm">
      {pullRequest !== null && (
        <a href={pullRequest.url} target="_blank" rel="noreferrer" onClick={stop} className="rounded-md px-1.5 py-1 font-semibold hover:bg-hover">
          #{pullRequest.number}, {pullRequest.state}
        </a>
      )}
      {handoff.threadUrl !== null && (
        <a href={handoff.threadUrl} target="_blank" rel="noreferrer" onClick={stop} className="flex items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-hover max-sm:hidden">
          Thread <ArrowUpRight size={14} />
        </a>
      )}
    </span>
  );
};

interface TaskRowProps {
  readonly task: TaskRec;
  readonly project?: { readonly name: string; readonly color: ProjectColor } | undefined;
  readonly pictures?: number;
  readonly handle?: ReactNode;
  readonly actions?: boolean;
}

export const TaskRow = memo(({ task, project, pictures = 0, handle, actions = true }: TaskRowProps) => {
  const open = useOpenTask();
  const today = useToday();
  return (
    <div
      role="button"
      tabIndex={0}
      data-task-row={task.id}
      aria-label={task.title}
      onClick={() => open(task.id)}
      onKeyDown={(event) => taskKeys(event, task, open)}
      className="group relative flex min-h-11 items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-hover focus-visible:-outline-offset-2"
    >
      {handle}
      <DoneBox task={task} />
      <span className={`min-w-0 flex-1 wrap-anywhere ${task.place === "done" ? "text-muted line-through decoration-muted/50" : ""}`}>{task.title}</span>
      {task.place === "t3" && <T3Status task={task} />}
      {pictures > 0 && <Image size={15} className="shrink-0 text-muted" aria-label="Has pictures" />}
      {task.date !== null && task.place !== "done" && (
        <span className={`flex shrink-0 items-center gap-1 text-sm ${task.date <= today ? "font-semibold text-ink" : "text-muted"}`}>
          <Calendar size={14} /> {relativeDay(task.date, today)}
        </span>
      )}
      {actions && task.place !== "done" && (
        <span className="hidden shrink-0 items-center gap-1 reveal:flex max-sm:hidden!">
          {task.place === "next" && (
            <Button size="small" look="quiet" tabIndex={-1} onClick={(event) => { event.stopPropagation(); toToday(task); }}>
              Today <Key>T</Key>
            </Button>
          )}
          {task.place === "today" || task.place === "t3" ? (
            <IconButton label="Put back in Next (B)" tabIndex={-1} onClick={(event) => { event.stopPropagation(); putBack(task); }}>
              <Undo2 size={16} />
            </IconButton>
          ) : null}
          {(task.place !== "t3" || task.handoff?.status === "failed") && (
            <Button size="small" look="quiet" tabIndex={-1} onClick={(event) => { event.stopPropagation(); handOver(task); }}>
              T3 Code <Key>A</Key>
            </Button>
          )}
        </span>
      )}
      {project !== undefined && (
        <span className="flex max-w-36 shrink-0 items-center gap-2 text-sm text-muted">
          <Ribbon color={project.color} className="h-4 w-1.5" />
          <span className="truncate max-sm:hidden">{project.name}</span>
        </span>
      )}
    </div>
  );
});
TaskRow.displayName = "TaskRow";
