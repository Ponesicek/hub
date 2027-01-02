/** What is known about a task, one fact on each line. Its panel and its page both show these. */
import { isHome, nameOf, titleOf } from "@hub/domain/notes";
import { shortIdOf } from "@hub/domain/numbers";
import { isFromThread } from "@hub/domain/pull-requests";
import type { Rec } from "@hub/domain/state";
import { isBig, isHandedOver, statusOf, type Status } from "@hub/domain/tasks";
import type { TaskRec } from "@hub/domain/views";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Bot, Check, FileText, Plus, X } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { placeNames, StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { cancel, canMoveOn, copyShortId, dialog, finish, handOver, machinesFor, moveOn, putBack, reopen, setDocuments, start, toToday, unlinkPullRequest } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { useMachines } from "../machines.ts";
import { PullRequestLink } from "./TaskRow.tsx";

export const Property = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div className="flex min-h-8 items-center pointer-coarse:min-h-11">
    <dt className="w-24 shrink-0 text-fg-3">{label}</dt>
    <dd className="flex min-w-0 flex-1 items-center">{children}</dd>
  </div>
);

/** A project's own page opens as the project. */
const DocumentLink = ({ note, name }: { readonly note: Rec<"note">; readonly name: string }) => {
  const className = "-ml-2 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-fg-2 hover:bg-hover hover:text-foreground";
  const content = <><FileText size={14} className="shrink-0 text-fg-3" /> <span className="truncate">{name}</span></>;
  return isHome(note.id) ? (
    <Link to="/projects/$projectId" params={{ projectId: note.projectId ?? "" }} className={className}>{content}</Link>
  ) : (
    <Link to="/documents/$noteId" params={{ noteId: note.id }} className={className}>{content}</Link>
  );
};

/** The task's short id. Pressing it copies it, for a commit or a message. */
export const CopyShortId = ({ task }: { readonly task: TaskRec }) => {
  const id = shortIdOf(useHubState(), task);
  return id === undefined ? null : (
    <Button variant="ghost" size="sm" aria-label={`Copy ${id}`} title={`Copy ${id}`} className="shrink-0 px-1.5 font-normal text-fg-3 tabular-nums" onClick={() => copyShortId(id)}>{id}</Button>
  );
};

/** A fact you can press. */
export const value = "-ml-2 max-w-full justify-start px-2 font-normal";

export const T3Properties = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const machines = useMachines();
  const { handoff } = task;
  if (handoff === null || (task.place !== "t3" && handoff.threadUrl === null)) return null;
  const device = state.device.get(handoff.deviceId)?.name ?? "your computer";
  const isOff = machines?.get(handoff.deviceId)?.isOn === false;
  return (
    <Property label="Thread">
      {handoff.threadUrl !== null ? (
        <a href={handoff.threadUrl} target="_blank" rel="noreferrer" className="-ml-2 flex h-7 items-center gap-1 rounded-md px-2 text-fg-2 hover:bg-hover hover:text-foreground">
          Open thread <ArrowUpRight size={14} />
        </a>
      ) : handoff.status === "failed" ? (
        <span className="py-1.5 text-pretty text-destructive">{handoff.problem ?? "The thread didn’t start."}</span>
      ) : (
        <span className="grid justify-items-start gap-1 py-1.5 text-fg-2">
          {handoff.status === "queued" ? (isOff ? `Waiting for ${device}, which is off` : `Waiting for ${device}`) : `Starting on ${device}`}
          {canMoveOn(task) &&
            machinesFor(task)
              .filter((machine) => machine.id !== handoff.deviceId && !machine.isOff)
              .map((machine) => <Button key={machine.id} size="sm" variant="outline" onClick={() => moveOn(task, machine.id)}>Give it to {machine.name} instead</Button>)}
        </span>
      )}
    </Property>
  );
};

/** The pull request with the task's work: the one from its thread, or one that you linked. */
export const TaskPullRequest = ({ task }: { readonly task: TaskRec }) => {
  const { pullRequest } = task;
  if (pullRequest === null && task.place !== "t3") return null;
  return (
    <Property label="Pull request">
      {pullRequest === null ? (
        <Button variant="ghost" className={value} onClick={() => dialog.set({ type: "pull-request", taskId: task.id })}><span className="text-fg-4">Link one</span></Button>
      ) : (
        <span className="group flex items-center">
          <span className="-ml-1.5"><PullRequestLink pullRequest={pullRequest} long /></span>
          {!isFromThread(task) && (
            <IconButton label="Take the pull request off the task" size="icon-sm" className="hidden reveal:inline-flex" onClick={() => unlinkPullRequest(task)}><X /></IconButton>
          )}
        </span>
      )}
    </Property>
  );
};

const moveTo: Record<Exclude<Status, "inbox">, (task: TaskRec) => void> = {
  next: (task) => (task.place === "done" ? reopen(task) : task.projectId === null ? dialog.set({ type: "project", taskId: task.id, after: "next" }) : putBack(task)),
  today: (task) => toToday(task),
  t3: (task) => start(task),
  done: (task) => finish(task),
  canceled: (task) => cancel(task),
};
const moveKeys = { next: "putBack", today: "today", t3: "start", done: "done", canceled: "cancel" } as const;

/** Where the task is, and everywhere it can go. */
export const TaskStatus = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const now = statusOf(state, task);
  const isOver = now === "done" || now === "canceled";
  // A big task follows its sub-tasks, so it only goes back to Next when it was put in progress itself.
  const places = (["next", "today", "t3", "done", "canceled"] as const).filter((place) => place !== "next" || now === place || isOver || !isBig(state, task.id) || task.place === "t3");
  return (
    <Property label="Status">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" className={value} />}>
          <StatusIcon place={now} failed={task.place === "t3" && task.handoff?.status === "failed"} /> {placeNames[now]}
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {places.map((place) => (
            <DropdownMenuItem key={place} onSelect={() => place !== now && moveTo[place](task)}>
              <StatusIcon place={place} /> <span className="flex-1 pr-6">{placeNames[place]}</span>
              {place === now && <Check className="text-fg-2" />}
              {/* On a canceled task, that key opens it again. */}
              {!(now === "canceled" && place === "done") && <KeyHint of={moveKeys[place]} />}
            </DropdownMenuItem>
          ))}
          {!isOver && !isHandedOver(task) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => handOver(task)}><Bot className="text-fg-3" /> <span className="flex-1 pr-6">Give to T3 Code</span> <KeyHint of="t3" /></DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Property>
  );
};

/** The document whose line became this task. */
export const WrittenIn = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const note = task.noteId === null ? undefined : state.note.get(task.noteId);
  if (note === undefined || note.deletedAt !== null) return null;
  return <Property label="Written in"><DocumentLink note={note} name={nameOf(state, note)} /></Property>;
};

/** The documents that belong to a task, and a way to add one. */
export const TaskDocuments = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const documents = task.documentIds.flatMap((id) => {
    const item = state.note.get(id);
    return item === undefined || item.deletedAt !== null ? [] : [item];
  });
  return (
    <div className="flex min-h-8 items-start pointer-coarse:min-h-11">
      <dt className="flex h-8 w-24 shrink-0 items-center text-fg-3 pointer-coarse:h-11">Documents</dt>
      <dd className="min-w-0 flex-1 pt-0.5">
        {documents.map((item) => (
          <span key={item.id} className="group flex items-center">
            <DocumentLink note={item} name={titleOf(item)} />
            <IconButton label={`Take ${titleOf(item)} off the task`} size="icon-sm" className="hidden reveal:inline-flex" onClick={() => setDocuments(task, task.documentIds.filter((id) => id !== item.id))}><X /></IconButton>
          </span>
        ))}
        <Button variant="ghost" className={value} onClick={() => dialog.set({ type: "add-document", taskId: task.id })}>
          <Plus className="text-fg-3" /> <span className="text-fg-4">Add a document</span>
        </Button>
      </dd>
    </div>
  );
};
