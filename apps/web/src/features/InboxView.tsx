import { inboxView, isOldInboxTask, visibleProjects, type TaskRec } from "@hub/domain/views";
import { useEffect, useMemo, useRef } from "react";

import * as Rules from "@hub/domain/rules";
import { dialog, finish, handOver, remove, suggestionFor, toNote, toProject, toToday } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { Button, Key } from "../ui/Button.tsx";
import { count, relativeDay } from "../ui/format.ts";
import { Ribbon } from "../ui/Ribbon.tsx";
import { dayOf } from "@hub/domain/days";
import { Empty, Page, Section } from "./Page.tsx";
import { Pictures } from "./Pictures.tsx";
import { TaskRow, useOpenTask } from "./TaskRow.tsx";

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu']") !== null;

const Card = ({ task, position, total }: { readonly task: TaskRec; readonly position: number; readonly total: number }) => {
  const state = useHubState();
  const today = useToday();
  const open = useOpenTask();
  const projects = useMemo(() => visibleProjects(state).filter((project) => project.status !== "dropped"), [state]);
  const suggested = useMemo(() => suggestionFor(task), [task]);
  const card = useRef<HTMLDivElement>(null);

  // The keys belong to this card, not to the sidebar link that was just clicked.
  useEffect(() => {
    if (!isTyping(document.activeElement)) card.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      const numbered = /^[1-9]$/.test(event.key) ? projects[Number(event.key) - 1] : undefined;
      const onButton = event.target instanceof HTMLElement && event.target.closest("button, a, [data-task-row]") !== null;
      const key = event.key.toLowerCase();
      const action =
        numbered !== undefined
          ? () => toProject(task, numbered.id)
          : key === "enter" && !onButton && suggested !== undefined
            ? () => toProject(task, suggested.id)
            : onButton && (key === " " || key === "enter")
              ? undefined
              : {
                  t: () => (suggested === undefined ? toToday(task) : toToday(task, suggested.id)),
                  n: () => (suggested === undefined ? dialog.set({ type: "project", taskId: task.id, after: "note" }) : toNote(task, suggested.id)),
                  s: () => dialog.set({ type: "date", taskId: task.id }),
                  a: () => handOver(task, suggested?.id ?? null),
                  e: () => open(task.id),
                  " ": () => finish(task),
                  delete: () => remove(task),
                  backspace: () => remove(task),
                }[key];
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, projects, suggested, open]);

  return (
    <div ref={card} tabIndex={-1} className="rounded-2xl bg-surface p-5 outline-none shadow-[0_1px_2px_rgb(13_47_43/.08),0_8px_24px_-16px_rgb(13_47_43/.35)] md:p-7">
      <p className="text-sm text-muted">
        {position} of {total}, added {relativeDay(dayOf(task.createdAt), today)}
      </p>
      <button type="button" onClick={() => open(task.id)} className="mt-1 block w-full rounded-lg text-left font-display text-2xl leading-snug font-semibold wrap-anywhere hover:underline hover:decoration-line hover:underline-offset-4 md:text-3xl">
        {task.title}
      </button>
      {task.details !== "" && <p className="mt-2 line-clamp-4 whitespace-pre-wrap text-muted">{task.details}</p>}
      <Pictures taskId={task.id} />

      {isOldInboxTask(task, today) && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl bg-hover px-4 py-2.5">
          <p className="mr-auto">This has waited a while. Do you still want it?</p>
          <Button size="small" onClick={() => hub.act(Rules.keep(task.id, Date.now()), "Kept a task")}>Keep it</Button>
          <Button size="small" onClick={() => remove(task)}>Delete it</Button>
        </div>
      )}

      <div className="mt-6 grid gap-1.5 sm:grid-cols-2">
        {projects.map((project, index) => (
          <button
            key={project.id}
            type="button"
            onClick={() => toProject(task, project.id)}
            className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-left font-semibold hover:bg-hover ${project.id === suggested?.id ? "bg-hover ring-2 ring-focus ring-inset" : ""}`}
          >
            <Ribbon color={project.color} />
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            {project.id === suggested?.id && <Key>Enter</Key>}
            {index < 9 && <Key>{index + 1}</Key>}
          </button>
        ))}
        <button type="button" onClick={() => dialog.set({ type: "new-project", taskId: task.id, after: "next" })} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-left text-muted hover:bg-hover">
          <Ribbon color={undefined} /> New project
        </button>
      </div>

      <div className="mt-5 -ml-2.5 flex flex-wrap gap-1 border-t border-line pt-4">
        <Button look="quiet" size="small" onClick={() => toToday(task, suggested?.id ?? null)}>Today <Key>T</Key></Button>
        <Button look="quiet" size="small" onClick={() => handOver(task, suggested?.id ?? null)}>T3 Code <Key>A</Key></Button>
        <Button look="quiet" size="small" onClick={() => dialog.set({ type: "project", taskId: task.id, after: "note" })}>Note <Key>N</Key></Button>
        <Button look="quiet" size="small" onClick={() => dialog.set({ type: "date", taskId: task.id })}>Later <Key>S</Key></Button>
        <Button look="quiet" size="small" onClick={() => remove(task)}>Delete <Key>Del</Key></Button>
      </div>
    </div>
  );
};

export const InboxView = () => {
  const state = useHubState();
  const today = useToday();
  const { tasks, hidden } = useMemo(() => inboxView(state, today), [state, today]);
  const [first, ...rest] = tasks;
  return (
    <Page title="Inbox">
      {first === undefined ? (
        <Empty>Nothing to sort. Whatever you add without a project waits here.</Empty>
      ) : (
        <Card key={first.id} task={first} position={1} total={tasks.length} />
      )}
      {rest.length > 0 && (
        <div className="mt-9">
          <Section title="After this">
            {rest.slice(0, 30).map((task) => <TaskRow key={task.id} task={task} actions={false} />)}
            {rest.length > 30 && <p className="px-2 py-2 text-muted">and {count(rest.length - 30, "more", "more")}</p>}
          </Section>
        </div>
      )}
      {hidden.length > 0 && (
        <div className="mt-9">
          <Section title="Hidden until later">
            {hidden.map((task) => <TaskRow key={task.id} task={task} actions={false} />)}
          </Section>
        </div>
      )}
    </Page>
  );
};
