import type { PullRequest } from "@hub/contracts/model";
import type { ProjectRec, TaskRec } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, GitMerge, GitPullRequest, GitPullRequestClosed, Paperclip, Undo2 } from "lucide-react";
import { memo, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";

import { finish, handOver, putBack, remove, reopen, toToday } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { relativeDay } from "../ui/format.ts";

/** Whether a dialog or menu is open and owns the keyboard. */
export const isBlocked = (): boolean => document.querySelector("dialog[open], [role='dialog'], [role='menu']") !== null;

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
    if (document.activeElement !== document.body || isBlocked()) return;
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

const only = (action: () => void) => (event: MouseEvent) => {
  event.stopPropagation();
  action();
};

/** The status mark. Pressing it finishes the task, and pointing at it shows that it will. */
export const StatusButton = ({ task }: { readonly task: TaskRec }) => {
  const done = task.place === "done";
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={done ? `Reopen ${task.title}` : `Finish ${task.title}`}
      title={done ? "Reopen" : "Done (Space)"}
      onClick={only(() => (done ? reopen(task) : finish(task)))}
      className="group/status -m-1.5 grid size-6.5 shrink-0 place-items-center rounded-md pointer-coarse:-m-3 pointer-coarse:size-10"
    >
      <StatusIcon place={task.place} failed={task.handoff?.status === "failed" && task.place === "t3"} className={done ? "" : "group-hover/status:hidden pointer-coarse:block!"} />
      {!done && <StatusIcon place="done" className="hidden opacity-70 group-hover/status:block pointer-coarse:hidden!" />}
    </button>
  );
};

const pullRequestLooks = {
  open: { Icon: GitPullRequest, color: "text-green" },
  merged: { Icon: GitMerge, color: "text-accent-text" },
  closed: { Icon: GitPullRequestClosed, color: "text-destructive" },
} as const;

export const PullRequestLink = ({ pullRequest, long = false }: { readonly pullRequest: PullRequest; readonly long?: boolean }) => {
  const { Icon, color } = pullRequestLooks[pullRequest.state];
  return (
    <a
      href={pullRequest.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`Pull request #${pullRequest.number}, ${pullRequest.state}`}
      title={`Pull request #${pullRequest.number}, ${pullRequest.state}`}
      onClick={(event) => event.stopPropagation()}
      className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-fg-2 tabular-nums hover:bg-selected hover:text-foreground"
    >
      <Icon size={14} strokeWidth={1.75} className={color} />#{pullRequest.number}
      {long && <span className="text-fg-3 capitalize">{pullRequest.state}</span>}
    </a>
  );
};

const HandoffNote = ({ task }: { readonly task: TaskRec }) => {
  const devices = useHubState().device;
  const { handoff, pullRequest } = task;
  if (handoff === null) return null;
  if (handoff.status === "failed") return <span className="shrink-0 text-xs text-destructive">Didn’t start</span>;
  if (handoff.status !== "started") {
    return (
      <span className="shrink-0 text-xs text-fg-3">
        {handoff.status === "queued" ? `Waiting for ${devices.get(handoff.deviceId)?.name ?? "your computer"}` : "Starting"}
      </span>
    );
  }
  return (
    <span className="flex shrink-0 items-center">
      {pullRequest !== null && <PullRequestLink pullRequest={pullRequest} />}
      {handoff.threadUrl !== null && (
        <a
          href={handoff.threadUrl}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => event.stopPropagation()}
          className="flex h-6 items-center gap-0.5 rounded-md px-1.5 text-xs text-fg-2 hover:bg-selected hover:text-foreground max-sm:hidden"
        >
          Thread <ArrowUpRight size={13} strokeWidth={1.75} />
        </a>
      )}
    </span>
  );
};

interface TaskRowProps {
  readonly task: TaskRec;
  /** Shown where a list mixes projects. */
  readonly project?: Pick<ProjectRec, "name" | "color"> | undefined;
  readonly pictures?: number;
  readonly handle?: ReactNode;
  readonly actions?: boolean;
  /** A few words about the task, such as how long it has been in Today. */
  readonly note?: ReactNode;
}

export const TaskRow = memo(({ task, project, pictures = 0, handle, actions = true, note }: TaskRowProps) => {
  const open = useOpenTask();
  const today = useToday();
  const isOver = task.place === "done";
  return (
    <div
      role="button"
      tabIndex={0}
      data-task-row={task.id}
      aria-label={task.title}
      onClick={() => open(task.id)}
      onKeyDown={(event) => taskKeys(event, task, open)}
      className="group relative flex h-9 cursor-default items-center gap-2.5 px-5 outline-none hover:bg-hover focus-visible:bg-selected focus-visible:shadow-[inset_2px_0_0_var(--ring)] max-md:h-12 max-md:gap-3 max-md:px-4"
    >
      {handle}
      <StatusButton task={task} />
      <span className={`min-w-0 flex-1 truncate font-medium max-md:text-md ${isOver ? "text-fg-3" : ""}`}>{task.title}</span>
      {actions && !isOver && (
        <span className="hidden shrink-0 items-center gap-0.5 reveal:flex max-md:hidden!">
          {task.place === "next" && (
            <Button size="sm" variant="ghost" tabIndex={-1} onClick={only(() => toToday(task))}>
              Today <Kbd>T</Kbd>
            </Button>
          )}
          {(task.place !== "t3" || task.handoff?.status === "failed") && (
            <Button size="sm" variant="ghost" tabIndex={-1} onClick={only(() => handOver(task))}>
              T3 Code <Kbd>A</Kbd>
            </Button>
          )}
          {(task.place === "today" || task.place === "t3") && (
            <IconButton label="Put back in Next" shortcut="B" size="icon-sm" tabIndex={-1} onClick={only(() => putBack(task))}>
              <Undo2 />
            </IconButton>
          )}
        </span>
      )}
      {note !== undefined && <span className="shrink-0 text-xs text-fg-3 tabular-nums">{note}</span>}
      {task.place === "t3" && <HandoffNote task={task} />}
      {pictures > 0 && <Paperclip size={13} className="shrink-0 text-fg-4" aria-label="Has pictures" />}
      {task.date !== null && !isOver && (
        <span className={`shrink-0 text-xs tabular-nums ${task.date <= today ? "text-amber" : "text-fg-3"}`}>{relativeDay(task.date, today)}</span>
      )}
      {project !== undefined && (
        <span className="flex w-32 shrink-0 items-center gap-1.5 text-xs text-fg-3 max-md:w-auto">
          <ProjectMark color={project.color} />
          <span className="truncate max-md:hidden">{project.name}</span>
        </span>
      )}
    </div>
  );
});
TaskRow.displayName = "TaskRow";

/** A question about a row, right under it and in line with its title. */
export const RowQuestion = ({ children, actions }: { readonly children: ReactNode; readonly actions: ReactNode }) => (
  <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-4 pl-11 text-fg-3 max-md:pl-10.5">
    <p className="mr-auto min-w-0">{children}</p>
    <div className="flex flex-wrap items-center gap-1.5 max-md:pb-2">{actions}</div>
  </div>
);
