import { backlinksTo } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { isHandedOver, placeOf } from "@hub/domain/tasks";
import { taskAttachments } from "@hub/domain/views";
import { Link, Navigate } from "@tanstack/react-router";
import { ChevronRight, Ellipsis } from "lucide-react";
import { useMemo, useState } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { copyPrompt, dialog, handOverAgain, reopen } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { currentId, noTaskOpen } from "../ui/cursor.ts";
import { dayLabel } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { QuietField } from "../ui/QuietField.tsx";
import { Backlinks } from "./Backlinks.tsx";
import { Plan, SubTasks } from "./BigTask.tsx";
import { focusEditor } from "./DocumentBody.tsx";
import { TaskLabels } from "./Labels.tsx";
import { Empty, Page, PageTitle } from "./Page.tsx";
import { Pictures } from "./Pictures.tsx";
import { TaskPlanned } from "./Planned.tsx";
import { TaskPriority } from "./Priority.tsx";
import { Property, T3Properties, TaskPullRequest, TaskDocuments, TaskStatus, WrittenIn } from "./TaskFacts.tsx";
import { TaskLinks } from "./TaskFields.tsx";
import { TaskMenuItems } from "./TaskMenu.tsx";

/** A big task: what it's about, and the smaller tasks it takes. */
export const TaskPage = ({ taskId }: { readonly taskId: string }) => {
  const state = useHubState();
  const today = useToday();
  const task = state.task.get(taskId);
  const links = useMemo(() => backlinksTo(state, { kind: "task", id: taskId }), [state, taskId]);
  const [wasThere] = useState(task?.deletedAt === null);
  useKeys([
    ["edit", focusEditor, noTaskOpen],
    ["copyPrompt", () => task !== undefined && void copyPrompt(task), () => currentId() === undefined],
  ]);

  if (task === undefined || task.deletedAt !== null) {
    // You just deleted it here, so there's nothing to explain.
    if (wasThere && task?.projectId != null) return <Navigate to="/projects/$projectId/tasks" params={{ projectId: task.projectId }} replace />;
    return <Page title={<PageTitle>Task</PageTitle>}><Empty title="This task isn’t here any more">If you deleted it, look in the bin.</Empty></Page>;
  }
  const project = state.project.get(task.projectId ?? "");
  const readOnly = project?.status === "dropped";
  const place = placeOf(state, task);
  const canHandOver = !readOnly && place !== "done" && !isHandedOver(task);

  return (
    <Page
      title={
        <>
          <Link to="/projects" className="text-fg-3 hover:text-foreground max-md:hidden">Projects</Link>
          <ChevronRight size={14} className="shrink-0 text-fg-4 max-md:hidden" />
          {project !== undefined && (
            <>
              <Link to="/projects/$projectId/tasks" params={{ projectId: project.id }} className="flex min-w-0 shrink items-center gap-1.5 text-fg-3 hover:text-foreground">
                <ProjectMark color={project.color} /> <span className="truncate max-md:sr-only">{project.name}</span>
              </Link>
              <ChevronRight size={14} className="shrink-0 text-fg-4" />
            </>
          )}
          <PageTitle>{task.title}</PageTitle>
          {!readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton label="Task options" size="icon-sm"><Ellipsis /></IconButton>} />
              <DropdownMenuContent>
                <TaskMenuItems taskId={taskId} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>
      }
      actions={
        place === "done" ? (
          !readOnly && <Button variant="outline" onClick={() => reopen(task)}>Reopen</Button>
        ) : (
          canHandOver && <Button variant="outline" onClick={() => handOverAgain(task)}>{task.place === "t3" && task.handoff !== null ? "Try again" : "Give to T3 Code"}</Button>
        )
      }
    >
      <div className="mx-auto max-w-190 px-8 pt-10 pb-[20vh] max-md:px-4 max-md:pt-6">
        {readOnly ? (
          <p className="text-title font-semibold tracking-[-0.018em]">{task.title}</p>
        ) : (
          <QuietField label="Task name" value={task.title} required onSave={(title) => hub.act(Rules.editTask(taskId, { title }), "Renamed a task")} className="text-title font-semibold tracking-[-0.018em]" />
        )}
        <dl className="mt-3">
          {!readOnly && <TaskStatus task={task} />}
          {!readOnly && <TaskPriority task={task} />}
          {!readOnly && <TaskLabels task={task} />}
          <T3Properties task={task} />
          <TaskPullRequest task={task} />
          {task.date !== null && (
            <Property label="Reminder">
              <Button variant="ghost" className="-ml-2 px-2 font-normal" onClick={() => dialog.set({ type: "date", taskId })}>{dayLabel(task.date, today)}</Button>
            </Property>
          )}
          {!readOnly && <TaskPlanned task={task} />}
          <WrittenIn task={task} />
          {task.documentIds.length > 0 && <TaskDocuments task={task} />}
        </dl>
        <TaskLinks task={task} />
        {taskAttachments(state, taskId).length > 0 && <Pictures taskId={taskId} />}
        <div className="mt-6"><Plan task={task} readOnly={readOnly} /></div>
        <SubTasks task={task} readOnly={readOnly} />
        <Backlinks links={links} />
      </div>
    </Page>
  );
};
