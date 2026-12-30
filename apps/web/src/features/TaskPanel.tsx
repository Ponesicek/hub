import { backlinksTo, isHome, nameOf, titleOf } from "@hub/domain/notes";
import type { Rec } from "@hub/domain/state";
import { visibleProjects, type TaskRec } from "@hub/domain/views";
import type { Place } from "@hub/contracts/model";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Calendar, Check, FileText, Plus, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { placeNames, StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { dialog, finish, handOver, putBack, remove, reopen, setDocuments, toProject, toToday } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { enterPane, returnToList } from "../ui/cursor.ts";
import { dayLabel } from "../ui/format.ts";
import { Backlinks } from "./Backlinks.tsx";
import { pictureHandlers, TaskFields } from "./TaskFields.tsx";
import { PullRequestLink, useOpenTask } from "./TaskRow.tsx";

const Property = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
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

const value = "-ml-2 max-w-full justify-start px-2 font-normal";

const moveTo: Record<Exclude<Place, "inbox">, (task: TaskRec) => void> = {
  next: (task) => (task.place === "done" ? reopen(task) : task.projectId === null ? dialog.set({ type: "project", taskId: task.id, after: "next" }) : putBack(task)),
  today: (task) => toToday(task),
  t3: (task) => handOver(task),
  done: (task) => finish(task),
};

const T3Properties = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const { handoff, pullRequest } = task;
  if (handoff === null || (task.place !== "t3" && handoff.threadUrl === null)) return null;
  const device = state.device.get(handoff.deviceId)?.name ?? "your computer";
  return (
    <>
      <Property label="Thread">
        {handoff.threadUrl !== null ? (
          <a href={handoff.threadUrl} target="_blank" rel="noreferrer" className="-ml-2 flex h-7 items-center gap-1 rounded-md px-2 text-fg-2 hover:bg-hover hover:text-foreground">
            Open thread <ArrowUpRight size={14} />
          </a>
        ) : handoff.status === "failed" ? (
          <span className="py-1.5 text-pretty text-destructive">{handoff.problem ?? "The thread didn’t start."}</span>
        ) : (
          <span className="text-fg-2">{handoff.status === "queued" ? `Starts when ${device} is online` : `Starting on ${device}`}</span>
        )}
      </Property>
      {(pullRequest !== null || handoff.status === "started") && (
        <Property label="Pull request">
          {pullRequest === null ? <span className="text-fg-4">None yet</span> : <span className="-ml-1.5"><PullRequestLink pullRequest={pullRequest} long /></span>}
        </Property>
      )}
    </>
  );
};

export const TaskPanel = ({ taskId }: { readonly taskId: string }) => {
  const state = useHubState();
  const today = useToday();
  const open = useOpenTask();
  const panel = useRef<HTMLElement>(null);
  const task = state.task.get(taskId);
  const projects = useMemo(() => visibleProjects(state).filter((project) => project.status !== "dropped"), [state]);

  const returnTo = useRef<Element>(null);

  // Before the panel shows, so a key pressed right after it opens isn't lost.
  useLayoutEffect(() => {
    returnTo.current = document.activeElement;
    enterPane(panel.current);
  }, []);
  useEffect(
    () => () => {
      // You may already be somewhere else, such as on the next row.
      if (document.activeElement !== document.body) return;
      const before = returnTo.current;
      if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus();
      else returnToList();
    },
    [],
  );

  if (task === undefined || task.deletedAt !== null) return null;
  const project = task.projectId === null ? undefined : state.project.get(task.projectId);
  const note = task.noteId === null ? undefined : state.note.get(task.noteId);
  const documents = task.documentIds.flatMap((id) => {
    const item = state.note.get(id);
    return item === undefined || item.deletedAt !== null ? [] : [item];
  });
  const found = backlinksTo(state, { kind: "task", id: taskId });
  const mentions = { ...found, documents: found.documents.filter((item) => item.id !== task.noteId) };
  const canHandOver = task.place !== "done" && (task.place !== "t3" || task.handoff?.status === "failed");

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      data-place
      aria-label={`Task: ${task.title}`}
      {...pictureHandlers(task.id)}
      className="fixed inset-0 z-30 flex animate-in flex-col bg-background duration-150 ease-out outline-none fade-in-0 slide-in-from-right-3 lg:static lg:z-auto lg:w-105 lg:shrink-0 lg:border-l"
    >
      <div className="flex h-11 shrink-0 items-center gap-0.5 border-b pr-2 pl-5 max-md:h-13 max-md:pl-4">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-fg-3">
          {project !== undefined && <ProjectMark color={project.color} />}
          <span className="truncate">{project?.name ?? "Inbox"}</span>
        </span>
        <IconButton label="Delete task" shortcut="remove" onClick={() => { open(undefined); remove(task); }}><Trash2 /></IconButton>
        <IconButton label="Close" shortcut="close" onClick={() => open(undefined)}><X /></IconButton>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-8 max-md:px-4">
        <TaskFields task={task} />

        <dl className="mt-5 border-t pt-3">
          <Property label="Status">
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" className={value} />}>
                <StatusIcon place={task.place} failed={task.place === "t3" && task.handoff?.status === "failed"} /> {placeNames[task.place]}
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {(["next", "today", "t3", "done"] as const).map((place) => (
                  <DropdownMenuItem key={place} onSelect={() => place !== task.place && moveTo[place](task)}>
                    <StatusIcon place={place} /> <span className="flex-1">{place === "t3" && task.place !== "t3" ? "Give to T3 Code" : placeNames[place]}</span>
                    {place === task.place && <Check className="text-fg-2" />}
                    <KeyHint of={({ next: "putBack", today: "today", t3: "t3", done: "done" } as const)[place]} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </Property>
          <Property label="Project">
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" className={value} />}>
                <ProjectMark color={project?.color} /> <span className="truncate">{project?.name ?? "Choose"}</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {projects.map((item) => (
                  <DropdownMenuItem key={item.id} onSelect={() => item.id !== task.projectId && toProject(task, item.id)}>
                    <ProjectMark color={item.color} /> <span className="flex-1">{item.name}</span>
                    {item.id === task.projectId && <Check className="text-fg-2" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </Property>
          <Property label="Reminder">
            <Button variant="ghost" className={value} onClick={() => dialog.set({ type: "date", taskId: task.id })}>
              <Calendar className="text-fg-3" /> {task.date === null ? <span className="text-fg-4">Set a date</span> : dayLabel(task.date, today)}
            </Button>
          </Property>
          <T3Properties task={task} />
          {note !== undefined && note.deletedAt === null && (
            <Property label="Written in">
              <DocumentLink note={note} name={nameOf(state, note)} />
            </Property>
          )}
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
        </dl>
        <Backlinks links={mentions} />
      </div>

      <div className="border-t safe-bottom">
        <div className="flex h-12 items-center gap-1.5 px-4 max-md:h-16">
          {canHandOver && <Button onClick={() => handOver(task)}>{task.place === "t3" ? "Try again" : "Give to T3 Code"}</Button>}
          {task.place === "done" ? (
            <Button variant="outline" onClick={() => reopen(task)}>Reopen <KeyHint of="done" /></Button>
          ) : (
            <>
              {task.place === "today" || task.place === "t3" ? (
                <Button variant="outline" onClick={() => putBack(task)}>Put back <KeyHint of="putBack" /></Button>
              ) : (
                <Button variant="outline" onClick={() => toToday(task)}>Today <KeyHint of="today" /></Button>
              )}
              <Button variant="outline" onClick={() => { open(undefined); finish(task); }}>Done <KeyHint of="done" /></Button>
            </>
          )}
        </div>
      </div>
    </aside>
  );
};
