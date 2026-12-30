import { dayOf } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import { inboxView, isOldInboxTask, taskAttachments, visibleProjects, type TaskRec } from "@hub/domain/views";
import { Calendar, FileText, Paperclip, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";

import { dialog, finish, handOver, remove, suggestionFor, toNote, toProject, toToday } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { relativeDay } from "../ui/format.ts";
import { Empty, Page, PageTitle } from "./Page.tsx";
import { pictureHandlers, TaskFields } from "./TaskFields.tsx";
import { isBlocked } from "./TaskRow.tsx";

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']") !== null;

interface ListProps {
  readonly tasks: ReadonlyArray<TaskRec>;
  readonly current: TaskRec | undefined;
  readonly onPick: (task: TaskRec) => void;
}

const List = ({ tasks, current, onPick }: ListProps) => {
  const state = useHubState();
  const today = useToday();
  return tasks.map((task) => (
    <button
      key={task.id}
      type="button"
      aria-current={task.id === current?.id}
      onClick={() => onPick(task)}
      className="flex h-9 w-full items-center gap-2.5 px-4 text-left outline-none hover:bg-hover focus-visible:shadow-[inset_2px_0_0_var(--ring)] aria-current:bg-selected max-md:h-12"
    >
      <StatusIcon place="inbox" />
      <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
      {taskAttachments(state, task.id).length > 0 && <Paperclip size={13} className="shrink-0 text-fg-4" />}
      <span className="shrink-0 text-xs text-fg-3">{relativeDay(task.date ?? dayOf(task.createdAt), today)}</span>
    </button>
  ));
};

const Triage = ({ task, onStep }: { readonly task: TaskRec; readonly onStep: (step: 1 | -1) => void }) => {
  const state = useHubState();
  const today = useToday();
  const projects = useMemo(() => visibleProjects(state).filter((project) => project.status !== "dropped"), [state]);
  const suggested = useMemo(() => suggestionFor(task), [task]);
  const pane = useRef<HTMLDivElement>(null);
  const saveNote = () => (suggested === undefined ? dialog.set({ type: "project", taskId: task.id, after: "note" }) : toNote(task, suggested.id));
  const later = () => dialog.set({ type: "date", taskId: task.id });

  // The keys belong to this task, not to the sidebar link that was just clicked.
  useEffect(() => {
    if (!isTyping(document.activeElement) && !isBlocked()) pane.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || isBlocked() || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const onButton = event.target instanceof HTMLElement && event.target.closest("button, a") !== null;
      // A focused button keeps Enter and Space for itself.
      if (onButton && (key === " " || key === "enter")) return;
      const numbered = /^[1-9]$/.test(key) ? projects[Number(key) - 1] : undefined;
      const actions: Record<string, (() => void) | undefined> = {
        enter: suggested === undefined ? undefined : () => toProject(task, suggested.id),
        t: () => (suggested === undefined ? toToday(task) : toToday(task, suggested.id)),
        n: saveNote,
        s: later,
        a: () => handOver(task, suggested?.id ?? null),
        " ": () => finish(task),
        delete: () => remove(task),
        backspace: () => remove(task),
        arrowdown: () => onStep(1),
        j: () => onStep(1),
        arrowup: () => onStep(-1),
        k: () => onStep(-1),
      };
      const action = numbered === undefined ? actions[key] : () => toProject(task, numbered.id);
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div ref={pane} tabIndex={-1} data-owns-arrows {...pictureHandlers(task.id)} className="flex min-h-0 flex-1 flex-col outline-none">
      <div className="min-h-0 flex-1 md:overflow-y-auto">
        <div className="mx-auto max-w-160 px-8 pt-8 pb-10 max-md:px-4 max-md:pt-5 max-md:pb-6">
          <TaskFields task={task} />

          {isOldInboxTask(task, today) && (
            <div className="mt-5 flex flex-wrap items-center gap-1.5 rounded-md border py-1.5 pr-1.5 pl-3">
              <p className="mr-auto text-fg-2">This has waited a while. Do you still want it?</p>
              <Button size="sm" variant="outline" onClick={() => hub.act(Rules.keep(task.id, Date.now()), "Kept a task")}>Keep it</Button>
              <Button size="sm" variant="ghost" onClick={() => remove(task)}>Delete it</Button>
            </div>
          )}

          <h2 className="mt-7 mb-1.5 text-xs font-medium text-fg-3">Move to a project</h2>
          <div className="-mx-2">
            {projects.map((project, index) => (
              <button
                key={project.id}
                type="button"
                onClick={() => toProject(task, project.id)}
                className={`flex h-8.5 w-full items-center gap-2 rounded-md px-2 text-left text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 ${project.id === suggested?.id ? "bg-selected text-foreground" : ""}`}
              >
                <ProjectMark color={project.color} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {project.id === suggested?.id && <span className="text-xs text-fg-3">Suggested</span>}
                {project.id === suggested?.id && <Kbd>Enter</Kbd>}
                {index < 9 && <Kbd>{index + 1}</Kbd>}
              </button>
            ))}
            <button
              type="button"
              onClick={() => dialog.set({ type: "new-project", taskId: task.id, after: "next" })}
              className="flex h-8.5 w-full items-center gap-2 rounded-md px-2 text-left text-fg-3 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
            >
              <span className="grid size-4 place-items-center"><Plus size={14} /></span> New project
            </button>
          </div>
        </div>
      </div>
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-0.5 border-t px-4 py-2 max-md:justify-between max-md:gap-0 max-md:px-2">
        <Button variant="ghost" className="max-md:px-2.25!" onClick={() => toToday(task, suggested?.id ?? null)}><StatusIcon place="today" /> Today <Kbd>T</Kbd></Button>
        <Button variant="ghost" className="max-md:px-2.25!" onClick={() => handOver(task, suggested?.id ?? null)}><StatusIcon place="t3" /> T3 Code <Kbd>A</Kbd></Button>
        <Button variant="ghost" className="max-md:px-2.25!" onClick={saveNote}><FileText className="text-fg-3 max-md:hidden" /> Note <Kbd>N</Kbd></Button>
        <Button variant="ghost" className="max-md:px-2.25!" onClick={later}><Calendar className="text-fg-3 max-md:hidden" /> Later <Kbd>S</Kbd></Button>
        <Button variant="ghost" className="max-md:px-2.25!" onClick={() => remove(task)}><Trash2 className="text-fg-3 max-md:hidden" /> Delete <Kbd>Del</Kbd></Button>
      </div>
    </div>
  );
};

/** A queue on the left and one task at a time on the right. Whatever you decide brings up the next one. */
export const InboxView = () => {
  const state = useHubState();
  const today = useToday();
  const { tasks, hidden } = useMemo(() => inboxView(state, today), [state, today]);
  const [picked, setPicked] = useState<string | null>(null);
  const all = [...tasks, ...hidden];
  const current = all.find((task) => task.id === picked) ?? tasks[0];
  const pick = (task: TaskRec | undefined) => task !== undefined && setPicked(task.id);
  const step = (by: 1 | -1) => pick(all[all.findIndex((task) => task.id === current?.id) + by]);
  return (
    <Page title={<><PageTitle>Inbox</PageTitle>{tasks.length > 0 && <span className="text-fg-3 tabular-nums">{tasks.length}</span>}</>}>
      {all.length === 0 ? (
        <Empty title="Nothing to sort">Whatever you add without a project waits here.</Empty>
      ) : (
        <div className="flex h-full max-md:h-auto max-md:flex-col">
          <div className="w-80 shrink-0 overflow-y-auto border-r pt-1.5 max-md:order-2 max-md:w-full max-md:border-t max-md:border-r-0 md:@max-3xl:w-64">
            <List tasks={tasks} current={current} onPick={pick} />
            {hidden.length > 0 && <h2 className="px-4 pt-4 pb-1.5 text-xs font-medium text-fg-3">Hidden until later</h2>}
            <List tasks={hidden} current={current} onPick={pick} />
          </div>
          {current === undefined ? <div className="flex-1"><Empty title="Nothing to sort">The rest is hidden until its date.</Empty></div> : <Triage key={current.id} task={current} onStep={step} />}
        </div>
      )}
    </Page>
  );
};
