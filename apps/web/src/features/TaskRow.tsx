import type { PullRequest } from "@hub/contracts/model";
import { shortIdOf } from "@hub/domain/numbers";
import { isCanceled } from "@hub/domain/state";
import { isHandedOver } from "@hub/domain/tasks";
import type { ProjectRec, TaskRec } from "@hub/domain/views";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowUpRight, GitMerge, GitPullRequest, GitPullRequestClosed, Paperclip, Undo2 } from "lucide-react";
import { memo, type MouseEvent, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { PriorityIcon, priorityNames } from "~/components/priority-icon.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { ProgressIcon, StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";

import { finish, handOver, putBack, reopen, toToday } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { useMachines } from "../machines.ts";
import { noTaskOpen } from "../ui/cursor.ts";
import { dayLabel } from "../ui/format.ts";
import { TaskMenuArea } from "./TaskMenu.tsx";

/** Opens a task beside the current page, so closing it returns you to where you were. */
export const useOpenTask = () => {
  const navigate = useNavigate();
  // Going from one open task to the next is still one step, so Back closes it.
  return (id: string | undefined) => {
    // The page of a task doesn't need the task beside it as well.
    const isHere = id !== undefined && window.location.pathname === `/tasks/${id}`;
    void navigate({ to: ".", search: id === undefined || isHere ? {} : { task: id }, replace: id !== undefined && !noTaskOpen() });
  };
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
      <StatusIcon place={isCanceled(task) ? "canceled" : task.place} failed={task.handoff?.status === "failed" && task.place === "t3"} className={done ? "" : "group-hover/status:hidden pointer-coarse:block!"} />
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

/** How far the hand-over to T3 Code is, or the way to its thread. */
export const HandoffNote = ({ task }: { readonly task: TaskRec }) => {
  const devices = useHubState().device;
  const machines = useMachines();
  const { handoff } = task;
  if (handoff === null) return null;
  if (handoff.status === "failed") return <span className="shrink-0 text-xs text-destructive">Didn’t start</span>;
  if (handoff.status !== "started") {
    return (
      <span className="shrink-0 text-xs text-fg-3">
        {handoff.status === "queued" ? `Waiting for ${devices.get(handoff.deviceId)?.name ?? "your computer"}${machines?.get(handoff.deviceId)?.isOn === false ? ", which is off" : ""}` : "Starting"}
      </span>
    );
  }
  if (handoff.threadUrl === null) return null;
  return (
    <a
      href={handoff.threadUrl}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => event.stopPropagation()}
      className="flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-xs text-fg-2 hover:bg-selected hover:text-foreground max-sm:hidden"
    >
      Thread <ArrowUpRight size={13} strokeWidth={1.75} />
    </a>
  );
};

/** What you call it elsewhere. A task made offline gets it once it has been at the home hub, and one in the Inbox with its project. */
export const ShortId = ({ task, className = "" }: { readonly task: TaskRec; readonly className?: string }) => {
  const id = shortIdOf(useHubState(), task);
  return id === undefined ? null : <span className={`shrink-0 text-xs text-fg-4 tabular-nums ${className}`}>{id}</span>;
};

/** How much it matters, if you said so. */
export const PriorityMark = ({ task: { priority } }: { readonly task: TaskRec }) =>
  priority === null ? null : <span role="img" aria-label={`${priorityNames[priority]} priority`} title={`${priorityNames[priority]} priority`}><PriorityIcon priority={priority} /></span>;

export const TaskDate = ({ task: { date } }: { readonly task: TaskRec }) => {
  const today = useToday();
  return date === null ? null : <span className={`shrink-0 text-xs tabular-nums ${date <= today ? "text-amber" : "text-fg-3"}`}>{dayLabel(date, today)}</span>;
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
  /** The big task it's part of, shown where that isn't clear from the list. */
  readonly partOf?: string | undefined;
  /** It stands under its big task. */
  readonly inside?: boolean;
  /** For a big task: how far along it is, and the button that folds its sub-tasks away. */
  readonly progress?: { readonly done: number; readonly all: number };
  readonly fold?: ReactNode;
  /** The labels, where a list has only one project. */
  readonly labels?: ReactNode;
}

export const TaskRow = memo(({ task, project, pictures = 0, handle, actions = true, note, partOf, inside = false, progress, fold, labels }: TaskRowProps) => {
  const open = useOpenTask();
  const openId = useSearch({ strict: false, select: (search) => search.task });
  const isOpen = openId === task.id;
  const isOver = progress === undefined && task.place === "done";
  return (
    <TaskMenuArea
      taskId={task.id}
      role="button"
      tabIndex={0}
      data-row={task.id}
      aria-current={isOpen || undefined}
      aria-label={task.title}
      onClick={() => open(task.id)}
      className={`${inside ? "pl-9 max-md:pl-8.5" : ""} group relative mx-2 flex h-9 scroll-my-11 cursor-default items-center gap-2.5 rounded-md px-3 outline-none pointed:bg-hover focus:bg-hover aria-current:bg-selected keyed:bg-selected keyed:inset-ring keyed:inset-ring-fg-4/50 max-md:h-12 max-md:gap-3 max-md:px-2`}
    >
      {handle}
      {progress === undefined ? <StatusButton task={task} /> : <ProgressIcon {...progress} />}
      <span className={`min-w-0 flex-1 truncate font-medium max-md:text-md ${isOver ? "text-fg-3" : ""}`}>
        {task.title}
        {partOf !== undefined && <span className="ml-2 font-normal text-fg-4">{partOf}</span>}
      </span>
      {/* While a task is open the keys belong to it, and its panel has the same buttons. */}
      {actions && !isOver && openId === undefined && (
        <span className="hidden shrink-0 items-center gap-0.5 reveal:flex max-md:hidden!">
          {task.place === "next" && (
            <Button size="sm" variant="ghost" tabIndex={-1} onClick={only(() => toToday(task))}>
              Today <KeyHint of="today" />
            </Button>
          )}
          {!isHandedOver(task) && (
            <Button size="sm" variant="ghost" tabIndex={-1} onClick={only(() => handOver(task))}>
              T3 Code <KeyHint of="t3" />
            </Button>
          )}
          {(task.place === "today" || task.place === "t3") && (
            <IconButton label="Put back in Next" shortcut="putBack" size="icon-sm" tabIndex={-1} onClick={only(() => putBack(task))}>
              <Undo2 />
            </IconButton>
          )}
        </span>
      )}
      {note !== undefined && <span className="shrink-0 text-xs text-fg-3 tabular-nums">{note}</span>}
      {task.pullRequest !== null && !isOver && <PullRequestLink pullRequest={task.pullRequest} />}
      {task.place === "t3" && <HandoffNote task={task} />}
      {!isOver && <PriorityMark task={task} />}
      {labels}
      {pictures > 0 && <Paperclip size={13} className="shrink-0 text-fg-4" aria-label="Has pictures" />}
      {!isOver && <TaskDate task={task} />}
      {progress !== undefined && <span className="shrink-0 text-xs text-fg-3 tabular-nums">{progress.done} of {progress.all}</span>}
      <ShortId task={task} className="max-md:hidden" />
      {fold}
      {project !== undefined && (
        <span className="flex w-28 shrink-0 items-center gap-1.5 text-xs text-fg-3 max-md:w-auto">
          <ProjectMark color={project.color} />
          <span className="truncate max-md:hidden">{project.name}</span>
        </span>
      )}
    </TaskMenuArea>
  );
});
TaskRow.displayName = "TaskRow";

/** A question about a row, right under it and in line with its title. */
export const RowQuestion = ({ children, actions }: { readonly children: ReactNode; readonly actions: ReactNode }) => (
  <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 pr-5 pb-1.5 pl-11 text-fg-3 max-md:pr-4 max-md:pl-10.5">
    <p className="mr-auto min-w-0">{children}</p>
    <div className="flex flex-wrap items-center gap-1.5 max-md:pb-2">{actions}</div>
  </div>
);
