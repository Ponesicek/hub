import { tasksByColumn } from "@hub/domain/board";
import { dayOf } from "@hub/domain/days";
import { ganttOf } from "@hub/domain/gantt";
import { backlinksTo, documentsOf, homeId, titleOf } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { sorts } from "@hub/domain/sorts";
import { bigOf } from "@hub/domain/tasks";
import { activityOf, taskAttachments, type HistoryItem, type ProjectRec, type TaskRec } from "@hub/domain/views";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowDownUp, ChartGantt, Check, ChevronRight, Code, Ellipsis, GitCommitHorizontal, GitMerge, Github, Globe, Link2, List, Plus, SquareKanban } from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { placeNames, StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { dialog, drop, newDocument, openProjectFolder, resume, sortNames, sortProject } from "../actions.ts";
import { authorName, hub, useHubState, useServer, useToday } from "../hub.ts";
import { noTaskOpen } from "../ui/cursor.ts";
import { dayLabel, relativeDay } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { QuietField } from "../ui/QuietField.tsx";
import { makeCell } from "../ui/store.ts";
import { sayDone } from "../ui/toast.ts";
import { AddLine, startAdding } from "./AddLine.tsx";
import { Board } from "./Board.tsx";
import { DocumentBody } from "./DocumentBody.tsx";
import { DocumentRow, DocumentTree, useOpenDocument } from "./DocumentList.tsx";
import { Gantt } from "./Gantt.tsx";
import { LabelBar, LabelChips, useShownLabel } from "./Labels.tsx";
import { Empty, Group, Page, PageTitle } from "./Page.tsx";
import { ProjectSettings } from "./ProjectSettings.tsx";
import { TaskIcon } from "./TaskIcon.tsx";
import { TaskLine, TaskList } from "./TaskList.tsx";
import { TaskRow, useOpenTask } from "./TaskRow.tsx";
import { useDocumentText } from "./useDocumentText.ts";

const HISTORY_PAGE = 40;
const DONE_PAGE = 20;

/** One line of what a project is: its name on the left, and the rest of the line for what it says. */
const Property = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div className="flex">
    <dt className="w-32 shrink-0 py-1 text-fg-3 max-md:w-28">{label}</dt>
    <dd className="min-w-0 flex-1">{children}</dd>
  </div>
);

interface FactProps {
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly onSave: (value: string) => void;
  readonly readOnly: boolean;
}

const Fact = ({ label, value, placeholder, onSave, readOnly }: FactProps) => (
  <Property label={label}>
    <div className={`-mx-2 rounded-md px-2 py-1 ${readOnly ? "" : "focus-within:bg-hover hover:bg-hover"}`}>
      {readOnly ? <p>{value || "–"}</p> : <QuietField label={label} value={value} placeholder={placeholder} onSave={onSave} />}
    </div>
  </Property>
);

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

const inline = "-mx-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:-my-1 pointer-coarse:h-9 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-fg-3";

const WebLink = ({ url, icon, children }: { readonly url: string; readonly icon: ReactNode; readonly children: ReactNode }) => (
  <a href={url} target="_blank" rel="noreferrer" title={url} className={inline}>{icon} <span className="truncate">{children}</span></a>
);

/** The project's web addresses, one after another on the same line. */
const ProjectLinks = ({ project, readOnly }: { readonly project: ProjectRec; readonly readOnly: boolean }) => {
  const links = Rules.projectLinks(useHubState(), project.id);
  const isEmpty = links.length === 0 && project.repoUrl === "" && project.siteUrl === "";
  const add = () => dialog.set({ type: "link", projectId: project.id });
  return (
    <div className="flex flex-wrap items-center gap-x-5 pointer-coarse:gap-y-2">
      {project.repoUrl !== "" && <WebLink url={project.repoUrl} icon={<Github />}>Repository</WebLink>}
      {project.siteUrl !== "" && <WebLink url={project.siteUrl} icon={<Globe />}>Website</WebLink>}
      {links.map((link) => {
        const name = link.title || link.url.replace(/^https?:\/\/(www\.)?/, "");
        return (
          <span key={link.id} className="group relative flex min-w-0 max-w-64 items-center">
            <WebLink url={link.url} icon={<Link2 />}>{name}</WebLink>
            {!readOnly && (
              // Over the end of the name, so that nothing moves when it appears.
              <span className="absolute -right-2 rounded-md bg-background opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:static pointer-coarse:opacity-100">
                <DropdownMenu>
                  <DropdownMenuTrigger render={<IconButton label={`Options for the link ${name}`} size="icon-sm"><Ellipsis /></IconButton>} />
                  <DropdownMenuContent>
                    <DropdownMenuItem onSelect={() => dialog.set({ type: "link", projectId: project.id, linkId: link.id })}>Edit</DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onSelect={() => { hub.act(Rules.editLink(link.id, { deletedAt: Date.now() }), "Removed a link"); sayDone("Removed"); }}>Remove</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            )}
          </span>
        );
      })}
      {!readOnly && (isEmpty ? <button type="button" onClick={add} className={`${inline} text-fg-4`}>Add a link</button> : <IconButton label="Add a link" size="icon-sm" className="-ml-2 text-fg-4" onClick={add}><Plus /></IconButton>)}
      {readOnly && isEmpty && <p className="py-1">–</p>}
    </div>
  );
};

const statusLine = (project: ProjectRec, today: string): string | null =>
  project.status === "dropped"
    ? "Dropped. It’s read-only and hidden from every list."
    : project.status === "paused" && !Rules.isActive(project, today)
      ? `Paused${project.pausedUntil === null ? "" : ` until ${relativeDay(project.pausedUntil, today)}`}. Its tasks don’t show on Today.`
      : null;

const tab = "relative flex h-9 items-center gap-1.5 text-fg-3 outline-none hover:text-foreground focus-visible:text-foreground data-[status=active]:font-medium data-[status=active]:text-foreground data-[status=active]:after:absolute data-[status=active]:after:inset-x-0 data-[status=active]:after:-bottom-px data-[status=active]:after:h-0.5 data-[status=active]:after:rounded-full data-[status=active]:after:bg-foreground";

/** How many tasks are left in a project. A big one counts as what's left of it. */
const openCount = (state: ReturnType<typeof useHubState>, projectId: string): number => activityOf(state).get(projectId)?.open ?? 0;

/** A choice between two ways to show something, which this device remembers. */
const makeSwitch = (key: string) => {
  const cell = makeCell(localStorage.getItem(key) === "yes");
  const set = (value: boolean): void => {
    localStorage.setItem(key, value ? "yes" : "no");
    cell.set(value);
  };
  return { use: cell.use, set };
};
const taskViews = [
  { id: "list", name: "List", icon: <List /> },
  { id: "board", name: "Board", icon: <SquareKanban /> },
  { id: "gantt", name: "Gantt chart", icon: <ChartGantt /> },
] as const;
type TaskView = (typeof taskViews)[number]["id"];

const VIEW = "hub.tasks";
/** How this device shows a project's tasks. Before the Gantt chart it only remembered whether that's a board. */
const taskView = makeCell<TaskView>(taskViews.find(({ id }) => id === localStorage.getItem(VIEW))?.id ?? (localStorage.getItem("hub.board") === "yes" ? "board" : "list"));
const showTasksAs = (view: TaskView): void => {
  localStorage.setItem(VIEW, view);
  taskView.set(view);
};
/** Whether the list also shows what's done, and what was canceled. */
const showsOver = { done: makeSwitch("hub.done"), canceled: makeSwitch("hub.canceled") };

/** Switches between the list, the board and the Gantt chart. */
const ViewSwitch = () => {
  const view = taskView.use();
  useKeys([["board", () => showTasksAs(taskViews[(taskViews.findIndex(({ id }) => id === view) + 1) % taskViews.length]?.id ?? "list"), noTaskOpen]]);
  const look = "text-fg-3 aria-pressed:bg-selected aria-pressed:text-foreground";
  return (
    <div role="group" aria-label="Show tasks as" className="-mr-1.5 ml-auto flex items-center gap-0.5">
      {taskViews.map(({ id, name, icon }) => <IconButton key={id} label={name} shortcut="board" size="icon-sm" aria-pressed={id === view} className={look} onClick={() => showTasksAs(id)}>{icon}</IconButton>)}
    </div>
  );
};

const tabs = ["/projects/$projectId", "/projects/$projectId/tasks", "/projects/$projectId/history"] as const;

interface ProjectFrameProps {
  readonly projectId: string;
  readonly on: (typeof tabs)[number];
  /** At the end of the line with the tabs. */
  readonly aside?: ReactNode;
  readonly fills?: boolean;
  readonly children: (project: ProjectRec, readOnly: boolean) => ReactNode;
}

/** What the tabs of a project share: where you are, its actions and the tabs themselves. */
const ProjectFrame = ({ projectId, on, aside, fills = false, children }: ProjectFrameProps) => {
  const state = useHubState();
  const today = useToday();
  const server = useServer();
  const navigate = useNavigate();
  const openDocument = useOpenDocument();
  const [editing, setEditing] = useState(false);
  const project = state.project.get(projectId);
  const readOnly = project?.status === "dropped";
  useKeys([
    ["switchTab", () => void navigate({ to: tabs[(tabs.indexOf(on) + 1) % tabs.length] ?? on, params: { projectId } })],
    ["newDocument", () => openDocument(newDocument(projectId)), () => noTaskOpen() && !readOnly],
  ]);

  if (project === undefined || project.deletedAt !== null) {
    return <Page title={<PageTitle>Project</PageTitle>}><Empty title="This project isn’t here any more">If you deleted it, look in the bin.</Empty></Page>;
  }
  const status = statusLine(project, today);

  return (
    <Page
      fills={fills}
      title={
        <>
          <Link to="/projects" className="text-fg-3 hover:text-foreground max-md:hidden">Projects</Link>
          <ChevronRight size={14} className="shrink-0 text-fg-4 max-md:hidden" />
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
                  hub.act(Rules.editProject(projectId, { deletedAt: Date.now() }), `Deleted ${project.name}`);
                  sayDone("Moved to the bin");
                  void navigate({ to: "/projects" });
                }}
              >
                Delete project
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      actions={server?.kind === "device" && <Button variant="outline" onClick={() => openProjectFolder(project)}><Code className="text-fg-3" /> Open code</Button>}
    >
      <nav aria-label="Project" className="flex shrink-0 gap-5 border-b px-5 max-md:px-4">
        <Link to="/projects/$projectId" params={{ projectId }} activeOptions={{ exact: true, includeSearch: false }} className={tab}>Overview</Link>
        <Link to="/projects/$projectId/tasks" params={{ projectId }} activeOptions={{ includeSearch: false }} className={tab}>
          Tasks <span className="font-normal text-fg-3 tabular-nums">{openCount(state, projectId)}</span>
        </Link>
        <Link to="/projects/$projectId/history" params={{ projectId }} activeOptions={{ includeSearch: false }} className={tab}>History</Link>
        {aside}
      </nav>
      {status !== null && (
        <div className="flex min-h-10 shrink-0 items-center gap-3 border-b px-5 py-1.5 text-fg-2 max-md:px-4">
          <p className="mr-auto">{status}</p>
          <Button size="sm" variant="outline" onClick={() => resume(project)}>Start again</Button>
        </div>
      )}
      {children(project, readOnly)}
      {editing && <ProjectSettings project={project} onClose={() => setEditing(false)} />}
    </Page>
  );
};

const sortReasons = { priority: "priority", date: "date", newest: "age" } as const;

/** What the Next list goes by. It's the project's, so every device and Today have the same tasks on top. */
const SortMenu = ({ project }: { readonly project: ProjectRec }) => (
  <DropdownMenu>
    <DropdownMenuTrigger render={<Button size="sm" variant="ghost" aria-label={`Sorted by: ${sortNames[project.sort]}`} className="-mr-2 font-normal text-fg-3" />}>
      <ArrowDownUp /> {project.sort === "manual" ? "Sort" : sortNames[project.sort]}
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {sorts.map((sort) => (
        <DropdownMenuItem key={sort} onSelect={() => sortProject(project, sort)}>
          <span className="flex-1 pr-6">{sortNames[sort]}</span>
          {sort === project.sort && <Check className="text-fg-2" />}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** What's done or canceled, with the latest first. It's folded away until you ask for it. */
const TasksThatAreOver = ({ status, tasks, readOnly }: { readonly status: "done" | "canceled"; readonly tasks: ReadonlyArray<TaskRec>; readonly readOnly: boolean }) => {
  const state = useHubState();
  const today = useToday();
  const isOpen = showsOver[status].use();
  const [shown, setShown] = useState(DONE_PAGE);
  if (tasks.length === 0) return null;
  return (
    <Group icon={<StatusIcon place={status} />} title={placeNames[status]} count={tasks.length} fold={{ isOpen, onToggle: () => showsOver[status].set(!isOpen) }}>
      <div data-finished>
        {tasks.slice(0, shown).map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            pictures={taskAttachments(state, task.id).length}
            actions={!readOnly}
            labels={<LabelChips task={task} />}
            {...(task.doneAt === null ? {} : { note: dayLabel(dayOf(task.doneAt), today) })}
          />
        ))}
      </div>
      {tasks.length > shown && <Button size="sm" variant="ghost" className="mx-2 mt-1 text-fg-3" onClick={() => setShown(shown + 50)}>Show older</Button>}
    </Group>
  );
};

/** The project's tasks, as a list, a board or a Gantt chart. */
export const ProjectTasks = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const label = useShownLabel(projectId);
  const view = taskView.use();
  const tasks = useMemo(() => tasksByColumn(state, projectId, label?.id), [state, projectId, label?.id]);
  const gantt = useMemo(() => (view === "gantt" ? ganttOf(state, projectId, label?.id) : undefined), [view, state, projectId, label?.id]);
  return (
    <ProjectFrame projectId={projectId} on="/projects/$projectId/tasks" aside={<ViewSwitch />} fills={view !== "list"}>
      {(project, readOnly) => {
        const { sort } = project;
        const fixed = sort === "manual" ? undefined : `This list is sorted by ${sortReasons[sort]}. Choose “${sortNames.manual}” to move tasks.`;
        const labelBar = <LabelBar projectId={projectId} readOnly={readOnly} />;
        const sortMenu = !readOnly && <SortMenu project={project} />;
        const addLine = !readOnly && <AddLine label="New task" placeholder={label === undefined ? "Add a task" : `Add a task to ${label.name}`} onAdd={(title) => hub.act(Rules.createTask(hub.store.state, { title, projectId, labelIds: label === undefined ? [] : [label.id] }, Date.now()), `Added ${title}`)} />;
        // With a scope of its own, `h` goes a column to the left and doesn't also close the label.
        if (gantt !== undefined) return <>{labelBar}<HotkeysProvider scope="gantt"><Gantt key={projectId} project={project} gantt={gantt} label={label} readOnly={readOnly} addLine={addLine} /></HotkeysProvider></>;
        if (view === "board") return <>{labelBar}<HotkeysProvider scope="board"><Board tasks={tasks} readOnly={readOnly} fixed={fixed} sortMenu={sortMenu} addLine={addLine} /></HotkeysProvider></>;
        const { next, today, t3, done, canceled } = tasks;
        const row = (task: TaskRec) => <TaskLine key={task.id} task={task} actions={!readOnly} />;
        return (
          <div className="pb-6">
            {labelBar}
            {today.length > 0 && <Group icon={<StatusIcon place="today" />} title="Today" count={today.length}>{today.map(row)}</Group>}
            {t3.length > 0 && <Group icon={<StatusIcon place="t3" />} title="In progress" count={t3.length}>{t3.map(row)}</Group>}
            <Group icon={<StatusIcon place="next" />} title="Next" count={next.length} aside={sortMenu}>
              {readOnly ? next.map(row) : <TaskList tasks={next} fixed={fixed} />}
              {addLine}
            </Group>
            <TasksThatAreOver status="done" tasks={done} readOnly={readOnly} />
            <TasksThatAreOver status="canceled" tasks={canceled} readOnly={readOnly} />
          </div>
        );
      }}
    </ProjectFrame>
  );
};

/** The project's own page: free text about it. */
const Home = ({ project, readOnly }: { readonly project: ProjectRec; readonly readOnly: boolean }) => {
  const noteId = homeId(project.id);
  const toChanges = useCallback(
    (parents: ReadonlyArray<string>, body: string) => Rules.saveHome(hub.store.state, project.id, parents, body, authorName(), Date.now()),
    [project.id],
  );
  const { text, edit } = useDocumentText(noteId, toChanges);
  if (readOnly && text === "") return null;
  return <DocumentBody noteId={noteId} projectId={project.id} text={text} onEdit={edit} label="About this project" placeholder="Write about this project, or type / for more" readOnly={readOnly} />;
};

/** The same column as a document, so that everything on the page has one left edge. */
const column = "mx-auto max-w-190 px-8 pb-[20vh] max-md:px-4";

/** What to do next, in one line. The rest is on the Tasks tab. */
const NextTask = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const open = useOpenTask();
  const count = openCount(state, projectId);
  const mine = (task: TaskRec) => task.projectId === projectId;
  const task = Rules.todayTasks(state).find(mine) ?? Rules.nextUp(state, projectId)[0] ?? Rules.liveTasks(state).find((item) => mine(item) && item.place === "t3");
  if (task === undefined) return <Link to="/projects/$projectId/tasks" params={{ projectId }} className={`${inline} w-fit text-fg-4`}>Add a task</Link>;
  const big = bigOf(state, task);
  return (
    <div className="flex items-center gap-4">
      <button type="button" onClick={() => open(task.id)} className={inline}>
        <TaskIcon task={task} /> <span className="truncate">{task.title}</span> {big !== undefined && <span className="truncate text-fg-3">{big.title}</span>}
      </button>
      {count > 1 && <Link to="/projects/$projectId/tasks" params={{ projectId }} className="shrink-0 text-fg-3 hover:text-foreground">{count - 1} more</Link>}
    </div>
  );
};

/** Where a project opens. It reads like a document: a few facts, what you wrote, and the documents that go with it. */
export const ProjectOverview = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const navigate = useNavigate();
  const openDocument = useOpenDocument();
  const documents = documentsOf(state).byProject.get(projectId) ?? [];
  const backlinks = useMemo(() => backlinksTo(state, { kind: "project", id: projectId }), [state, projectId]);
  const elsewhere = backlinks.documents.filter((note) => note.projectId !== projectId);
  useKeys([
    ["newTask", () => {
      startAdding();
      void navigate({ to: "/projects/$projectId/tasks", params: { projectId } });
    }, noTaskOpen],
  ]);

  return (
    <ProjectFrame projectId={projectId} on="/projects/$projectId">
      {(project, readOnly) => {
        const save = (fields: Parameters<typeof Rules.editProject>[1]) => hub.act(Rules.editProject(projectId, fields), `Changed ${project.name}`);
        return (
          <div className={`${column} pt-10 max-md:pt-6`}>
            {readOnly ? (
              <p className="text-title font-semibold tracking-[-0.018em]">{project.name}</p>
            ) : (
              <QuietField label="Project name" value={project.name} required onSave={(name) => save({ name })} className="text-title font-semibold tracking-[-0.018em]" />
            )}
            <dl className="mt-4">
              <Fact label="Where I stopped" value={project.stoppedAt} placeholder="What were you in the middle of?" onSave={(stoppedAt) => save({ stoppedAt })} readOnly={readOnly} />
              <Property label="Next"><NextTask projectId={projectId} /></Property>
              <Fact label="Goal" value={project.goal} placeholder="What is it for?" onSave={(goal) => save({ goal })} readOnly={readOnly} />
              <Fact label="Finished when" value={project.finishedWhen} placeholder="How will you know it’s done?" onSave={(finishedWhen) => save({ finishedWhen })} readOnly={readOnly} />
              <Property label="Links"><ProjectLinks project={project} readOnly={readOnly} /></Property>
            </dl>
            <div className="mt-8"><Home project={project} readOnly={readOnly} /></div>
            <section aria-label="Documents" className="mt-10">
              <div className="flex h-7 items-center gap-1">
                <h2 className="text-xs font-medium text-fg-3">Documents</h2>
                {!readOnly && <IconButton label="New document" shortcut="newDocument" size="icon-sm" className="text-fg-3" onClick={() => openDocument(newDocument(projectId))}><Plus /></IconButton>}
              </div>
              {documents.length + elsewhere.length === 0 && <p className="py-1 text-fg-4">No documents yet</p>}
              <div role="list" className="-mx-5">
                <DocumentTree nodes={documents} readOnly={readOnly} />
                {elsewhere.map((note) => (
                  <DocumentRow key={note.id} id={note.id} title={titleOf(note)} icon={<Link2 size={14} strokeWidth={1.75} className="shrink-0 text-fg-3" />}>
                    <span className="text-xs text-fg-3">Mentions this project</span>
                  </DocumentRow>
                ))}
              </div>
            </section>
          </div>
        );
      }}
    </ProjectFrame>
  );
};

/** What was done: finished tasks, commits and pull requests. */
export const ProjectHistory = ({ projectId }: { readonly projectId: string }) => {
  const state = useHubState();
  const today = useToday();
  const [shown, setShown] = useState(HISTORY_PAGE);
  const history = activityOf(state).get(projectId)?.history ?? [];
  return (
    <ProjectFrame projectId={projectId} on="/projects/$projectId/history">
      {() => (
        <div className={`${column} pt-6 max-md:pt-4`}>
          {history.length === 0 && <Empty title="Nothing yet">Finished tasks and commits show here.</Empty>}
          <ul>{history.slice(0, shown).map((item) => <HistoryRow key={item.id} item={item} today={today} />)}</ul>
          {history.length > shown && <Button size="sm" variant="ghost" className="mt-1 -ml-2 text-fg-3" onClick={() => setShown(shown + 50)}>Show older</Button>}
        </div>
      )}
    </ProjectFrame>
  );
};
