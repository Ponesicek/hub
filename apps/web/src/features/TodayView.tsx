import { count, longDay } from "../ui/format.ts";
import { liveTasks } from "@hub/domain/rules";
import { todayView, type ProjectRec, type TaskRec } from "@hub/domain/views";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";

import { carryOn, dialog, drop, handOver, putBack } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { Button, Key } from "../ui/Button.tsx";
import { colorOf, Ribbon } from "../ui/Ribbon.tsx";
import { Page, Section } from "./Page.tsx";
import { DoneBox, taskKeys, TaskRow, useOpenTask } from "./TaskRow.tsx";

interface SlotProps {
  readonly task: TaskRec;
  readonly day: number;
  readonly stuck: boolean;
  readonly project: ProjectRec | undefined;
}

const Slot = ({ task, day, stuck, project }: SlotProps) => {
  const open = useOpenTask();
  return (
    <li className="overflow-hidden rounded-2xl bg-surface shadow-[0_1px_2px_rgb(13_47_43/.08),0_8px_24px_-16px_rgb(13_47_43/.35)]">
      <div
        role="button"
        tabIndex={0}
        data-task-row={task.id}
        aria-label={task.title}
        onClick={() => open(task.id)}
        onKeyDown={(event) => taskKeys(event, task, open)}
        className="group flex min-h-20 items-stretch focus-visible:-outline-offset-2"
      >
        <span aria-hidden className="w-2.5 shrink-0" style={{ background: colorOf(project?.color) }} />
        <div className="flex min-w-0 flex-1 items-center gap-4 px-4 py-3.5">
          <DoneBox task={task} />
          <div className="min-w-0 flex-1">
            <p className="font-display text-xl leading-snug font-semibold wrap-anywhere">{task.title}</p>
            <p className="text-sm text-muted">
              {project?.name ?? "No project"}
              {day > 1 && `, day ${day}`}
            </p>
          </div>
          <span className="hidden items-center gap-1 reveal:flex max-sm:hidden!">
            <Button size="small" look="quiet" tabIndex={-1} onClick={(event) => { event.stopPropagation(); putBack(task); }}>
              Put back <Key>B</Key>
            </Button>
            <Button size="small" look="quiet" tabIndex={-1} onClick={(event) => { event.stopPropagation(); handOver(task); }}>
              T3 Code <Key>A</Key>
            </Button>
          </span>
        </div>
      </div>
      {stuck && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-4 py-2 pl-6.5">
          <p className="mr-auto py-1">This has been here for {day} days. What now?</p>
          <Button size="small" onClick={() => dialog.set({ type: "split", taskId: task.id })}>Split it up</Button>
          <Button size="small" onClick={() => handOver(task)}>Give it to T3 Code</Button>
          <Button size="small" onClick={() => putBack(task)}>Put it back</Button>
        </div>
      )}
    </li>
  );
};

export const TodayView = () => {
  const state = useHubState();
  const today = useToday();
  const view = useMemo(() => todayView(state, today), [state, today]);
  const inbox = useMemo(
    () => liveTasks(state).filter((task) => task.place === "inbox" && (task.date === null || task.date <= today)).length,
    [state, today],
  );
  const isNew = state.project.size === 0;

  return (
    <Page title="Today" aside={<p className="pb-1 text-muted">{longDay(today)}</p>}>
      {isNew && (
        <div className="mb-6 rounded-2xl bg-[#0d3b36] p-6 text-[#f2fbf6]">
          <h2 className="text-2xl font-bold">Start with one project</h2>
          <p className="mt-1 mb-4 max-w-prose text-pretty text-[#cfe6dc]">
            Give it a name and a goal. Then add the first few things to do, and pick up to three for today.
          </p>
          <Button className="border-0 bg-[#ffc043] text-[#0d2f2b] hover:bg-[#ffcd68]" onClick={() => dialog.set({ type: "new-project" })}>
            New project
          </Button>
        </div>
      )}

      {view.quiet.map(({ project, days }) => (
        <div key={project.id} className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2 rounded-2xl border border-line px-4 py-3">
          <Ribbon color={project.color} className="mr-1 h-8 w-1.5" />
          <p className="mr-auto">
            <Link to="/projects/$projectId" params={{ projectId: project.id }} className="font-semibold hover:underline">{project.name}</Link>{" "}
            has been quiet for {count(days, "day")}.
          </p>
          <Button size="small" onClick={() => carryOn(project)}>Carry on</Button>
          <Button size="small" onClick={() => dialog.set({ type: "pause", projectId: project.id })}>Pause</Button>
          <Button size="small" onClick={() => drop(project)}>Drop</Button>
        </div>
      ))}

      <ul className="grid gap-3">
        {view.slots.map((slot) => (
          <Slot key={slot.task.id} {...slot} project={state.project.get(slot.task.projectId ?? "")} />
        ))}
        {Array.from({ length: view.free }, (_, index) => (
          <li key={index} className="grid min-h-20 place-items-center rounded-2xl border-2 border-dashed border-line px-4 text-center text-muted">
            {index === 0 && view.next.length > 0 ? <span>Free. Pick something from Next<span className="pointer-coarse:hidden"> with <b className="font-semibold text-ink">T</b></span>.</span> : "Free"}
          </li>
        ))}
      </ul>

      {view.inT3.length > 0 && (
        <div className="mt-9">
          <Section title="In T3 Code">
            {view.inT3.map((task) => (
              <TaskRow key={task.id} task={task} project={state.project.get(task.projectId ?? "")} />
            ))}
          </Section>
        </div>
      )}

      {view.next.length > 0 && (
        <div className="mt-9">
          <Section title="Next">
            {view.next.flatMap(({ project, tasks }) =>
              tasks.map((task) => <TaskRow key={task.id} task={task} project={project} />),
            )}
          </Section>
        </div>
      )}

      {inbox > 0 && (
        <p className="mt-9 px-2 text-muted">
          <Link to="/inbox" className="font-semibold text-ink underline decoration-line decoration-2 underline-offset-4 hover:decoration-current">
            {count(inbox, "thing")} in the Inbox
          </Link>{" "}
          still {inbox === 1 ? "needs" : "need"} a project.
        </p>
      )}
    </Page>
  );
};
