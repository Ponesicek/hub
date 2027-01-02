import { suggestProject } from "@hub/domain/capture";
import { dayOf } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import type { HubState } from "@hub/domain/state";
import { inboxView, isOldInboxTask, taskAttachments, visibleProjects, type ProjectRec, type TaskRec } from "@hub/domain/views";
import { Bot, Calendar, FileText, Paperclip, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { PriorityIcon, priorityNames } from "~/components/priority-icon.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";

import { cancel, chooseMachine, dialog, finish, handOver, remove, start, t3Keys, toNote, toProject, toToday, wishesOf } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { editName, enterPane, noTaskOpen } from "../ui/cursor.ts";
import { dayLabel } from "../ui/format.ts";
import { keysAreTaken, useKeys, useNumbers, type Binding } from "../ui/keys.ts";
import { Empty, Page, PageTitle } from "./Page.tsx";
import { TaskMenuArea } from "./TaskMenu.tsx";
import { pictureHandlers, TaskFields } from "./TaskFields.tsx";

interface ListProps {
  readonly tasks: ReadonlyArray<TaskRec>;
  readonly current: TaskRec | undefined;
  readonly onPick: (task: TaskRec) => void;
}

const List = ({ tasks, current, onPick }: ListProps) => {
  const state = useHubState();
  const today = useToday();
  return tasks.map((task) => (
    <TaskMenuArea
      key={task.id}
      taskId={task.id}
      render={<button type="button" />}
      aria-current={task.id === current?.id}
      data-pick={task.id}
      data-place={task.id === current?.id || undefined}
      onClick={() => onPick(task)}
      className="mx-2 flex h-9 w-[calc(100%-1rem)] items-center gap-2.5 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:inset-ring focus-visible:inset-ring-ring aria-current:bg-selected max-md:h-12"
    >
      <StatusIcon place="inbox" />
      <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
      {taskAttachments(state, task.id).length > 0 && <Paperclip size={13} className="shrink-0 text-fg-4" />}
      {task.priority !== null && <span role="img" aria-label={`${priorityNames[task.priority]} priority`} title={`${priorityNames[task.priority]} priority`}><PriorityIcon priority={task.priority} /></span>}
      <span className="shrink-0 text-xs text-fg-3">{dayLabel(task.date ?? dayOf(task.createdAt), today)}</span>
    </TaskMenuArea>
  ));
};

/** Decides about one task. The keys do the same as the buttons. */
const useDecisions = (task: TaskRec | undefined, shown: HubState) => {
  const suggested = useMemo(() => (task === undefined ? undefined : suggestProject(shown, `${task.title} ${task.details}`)), [task, shown]);
  if (task === undefined) return undefined;
  return {
    suggested,
    accept: () => (suggested === undefined ? dialog.set({ type: "project", taskId: task.id, after: "next" }) : toProject(task, suggested.id)),
    choose: () => dialog.set({ type: "project", taskId: task.id, after: "next" }),
    move: (projectId: string) => toProject(task, projectId),
    today: () => toToday(task, suggested?.id ?? null),
    start: () => start(task, suggested?.id ?? null),
    t3: (wishes?: Rules.HandoffWishes) => handOver(task, wishes, suggested?.id ?? null),
    machine: () => chooseMachine(task, suggested?.id ?? null),
    note: () => (suggested === undefined ? dialog.set({ type: "project", taskId: task.id, after: "note" }) : toNote(task, suggested.id)),
    priority: () => dialog.set({ type: "priority", taskId: task.id }),
    later: () => dialog.set({ type: "date", taskId: task.id }),
    finish: () => finish(task),
    cancel: () => cancel(task),
    remove: () => remove(task),
  };
};

interface TriageProps {
  readonly task: TaskRec;
  readonly projects: ReadonlyArray<ProjectRec>;
  readonly decide: NonNullable<ReturnType<typeof useDecisions>>;
}

const Triage = ({ task, projects, decide }: TriageProps) => {
  const today = useToday();
  const { suggested } = decide;
  const pane = useRef<HTMLDivElement>(null);

  // Enter and Space belong to this task, not to the sidebar link that was just clicked.
  useEffect(() => {
    if (document.activeElement?.matches("input, textarea, [contenteditable='true']") !== true && !keysAreTaken() && noTaskOpen()) enterPane(pane.current);
  }, []);

  return (
    <div ref={pane} tabIndex={-1} data-place {...pictureHandlers(task.id)} className="flex min-h-0 flex-1 flex-col outline-none">
      <div className="min-h-0 flex-1 md:overflow-y-auto">
        <div className="mx-auto max-w-160 px-8 pt-8 pb-10 max-md:px-4 max-md:pt-5 max-md:pb-6">
          <TaskFields task={task} />

          {isOldInboxTask(task, today) && (
            <div className="mt-5 flex flex-wrap items-center gap-1.5 rounded-md border py-1.5 pr-1.5 pl-3">
              <p className="mr-auto text-fg-2">This has waited a while. Do you still want it?</p>
              <Button size="sm" variant="outline" onClick={() => hub.act(Rules.keep(task.id, Date.now()), "Kept a task")}>Keep it</Button>
              <Button size="sm" variant="ghost" onClick={decide.remove}>Delete it</Button>
            </div>
          )}

          <h2 className="mt-7 mb-1.5 text-xs font-medium text-fg-3">Move to a project</h2>
          <div className="-mx-2">
            {projects.map((project, index) => (
              <button
                key={project.id}
                type="button"
                onClick={() => decide.move(project.id)}
                className={`flex h-8.5 w-full items-center gap-2 rounded-md px-2 text-left text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 ${project.id === suggested?.id ? "bg-selected text-foreground" : ""}`}
              >
                <ProjectMark color={project.color} className="size-4" />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {project.id === suggested?.id && <span className="text-xs text-fg-3">Suggested</span>}
                {project.id === suggested?.id && <KeyHint of="accept" />}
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
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-0.5 border-t bg-background px-4 py-2 max-md:sticky max-md:bottom-0 max-md:z-10 max-md:justify-between max-md:gap-0 max-md:px-2">
        <Button variant="ghost" className="max-md:px-1.75! max-[24rem]:px-1!" onClick={decide.finish}><StatusIcon place="done" className="max-md:hidden" /> Done <KeyHint of="done" /></Button>
        <Button variant="ghost" className="max-md:px-1.75! max-[24rem]:px-1!" onClick={decide.today}><StatusIcon place="today" className="max-md:hidden" /> Today <KeyHint of="today" /></Button>
        <Button variant="ghost" className="max-md:px-1.75! max-[24rem]:px-1!" onClick={() => decide.t3()}><Bot className="text-fg-3 max-md:hidden" /> T3 Code <KeyHint of="t3" /></Button>
        <Button variant="ghost" className="max-md:px-1.75! max-[24rem]:px-1!" onClick={decide.note}><FileText className="text-fg-3 max-md:hidden" /> <span className="max-md:hidden">Document</span><span className="md:hidden">Doc</span> <KeyHint of="note" /></Button>
        <Button variant="ghost" className="max-md:px-1.75! max-[24rem]:px-1!" onClick={decide.later}><Calendar className="text-fg-3 max-md:hidden" /> Later <KeyHint of="date" /></Button>
        <Button variant="ghost" className="max-md:px-1.75! max-[24rem]:px-1!" onClick={decide.remove}><Trash2 className="text-fg-3 max-md:hidden" /> Delete <KeyHint of="remove" /></Button>
      </div>
    </div>
  );
};

/** A queue on the left and one task at a time on the right. Whatever you decide brings up the next one. */
export const InboxView = () => {
  const state = useHubState();
  const shown = useShownState();
  const today = useToday();
  const { tasks, hidden } = useMemo(() => inboxView(state, today), [state, today]);
  const projects = useMemo(() => visibleProjects(shown).filter((project) => project.status !== "dropped"), [shown]);
  const all = [...tasks, ...hidden];
  // The place in the list is kept too: once you've decided about a task, the one after it takes its place.
  const [picked, setPicked] = useState({ id: "", index: 0, isHidden: false });
  const list = picked.isHidden ? hidden : tasks;
  const current = list.find((task) => task.id === picked.id) ?? tasks[Math.min(picked.index, tasks.length - 1)];
  const pick = (task: TaskRec) => setPicked({ id: task.id, index: Math.max(0, tasks.indexOf(task)), isHidden: hidden.includes(task) });
  const goTo = (index: number) => {
    const task = all[Math.min(all.length - 1, Math.max(0, index))];
    if (task === undefined) return;
    pick(task);
    document.querySelector(`[data-pick="${task.id}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const index = all.findIndex((task) => task.id === current?.id);
  const decide = useDecisions(current, shown);

  const decisions: ReadonlyArray<Binding> =
    decide === undefined
      ? []
      : [
          ["accept", decide.accept, noTaskOpen],
          ["today", decide.today, noTaskOpen],
          ["start", decide.start, noTaskOpen],
          ...t3Keys.map((key): Binding => [key, () => decide.t3(wishesOf(key)), noTaskOpen]),
          ["t3On", () => decide.machine(), noTaskOpen],
          ["note", decide.note, noTaskOpen],
          ["project", decide.choose, noTaskOpen],
          ["priority", decide.priority, noTaskOpen],
          ["date", decide.later, noTaskOpen],
          ["done", decide.finish, noTaskOpen],
          ["cancel", decide.cancel, noTaskOpen],
          ["remove", decide.remove, noTaskOpen],
          ["edit", editName, noTaskOpen],
        ];
  useKeys([
    ["down", () => goTo(index + 1), noTaskOpen],
    ["up", () => goTo(index - 1), noTaskOpen],
    ["first", () => goTo(0), noTaskOpen],
    ["last", () => goTo(all.length - 1), noTaskOpen],
    ...decisions,
  ]);
  useNumbers(decide === undefined ? [] : projects.map((project) => () => decide.move(project.id)), noTaskOpen);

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
          {current === undefined || decide === undefined ? <div className="flex-1"><Empty title="Nothing to sort">The rest is hidden until its date.</Empty></div> : <Triage key={current.id} task={current} projects={projects} decide={decide} />}
        </div>
      )}
    </Page>
  );
};
