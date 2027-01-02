import { backlinksTo } from "@hub/domain/notes";
import { bigOf, hasPlan, isHandedOver } from "@hub/domain/tasks";
import { visibleProjects, type TaskRec } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Calendar, Check, Maximize2, Plus, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { addSubTask, dialog, finish, handOverAgain, putBack, remove, reopen, toProject, toToday } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { enterPane, returnToList } from "../ui/cursor.ts";
import { dayLabel } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { startAdding } from "./AddLine.tsx";
import { Backlinks } from "./Backlinks.tsx";
import { Plan, SubTasks } from "./BigTask.tsx";
import { TaskLabels } from "./Labels.tsx";
import { TaskPlanned } from "./Planned.tsx";
import { TaskPriority } from "./Priority.tsx";
import { CopyShortId, Property, T3Properties, TaskPullRequest, TaskDocuments, TaskStatus, value, WrittenIn } from "./TaskFacts.tsx";
import { pictureHandlers, TaskFields } from "./TaskFields.tsx";
import { TaskIcon } from "./TaskIcon.tsx";
import { useOpenTask } from "./TaskRow.tsx";

/** The first sub-task makes a task a big one, which then has a list of them. */
const AddSubTask = ({ task }: { readonly task: TaskRec }) => {
  const [title, setTitle] = useState("");
  return (
    <Property label="Sub-tasks">
      <form
        className="-ml-2 flex h-8 flex-1 items-center gap-1.5 rounded-md px-2 focus-within:bg-hover hover:bg-hover"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() === "") return;
          startAdding();
          addSubTask(task, title.trim());
        }}
      >
        <Plus size={14} className="shrink-0 text-fg-3" />
        <input aria-label="New sub-task" placeholder="Add a sub-task" value={title} onChange={(event) => setTitle(event.target.value)} className="h-full min-w-0 flex-1 bg-transparent outline-none pointer-coarse:text-base" />
      </form>
    </Property>
  );
};

export const TaskPanel = ({ taskId }: { readonly taskId: string }) => {
  const state = useHubState();
  const today = useToday();
  const open = useOpenTask();
  const navigate = useNavigate();
  const panel = useRef<HTMLElement>(null);
  const task = state.task.get(taskId);
  const shown = useShownState(task?.projectId);
  const projects = useMemo(() => visibleProjects(shown).filter((project) => project.status !== "dropped"), [shown]);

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

  const openPage = () => void navigate({ to: "/tasks/$taskId", params: { taskId } });
  useKeys([["open", openPage, () => task !== undefined && hasPlan(state, task)]]);

  if (task === undefined || task.deletedAt !== null) return null;
  const project = task.projectId === null ? undefined : state.project.get(task.projectId);
  const big = bigOf(state, task);
  const found = backlinksTo(state, { kind: "task", id: taskId });
  const mentions = { ...found, documents: found.documents.filter((item) => item.id !== task.noteId) };
  const isPlanned = hasPlan(state, task);
  const canHandOver = task.place !== "done" && !isHandedOver(task);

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
          <CopyShortId task={task} />
        </span>
        {isPlanned && <IconButton label="Open as a page" shortcut="open" onClick={openPage}><Maximize2 /></IconButton>}
        <IconButton label="Delete task" shortcut="remove" onClick={() => { open(undefined); remove(task); }}><Trash2 /></IconButton>
        <IconButton label="Close" shortcut="close" onClick={() => open(undefined)}><X /></IconButton>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-8 max-md:px-4">
        <TaskFields task={task} {...(isPlanned ? { plan: <div className="mt-3"><Plan task={task} /></div> } : {})} />
        {isPlanned && task.projectId !== null && <SubTasks task={task} inPanel />}

        <dl className="mt-5 border-t pt-3">
          <TaskStatus task={task} />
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
          {big !== undefined && (
            <Property label="Part of">
              <Button variant="ghost" className={value} onClick={() => open(big.id)}><TaskIcon task={big} /> <span className="truncate">{big.title}</span></Button>
            </Property>
          )}
          <TaskPriority task={task} />
          <TaskLabels task={task} />
          <Property label="Reminder">
            <Button variant="ghost" className={value} onClick={() => dialog.set({ type: "date", taskId: task.id })}>
              <Calendar className="text-fg-3" /> {task.date === null ? <span className="text-fg-4">Set a date</span> : dayLabel(task.date, today)}
            </Button>
          </Property>
          <TaskPlanned task={task} />
          <T3Properties task={task} />
          <TaskPullRequest task={task} />
          <WrittenIn task={task} />
          <TaskDocuments task={task} />
          {!isPlanned && big === undefined && task.projectId !== null && task.place !== "done" && <AddSubTask task={task} />}
        </dl>
        <Backlinks links={mentions} />
      </div>

      <div className="border-t safe-bottom">
        <div className="flex h-12 items-center gap-1.5 px-4 max-md:h-16">
          {canHandOver && <Button onClick={() => handOverAgain(task)}>{task.place === "t3" && task.handoff !== null ? "Try again" : "Give to T3 Code"}</Button>}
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
