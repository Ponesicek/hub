import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { dayOf } from "@hub/domain/days";
import { noteBody, plainMarkdown } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { newId } from "@hub/domain/ids";
import { activityOf, projectNotes, type HistoryItem, type ProjectRec, type TaskRec } from "@hub/domain/views";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, Ellipsis, FolderOpen, GitCommitHorizontal, GitPullRequest, Globe, GripVertical, Plus, SquareCode } from "lucide-react";
import { useMemo, useState } from "react";

import { dialog, drop, openProjectFolder, resume } from "../actions.ts";
import { authorName, hub, useHubState, useServer, useToday } from "../hub.ts";
import { Button, buttonClass, IconButton } from "../ui/Button.tsx";
import { relativeDay } from "../ui/format.ts";
import { Menu, MenuItem, MenuLine } from "../ui/Menu.tsx";
import { QuietField } from "../ui/QuietField.tsx";
import { colorOf } from "../ui/Ribbon.tsx";
import { sayDone } from "../ui/Toast.tsx";
import { Empty, Section } from "./Page.tsx";
import { ProjectSettings } from "./ProjectSettings.tsx";
import { TaskRow, useOpenTask } from "./TaskRow.tsx";

const HISTORY_PAGE = 20;

const Fact = ({ label, value, placeholder, onSave, readOnly }: { readonly label: string; readonly value: string; readonly placeholder: string; readonly onSave: (value: string) => void; readonly readOnly: boolean }) => (
  <div className="grid gap-x-4 sm:grid-cols-[9rem_1fr]">
    <dt className="pt-1 text-muted">{label}</dt>
    <dd>{readOnly ? <p className="py-1">{value || "–"}</p> : <QuietField label={label} value={value} placeholder={placeholder} onSave={onSave} />}</dd>
  </div>
);

const SortableTask = ({ task }: { readonly task: TaskRec }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "relative z-10 rounded-xl bg-surface shadow-lg" : ""}
    >
      <TaskRow
        task={task}
        handle={
          <button
            type="button"
            {...attributes}
            {...listeners}
            tabIndex={-1}
            aria-label={`Move ${task.title}`}
            onClick={(event) => event.stopPropagation()}
            className="absolute -left-3 cursor-grab touch-none rounded py-1 text-muted/60 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
          >
            <GripVertical size={16} />
          </button>
        }
      />
    </div>
  );
};

const NextList = ({ tasks }: { readonly tasks: ReadonlyArray<TaskRec> }) => {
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
        {tasks.map((task) => <SortableTask key={task.id} task={task} />)}
      </SortableContext>
    </DndContext>
  );
};

const AddTask = ({ projectId }: { readonly projectId: string }) => {
  const [title, setTitle] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "") return;
        hub.act(Rules.createTask(hub.store.state, { title: title.trim(), projectId }, Date.now()), `Added ${title.trim()}`);
        setTitle("");
      }}
      className="mb-1 flex items-center gap-3 rounded-xl px-2 focus-within:bg-hover"
    >
      <Plus size={18} className="mx-0.5 shrink-0 text-muted" />
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        aria-label="New task"
        placeholder="Add a task"
        data-add-task
        className="min-h-11 flex-1 bg-transparent outline-none"
      />
    </form>
  );
};

const icons = { task: Check, commit: GitCommitHorizontal, "pull-request": GitPullRequest } as const;

const HistoryRow = ({ item, today }: { readonly item: HistoryItem; readonly today: string }) => {
  const Icon = icons[item.type];
  const open = useOpenTask();
  const content = (
    <>
      <Icon size={16} className="mt-1 shrink-0 text-muted" />
      <span className="min-w-0 flex-1 wrap-anywhere">{item.title}</span>
      <span className="shrink-0 text-sm leading-6 text-muted">{relativeDay(dayOf(item.at), today)}</span>
    </>
  );
  return (
    <li>
      {item.taskId === null ? (
        <div className="flex gap-3 px-2 py-1.5">{content}</div>
      ) : (
        <button type="button" onClick={() => open(item.taskId ?? undefined)} className="flex w-full gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-hover">
          {content}
        </button>
      )}
    </li>
  );
};

const History = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const today = useToday();
  const [shown, setShown] = useState(HISTORY_PAGE);
  const history = useMemo(() => activityOf(state).get(projectId)?.history ?? [], [state, projectId]);
  if (history.length === 0) return null;
  return (
    <Section title="History">
      <ul>{history.slice(0, shown).map((item) => <HistoryRow key={item.id} item={item} today={today} />)}</ul>
      {history.length > shown && <Button look="quiet" size="small" onClick={() => setShown(shown + 50)}>Show older</Button>}
    </Section>
  );
};

const statusLine = (project: ProjectRec, today: string): string | null =>
  project.status === "dropped"
    ? "Dropped. It's read-only and hidden from every list."
    : project.status === "paused" && !Rules.isActive(project, today)
      ? `Paused${project.pausedUntil === null ? "" : ` until ${relativeDay(project.pausedUntil, today)}`}. Its tasks don't show on Today.`
      : null;

export const ProjectView = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const today = useToday();
  const server = useServer();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const project = state.project.get(projectId);
  const tasks = useMemo(() => Rules.liveTasks(state).filter((task) => task.projectId === projectId && task.place !== "done"), [state, projectId]);
  const notes = useMemo(() => projectNotes(state, projectId), [state, projectId]);

  if (project === undefined || project.deletedAt !== null) {
    return <div className="mx-auto max-w-3xl px-4 pt-10"><Empty>This project isn't here any more. If you deleted it, look in the bin.</Empty></div>;
  }
  const readOnly = project.status === "dropped";
  const save = (fields: Parameters<typeof Rules.editProject>[1]) => hub.act(Rules.editProject(projectId, fields), `Changed ${project.name}`);
  const next = tasks.filter((task) => task.place === "next");
  const active = tasks.filter((task) => task.place === "today" || task.place === "t3");
  const status = statusLine(project, today);

  const addNote = () => {
    const id = newId();
    hub.act(Rules.createNote(projectId, "New note", "", authorName(), Date.now(), id), "Added a note");
    void navigate({ to: "/projects/$projectId/notes/$noteId", params: { projectId, noteId: id } });
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-6 pb-28 md:px-8 md:pt-10 md:pb-16">
      <header className="flex gap-4 md:gap-5">
        <span aria-hidden className="w-2.5 shrink-0 rounded-full" style={{ background: colorOf(project.color) }} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <h1 className="text-3xl leading-tight font-bold tracking-tight wrap-anywhere md:text-4xl">{project.name}</h1>
            <div className="flex flex-wrap items-center gap-1.5">
              {server?.kind === "device" && <Button size="small" onClick={() => openProjectFolder(project)}><SquareCode size={16} /> Open code</Button>}
              {project.repoUrl !== "" && <a href={project.repoUrl} target="_blank" rel="noreferrer" className={buttonClass("normal", "small")}><FolderOpen size={16} /> Repo</a>}
              {project.siteUrl !== "" && <a href={project.siteUrl} target="_blank" rel="noreferrer" className={buttonClass("normal", "small")}><Globe size={16} /> Website</a>}
              <Menu trigger={<IconButton label="Project options"><Ellipsis size={19} /></IconButton>}>
                <MenuItem onSelect={() => setEditing(true)}>Project settings</MenuItem>
                {project.status === "active" ? (
                  <MenuItem onSelect={() => dialog.set({ type: "pause", projectId })}>Pause</MenuItem>
                ) : (
                  <MenuItem onSelect={() => resume(project)}>Start again</MenuItem>
                )}
                {!readOnly && <MenuItem onSelect={() => drop(project)}>Drop</MenuItem>}
                <MenuLine />
                <MenuItem
                  danger
                  onSelect={() => {
                    save({ deletedAt: Date.now() });
                    sayDone("Moved to the bin");
                    void navigate({ to: "/projects" });
                  }}
                >
                  Delete project
                </MenuItem>
              </Menu>
            </div>
          </div>
          <dl className="mt-3 max-w-3xl">
            <Fact label="Goal" value={project.goal} placeholder="What is it for?" onSave={(goal) => save({ goal })} readOnly={readOnly} />
            <Fact label="Finished when" value={project.finishedWhen} placeholder="How will you know it's done?" onSave={(finishedWhen) => save({ finishedWhen })} readOnly={readOnly} />
            <Fact label="Where I stopped" value={project.stoppedAt} placeholder="What were you in the middle of?" onSave={(stoppedAt) => save({ stoppedAt })} readOnly={readOnly} />
          </dl>
        </div>
      </header>

      {status !== null && (
        <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl bg-hover px-4 py-2.5">
          <p className="mr-auto">{status}</p>
          <Button size="small" onClick={() => resume(project)}>Start again</Button>
        </div>
      )}

      <div className="mt-9 grid gap-x-12 gap-y-9 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div>
          {active.length > 0 && <Section title="Working on">{active.map((task) => <TaskRow key={task.id} task={task} />)}</Section>}
          <div className={active.length > 0 ? "mt-9" : ""}>
            <Section title="Next">
              {!readOnly && <AddTask projectId={projectId} />}
              {readOnly ? next.map((task) => <TaskRow key={task.id} task={task} actions={false} />) : <NextList tasks={next} />}
              {next.length === 0 && <p className="px-2 py-2 text-muted">{readOnly ? "Nothing was left." : "The top two tasks here show up on Today."}</p>}
            </Section>
          </div>
        </div>
        <div>
          <Section title="Notes" aside={!readOnly && <Button size="small" onClick={addNote}><Plus size={16} /> New note</Button>}>
            {notes.length === 0 && <p className="px-2 py-2 text-muted">No notes yet.</p>}
            <ul>
              {notes.map((note) => (
                <li key={note.id}>
                  <Link to="/projects/$projectId/notes/$noteId" params={{ projectId, noteId: note.id }} className="block rounded-xl px-2 py-2 hover:bg-hover">
                    <span className="block truncate font-semibold">{note.title}</span>
                    <span className="block truncate text-sm text-muted">
                      {plainMarkdown(state, noteBody(state, note.id)).replace(/[#*_`>[\]-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) || "Empty"}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
          <div className="mt-9"><History projectId={projectId} /></div>
        </div>
      </div>
      {editing && <ProjectSettings project={project} onClose={() => setEditing(false)} />}
    </div>
  );
};
