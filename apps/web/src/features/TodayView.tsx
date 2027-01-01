import { liveTasks, reorderToday, settingsOf } from "@hub/domain/rules";
import { bigOf, progressOf } from "@hub/domain/tasks";
import { taskAttachments, todayView, type TaskRec } from "@hub/domain/views";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Moon, Settings } from "lucide-react";
import { useMemo } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";

import { carryOn, dialog, drop, handOver, putBack } from "../actions.ts";
import { hub, useToday } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { count, longDay } from "../ui/format.ts";
import { Empty, Group, Page, PageTitle } from "./Page.tsx";
import { PageProfile, useEmptyProfile } from "./Profiles.tsx";
import { SortableTasks } from "./TaskList.tsx";
import { RowQuestion, TaskRow } from "./TaskRow.tsx";

export const TodayView = () => {
  const state = useShownState();
  const emptyProfile = useEmptyProfile();
  const today = useToday();
  const view = useMemo(() => todayView(state, today), [state, today]);
  const limit = settingsOf(state).todayLimit;
  const inbox = useMemo(
    () => liveTasks(state).filter((task) => task.place === "inbox" && (task.date === null || task.date <= today)).length,
    [state, today],
  );
  const projectOf = (id: string | null) => state.project.get(id ?? "");
  const bigNameOf = (task: TaskRec) => bigOf(state, task)?.title;
  const progressIn = (task: TaskRec) => {
    const progress = progressOf(state, task.id);
    return progress === undefined ? {} : { progress };
  };
  const picturesOf = (id: string) => taskAttachments(state, id).length;

  return (
    <Page title={<PageTitle>Today</PageTitle>} actions={
        <>
          <PageProfile />
          {/* A phone hasn't room for both. */}
          <span className="text-fg-3 max-md:peer-data-profile:hidden">{longDay(today)}</span>
          {/* On a computer this is in the sidebar. */}
          <Link to="/settings" aria-label="Settings" className="grid size-10 place-items-center text-fg-3 md:hidden"><Settings size={19} strokeWidth={1.75} /></Link>
        </>
      }>
      {emptyProfile ?? (state.project.size === 0 ? (
        <Empty title="Start with one project">
          <p>Give it a name and a goal, add the first few things to do, and pick up to three for today.</p>
          <Button className="mt-4" onClick={() => dialog.set({ type: "new-project" })}>
            New project
          </Button>
        </Empty>
      ) : (
        <div className="pb-10">
          {view.quiet.map(({ project, days }) => (
            <div key={project.id} className="flex min-h-10 flex-wrap items-center gap-x-2.5 gap-y-1 border-b px-5 py-1 max-md:px-4">
              <Moon size={14} className="shrink-0 text-amber" />
              <p className="mr-auto min-w-0 text-fg-2">
                <Link to="/projects/$projectId" params={{ projectId: project.id }} className="font-medium text-foreground hover:underline">
                  {project.name}
                </Link>{" "}
                has been quiet for {count(days, "day")}
              </p>
              <div className="flex items-center gap-1.5 max-md:pb-1.5">
                <Button size="sm" variant="outline" onClick={() => carryOn(project)}>Carry on</Button>
                <Button size="sm" variant="ghost" onClick={() => dialog.set({ type: "pause", projectId: project.id })}>Pause</Button>
                <Button size="sm" variant="ghost" onClick={() => drop(project)}>Drop</Button>
              </div>
            </div>
          ))}

          <Group icon={<StatusIcon place="today" />} title="Today" count={limit === null ? view.slots.length : `${view.slots.length} of ${limit}`}>
            <SortableTasks tasks={view.slots.map(({ task }) => task)} onMove={(id, to) => hub.act(reorderToday(state, id, to), "Moved a task")}>
              {(task, handle) => {
                const { day, stuck } = view.slots.find((slot) => slot.task.id === task.id) ?? { day: 1, stuck: false };
                return (
                  <>
                    <TaskRow
                      task={task}
                      handle={handle}
                      project={projectOf(task.projectId)}
                      partOf={bigNameOf(task)}
                      pictures={picturesOf(task.id)}
                      note={day > 1 && !stuck && `Day ${day}`}
                    />
                    {stuck && (
                      <RowQuestion
                        actions={
                          <>
                            <Button size="sm" variant="outline" onClick={() => dialog.set({ type: "split", taskId: task.id })}>Split it up</Button>
                            <Button size="sm" variant="outline" onClick={() => handOver(task)}>Give it to T3 Code</Button>
                            <Button size="sm" variant="outline" onClick={() => putBack(task)}>Put it back</Button>
                          </>
                        }
                      >
                        <span className="text-amber">Here for {day} days.</span> What now?
                      </RowQuestion>
                    )}
                  </>
                );
              }}
            </SortableTasks>
            {view.free > 0 && (
              <p className="mx-2 flex h-9 items-center gap-2.5 px-3 text-fg-4 max-md:h-12 max-md:gap-3 max-md:px-2">
                <StatusIcon place="inbox" />
                {view.next.length === 0 ? (
                  "Nothing waiting in Next"
                ) : (
                  <span className="flex items-center gap-1.5">
                    Pick something from Next <KeyHint of="today" />
                  </span>
                )}
              </p>
            )}
          </Group>

          {view.inT3.length > 0 && (
            <Group icon={<StatusIcon place="t3" />} title="In progress" count={view.inT3.length}>
              {view.inT3.map((task) => (
                <TaskRow key={task.id} task={task} project={projectOf(task.projectId)} partOf={bigNameOf(task)} pictures={picturesOf(task.id)} {...progressIn(task)} />
              ))}
            </Group>
          )}

          {view.next.length > 0 && (
            <Group icon={<StatusIcon place="next" />} title="Next" aside={<span className="text-xs text-fg-3">The top two of each project</span>}>
              {view.next.flatMap(({ project, tasks }) =>
                tasks.map((task) => <TaskRow key={task.id} task={task} project={project} partOf={bigNameOf(task)} pictures={picturesOf(task.id)} {...progressIn(task)} />),
              )}
            </Group>
          )}

          {inbox > 0 && (
            <Link to="/inbox" className="mx-2 mt-1 flex h-9 items-center gap-2.5 rounded-md px-3 text-fg-3 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:h-12 max-md:gap-3 max-md:px-2">
              <StatusIcon place="inbox" />
              {count(inbox, "thing")} in the Inbox {inbox === 1 ? "needs" : "need"} a project
              <ArrowRight size={14} />
            </Link>
          )}
        </div>
      ))}
    </Page>
  );
};
