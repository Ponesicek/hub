import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { dayOf } from "@hub/domain/days";
import { newId } from "@hub/domain/ids";
import * as Rules from "@hub/domain/rules";
import { activityOf, projectNotes, taskAttachments, type HistoryItem, type ProjectRec, type TaskRec } from "@hub/domain/views";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, Code, Ellipsis, FileText, GitCommitHorizontal, GitMerge, Github, Globe, GripVertical, Plus } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button, buttonVariants } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { dialog, drop, openProjectFolder, resume } from "../actions.ts";
import { authorName, hub, useHubState, useServer, useToday } from "../hub.ts";
import { noTaskOpen } from "../ui/cursor.ts";
import { dayLabel, relativeDay } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { QuietField } from "../ui/QuietField.tsx";
import { sayDone } from "../ui/toast.ts";
import { Empty, Group, Page, PageTitle } from "./Page.tsx";
import { ProjectSettings } from "./ProjectSettings.tsx";
import { TaskRow, useOpenTask } from "./TaskRow.tsx";

const HISTORY_PAGE = 15;

const Fact = ({ label, value, placeholder, onSave, readOnly }: { readonly label: string; readonly value: string; readonly placeholder: string; readonly onSave: (value: string) => void; readonly readOnly: boolean }) => (
  <div className={`-mx-2 rounded-md px-2 py-1.5 ${readOnly ? "" : "focus-within:bg-hover hover:bg-hover"}`}>
    <dt className="text-xs text-fg-3">{label}</dt>
    <dd className="mt-0.5 text-foreground">
      {readOnly ? <p>{value || "–"}</p> : <QuietField label={label} value={value} placeholder={placeholder} onSave={onSave} />}
    </dd>
  </div>
);

const SortableTask = ({ task, pictures }: { readonly task: TaskRec; readonly pictures: number }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "relative z-20 mx-2 rounded-md bg-popover shadow-popover *:mx-0" : ""}
    >
      <TaskRow
        task={task}
        pictures={pictures}
        handle={
          <button
            type="button"
            {...attributes}
            {...listeners}
            tabIndex={-1}
            aria-label={`Move ${task.title}`}
            onClick={(event) => event.stopPropagation()}
            className="absolute -left-1.5 grid h-full w-4 cursor-grab touch-none place-items-center text-fg-4 opacity-0 group-hover:opacity-100 pointer-coarse:hidden"
          >
            <GripVertical size={13} />
          </button>
        }
      />
    </div>
  );
};

const NextList = ({ tasks }: { readonly tasks: ReadonlyArray<TaskRec> }) => {
  const state = useHubState();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const from = tasks.findIndex((task) => task.id === active.id);
    const to = tasks.findIndex((task) => task.id === over.id);
    if (from === -1 || to === -1) return;
    const [before, after] = from < to ? [tasks[to], tasks[to + 1]] : [tasks[to - 1], tasks[to]];
    hub.act(Rules.reorder(String(active.id), before?.order ?? null, after?.order ?? null), "Moved a task");
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={tasks.map((task) => task.id)} strategy={verticalListSortingStrategy}>
        {tasks.map((task) => <SortableTask key={task.id} task={task} pictures={taskAttachments(state, task.id).length} />)}
      </SortableContext>
    </DndContext>
  );
};

const AddTask = ({ projectId }: { readonly projectId: string }) => {
  const [title, setTitle] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useKeys([["newTask", () => input.current?.focus(), noTaskOpen]]);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "") return;
        hub.act(Rules.createTask(hub.store.state, { title: title.trim(), projectId }, Date.now()), `Added ${title.trim()}`);
        setTitle("");
      }}
      className="group mx-2 h-9 rounded-md focus-within:bg-hover hover:bg-hover max-md:h-12"
    >
      {/* The whole line is the field, and the key sits right after its text. */}
      <label className="flex h-full cursor-text items-center gap-2.5 px-3 max-md:gap-3 max-md:px-2">
        <Plus size={14} className="shrink-0 text-fg-4" />
        <input
          ref={input}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-label="New task"
          placeholder="Add a task"
          className="h-full flex-1 bg-transparent outline-none placeholder-shown:field-sizing-content placeholder-shown:flex-none pointer-coarse:text-base"
        />
        {title === "" && <span className="flex group-focus-within:hidden"><KeyHint of="newTask" /></span>}
      </label>
    </form>
  );
};

const HistoryRow = ({ item, today }: { readonly item: HistoryItem; readonly today: string }) => {
  const open = useOpenTask();
  const content = (
    <>
      {item.type === "commit" ? (
        <GitCommitHorizontal size={14} className="shrink-0 text-fg-4" />
      ) : item.type === "pull-request" ? (
        <GitMerge size={14} className="shrink-0 text-accent-text" />
      ) : (
        <StatusIcon place="done" />
      )}
      <span className="min-w-0 flex-1 truncate" title={item.title}>{item.title}</span>
      <span className="shrink-0 text-xs text-fg-4">{dayLabel(dayOf(item.at), today)}</span>
    </>
  );
  const row = "flex h-7.5 w-full items-center gap-2 text-left text-fg-2";
  return (
    <li>
      {item.taskId === null ? (
        <div className={row}>{content}</div>
      ) : (
        <button type="button" onClick={() => open(item.taskId ?? undefined)} className={`${row} -mx-2 w-[calc(100%+1rem)]! rounded-md px-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`}>
          {content}
        </button>
      )}
    </li>
  );
};

const RailSection = ({ title, aside, children }: { readonly title: string; readonly aside?: ReactNode; readonly children: ReactNode }) => (
  <section className="border-t px-5 py-3 first:border-t-0 max-md:px-4">
    <div className="flex h-7 items-center justify-between">
      <h2 className="text-xs font-medium text-fg-3">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

const statusLine = (project: ProjectRec, today: string): string | null =>
  project.status === "dropped"
    ? "Dropped. It’s read-only and hidden from every list."
    : project.status === "paused" && !Rules.isActive(project, today)
      ? `Paused${project.pausedUntil === null ? "" : ` until ${relativeDay(project.pausedUntil, today)}`}. Its tasks don’t show on Today.`
      : null;

/** Where you are, and the way back up. */
export const Crumbs = ({ project, children }: { readonly project?: ProjectRec; readonly children: ReactNode }) => (
  <>
    <Link to="/projects" className="text-fg-3 hover:text-foreground max-md:hidden">Projects</Link>
    <ChevronRight size={14} className="shrink-0 text-fg-4 max-md:hidden" />
    {project !== undefined && (
      <>
        <Link to="/projects/$projectId" params={{ projectId: project.id }} className="flex min-w-0 items-center gap-1.5 text-fg-3 hover:text-foreground">
          <ProjectMark color={project.color} /> <span className="truncate">{project.name}</span>
        </Link>
        <ChevronRight size={14} className="shrink-0 text-fg-4" />
      </>
    )}
    {children}
  </>
);

export const ProjectView = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const today = useToday();
  const server = useServer();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [shown, setShown] = useState(HISTORY_PAGE);
  const project = state.project.get(projectId);
  const tasks = useMemo(() => Rules.liveTasks(state).filter((task) => task.projectId === projectId && task.place !== "done"), [state, projectId]);
  const notes = useMemo(() => projectNotes(state, projectId), [state, projectId]);
  const history = useMemo(() => activityOf(state).get(projectId)?.history ?? [], [state, projectId]);

  if (project === undefined || project.deletedAt !== null) {
    return <Page title={<PageTitle>Project</PageTitle>}><Empty title="This project isn’t here any more">If you deleted it, look in the bin.</Empty></Page>;
  }
  const readOnly = project.status === "dropped";
  const save = (fields: Parameters<typeof Rules.editProject>[1]) => hub.act(Rules.editProject(projectId, fields), `Changed ${project.name}`);
  const groups = (["today", "t3"] as const).map((place) => ({ place, tasks: tasks.filter((task) => task.place === place) })).filter((group) => group.tasks.length > 0);
  const next = tasks.filter((task) => task.place === "next");
  const status = statusLine(project, today);
  const linkClass = buttonVariants({ variant: "ghost", size: "default" });

  const addNote = () => {
    const id = newId();
    hub.act(Rules.createNote(projectId, "New note", "", authorName(), Date.now(), id), "Added a note");
    void navigate({ to: "/projects/$projectId/notes/$noteId", params: { projectId, noteId: id } });
  };

  return (
    <Page
      title={
        <Crumbs>
          <ProjectMark color={project.color} />
          <PageTitle>{project.name}</PageTitle>
          <DropdownMenu>
            <DropdownMenuTrigger render={<IconButton label="Project options" size="icon-sm"><Ellipsis /></IconButton>} />
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => setEditing(true)}>Project settings</DropdownMenuItem>
              {project.status === "active" ? (
                <DropdownMenuItem onSelect={() => dialog.set({ type: "pause", projectId })}>Pause</DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => resume(project)}>Start again</DropdownMenuItem>
              )}
              {!readOnly && <DropdownMenuItem onSelect={() => drop(project)}>Drop</DropdownMenuItem>}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  save({ deletedAt: Date.now() });
                  sayDone("Moved to the bin");
                  void navigate({ to: "/projects" });
                }}
              >
                Delete project
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Crumbs>
      }
      actions={
        <>
          {project.repoUrl !== "" && <a href={project.repoUrl} target="_blank" rel="noreferrer" className={linkClass}><Github className="text-fg-3" /> <span className="max-md:sr-only">Repo</span></a>}
          {project.siteUrl !== "" && <a href={project.siteUrl} target="_blank" rel="noreferrer" className={linkClass}><Globe className="text-fg-3" /> <span className="max-md:sr-only">Website</span></a>}
          {server?.kind === "device" && <Button variant="outline" onClick={() => openProjectFolder(project)}><Code className="text-fg-3" /> Open code</Button>}
        </>
      }
    >
      {status !== null && (
        <div className="flex min-h-10 items-center gap-3 border-b px-5 py-1.5 text-fg-2 max-md:px-4">
          <p className="mr-auto">{status}</p>
          <Button size="sm" variant="outline" onClick={() => resume(project)}>Start again</Button>
        </div>
      )}
      {/* The rail moves under the tasks when a task is open beside them or the window is narrow. */}
      <div className="flex min-h-full flex-col @3xl:flex-row">
        <div className="min-w-0 flex-1 pb-6">
          {groups.map((group) => (
            <Group key={group.place} icon={<StatusIcon place={group.place} />} title={group.place === "today" ? "Today" : "In T3 Code"} count={group.tasks.length}>
              {group.tasks.map((task) => <TaskRow key={task.id} task={task} pictures={taskAttachments(state, task.id).length} />)}
            </Group>
          ))}
          <Group icon={<StatusIcon place="next" />} title="Next" count={next.length}>
            {readOnly ? next.map((task) => <TaskRow key={task.id} task={task} actions={false} />) : <NextList tasks={next} />}
            {!readOnly && <AddTask projectId={projectId} />}
          </Group>
        </div>
        <div className="shrink-0 border-t @3xl:w-80 @3xl:border-t-0 @3xl:border-l">
          <RailSection title="About">
            <dl>
              <Fact label="Goal" value={project.goal} placeholder="What is it for?" onSave={(goal) => save({ goal })} readOnly={readOnly} />
              <Fact label="Finished when" value={project.finishedWhen} placeholder="How will you know it’s done?" onSave={(finishedWhen) => save({ finishedWhen })} readOnly={readOnly} />
              <Fact label="Where I stopped" value={project.stoppedAt} placeholder="What were you in the middle of?" onSave={(stoppedAt) => save({ stoppedAt })} readOnly={readOnly} />
            </dl>
          </RailSection>
          <RailSection title="Notes" aside={!readOnly && <IconButton label="New note" size="icon-sm" onClick={addNote}><Plus /></IconButton>}>
            {notes.length === 0 && <p className="py-1 text-fg-4">No notes yet</p>}
            {notes.map((note) => (
              <Link key={note.id} to="/projects/$projectId/notes/$noteId" params={{ projectId, noteId: note.id }} className="-mx-2 flex h-7.5 items-center gap-2 rounded-md px-2 text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11">
                <FileText size={14} className="shrink-0 text-fg-3" /> <span className="truncate">{note.title}</span>
              </Link>
            ))}
          </RailSection>
          {history.length > 0 && (
            <RailSection title="History">
              <ul>{history.slice(0, shown).map((item) => <HistoryRow key={item.id} item={item} today={today} />)}</ul>
              {history.length > shown && <Button size="sm" variant="ghost" className="mt-1 -ml-2 text-fg-3" onClick={() => setShown(shown + 50)}>Show older</Button>}
            </RailSection>
          )}
        </div>
      </div>
      {editing && <ProjectSettings project={project} onClose={() => setEditing(false)} />}
    </Page>
  );
};
