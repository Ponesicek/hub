/** What an agent can do with the hub: the tools' names, what goes in and what comes out. */
import { Day, Note, NoteFormat, Period, Priority, Project, ProjectStatus, PullRequest, Task } from "@hub/contracts/model";
import { ServerProblem } from "@hub/contracts/rpc";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

/** The agent asked for something that can't be done. It reads the message, so that says what to do instead. */
export class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}

const failure = Schema.Union([Refused, ServerProblem]);
const maybe = Schema.optionalKey;
const about = <S extends Schema.Top>(schema: S, description: string): S["Rebuild"] => schema.annotate({ description });

/** The model calls it `t3`, from when only T3 Code could be working on something. */
export const places = ["inbox", "next", "today", "in_progress", "done", "canceled"] as const;
const Place = Schema.Literals(places);

// ---- What comes out -----------------------------------------------------------------------------

const Named = Schema.Struct({ id: Schema.String, title: Schema.String });

const taskFields = {
  id: Schema.String,
  /** What the user calls it, such as HUB-12. Not there in the Inbox, and until the task has been at the home hub. */
  shortId: maybe(Schema.String),
  title: Schema.String,
  place: Place,
  project: maybe(Schema.String),
  partOf: maybe(Named),
  labels: maybe(Schema.Array(Schema.String)),
  priority: maybe(Priority),
  date: maybe(Schema.String),
  planned: maybe(Period),
  subTasks: maybe(Schema.Struct({ done: Schema.Int, all: Schema.Int })),
  /** How far its hand-over to T3 Code is. */
  t3Code: maybe(Schema.String),
  pullRequest: maybe(Schema.Struct({ url: PullRequest.fields.url, state: PullRequest.fields.state })),
};
export const TaskLine = Schema.Struct(taskFields);
export type TaskLine = typeof TaskLine.Type;

const TaskInFull = Schema.Struct({
  ...taskFields,
  details: Schema.String,
  links: Schema.Array(Schema.String),
  parts: Schema.Array(TaskLine),
  documents: Schema.Array(Named),
  pictures: Schema.Int,
  thread: maybe(Schema.String),
  addedOn: Schema.String,
  doneOn: maybe(Schema.String),
  canceledOn: maybe(Schema.String),
});

const projectFields = {
  id: Schema.String,
  name: Schema.String,
  /** What the short ids of its tasks start with. */
  key: maybe(Schema.String),
  status: ProjectStatus,
  goal: Schema.String,
  stoppedAt: Schema.String,
  openTasks: Schema.Int,
  lastWorkedOn: Schema.String,
};

const ProjectInFull = Schema.Struct({
  ...projectFields,
  finishedWhen: Schema.String,
  repoUrl: Schema.String,
  siteUrl: Schema.String,
  links: Schema.Array(Schema.Struct({ title: Schema.String, url: Schema.String })),
  labels: Schema.Array(Schema.Struct({ name: Schema.String, date: maybe(Schema.String), done: Schema.Int, all: Schema.Int })),
  /** The document that is the project's own page. */
  page: Schema.Struct({ id: Schema.String, text: Schema.String }),
  documents: Schema.Array(Schema.Struct({ ...Named.fields, format: NoteFormat, inside: maybe(Schema.String) })),
  recent: Schema.Array(Schema.Struct({ on: Schema.String, what: Schema.String })),
});

const DocumentLine = Schema.Struct({ ...Named.fields, format: NoteFormat, project: maybe(Schema.String), version: Schema.NullOr(Schema.String) });

// ---- What goes in -------------------------------------------------------------------------------

const filled = Schema.isPattern(/\S/);
const ProjectRef = about(Schema.String, "The project's id or its exact name.");
const TaskRef = about(Schema.String, "The task's id, or its short one such as HUB-12.");
const Title = about(Task.fields.title.check(filled), "Short, on one line.");
const Details = about(Task.fields.details, "Markdown. Replaces all of it, so start from what get_task returned.");
const Links = about(Task.fields.links, "Web addresses.");
const Labels = about(Schema.Array(Schema.String), "Names of labels that the project already has.");
const PriorityNote = "How much it matters. Set it only when the user says so.";
const Documents = about(Schema.Array(Schema.String), "Ids of documents that belong to the task.");
const DateNote = "YYYY-MM-DD. Hides a task in the Inbox until then; anywhere else it's a reminder.";
const PlannedNote = "The first and last day to work on it, YYYY-MM-DD. The project's Gantt chart shows them. A big task goes by its sub-tasks once one of them is planned.";

const projectInput = {
  goal: maybe(Project.fields.goal),
  finishedWhen: maybe(about(Project.fields.finishedWhen, "How you can tell that the project is finished.")),
  stoppedAt: maybe(about(Project.fields.stoppedAt, "Where work stopped, for whoever goes on with it. Keep it to a sentence or two.")),
  repoUrl: maybe(Project.fields.repoUrl),
  siteUrl: maybe(Project.fields.siteUrl),
};

// ---- Tools --------------------------------------------------------------------------------------

const reads = <T extends Tool.Any>(tool: T): T => tool.annotate(Tool.Readonly, true).annotate(Tool.Destructive, false).annotate(Tool.OpenWorld, false) as unknown as T;
const adds = <T extends Tool.Any>(tool: T): T => tool.annotate(Tool.Destructive, false).annotate(Tool.OpenWorld, false) as unknown as T;
/** What it replaces is gone, or only in the bin. */
const replaces = <T extends Tool.Any>(tool: T): T => tool.annotate(Tool.Destructive, true).annotate(Tool.OpenWorld, false) as unknown as T;

export const tools = Toolkit.make(
  reads(
    Tool.make("list_projects", {
      description: "All projects: what each is for, where work stopped, and how many tasks are open.",
      success: Schema.Struct({ projects: Schema.Array(Schema.Struct(projectFields)) }),
      failure,
    }),
  ),
  reads(
    Tool.make("get_project", {
      description: "One project: its goal, links, labels, own page, documents, and what was done last. Its tasks are in list_tasks.",
      parameters: Schema.Struct({ project: ProjectRef }),
      success: ProjectInFull,
      failure,
    }),
  ),
  reads(
    Tool.make("list_tasks", {
      description: "Tasks in the user's order, or in a project the order its Next list is sorted by. Without a place, every task that's still open. Finished and canceled ones come with the latest first.",
      parameters: Schema.Struct({
        project: maybe(ProjectRef),
        place: maybe(Place),
        label: maybe(about(Schema.String, "The name of a label.")),
        limit: maybe(about(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })), "50 if you leave it out.")),
      }),
      success: Schema.Struct({ tasks: Schema.Array(TaskLine), more: about(Schema.Int, "How many were left out by the limit.") }),
      failure,
    }),
  ),
  reads(
    Tool.make("get_task", {
      description: "Everything about one task: its details or plan, sub-tasks, links and documents.",
      parameters: Schema.Struct({ id: TaskRef }),
      success: TaskInFull,
      failure,
    }),
  ),
  reads(
    Tool.make("search", {
      description: "Finds projects, tasks and documents that have all the words, in their title or text.",
      parameters: Schema.Struct({ query: Schema.String.check(filled) }),
      success: Schema.Struct({
        results: Schema.Array(Schema.Struct({ kind: Schema.Literals(["project", "task", "document"]), ...Named.fields, project: maybe(Schema.String), place: maybe(Place), shortId: maybe(Schema.String) })),
      }),
      failure,
    }),
  ),
  adds(
    Tool.make("create_task", {
      description: "Adds a task: to a project's Next list, or to the Inbox if you name no project. With partOf it becomes a sub-task.",
      parameters: Schema.Struct({
        title: Title,
        project: maybe(ProjectRef),
        partOf: maybe(about(Schema.String, "The id of the bigger task it's a part of. It then goes in that one's project.")),
        details: maybe(about(Task.fields.details, "Markdown.")),
        links: maybe(Links),
        labels: maybe(Labels),
        documents: maybe(Documents),
        priority: maybe(about(Priority, PriorityNote)),
        date: maybe(about(Day, DateNote)),
        planned: maybe(about(Period, PlannedNote)),
      }),
      success: TaskLine,
      failure,
    }),
  ),
  replaces(
    Tool.make("update_task", {
      description: "Changes what you name and leaves the rest. Lists such as links and labels are replaced as a whole. To start, finish or cancel a task, use move_task.",
      parameters: Schema.Struct({
        id: TaskRef,
        title: maybe(Title),
        details: maybe(Details),
        links: maybe(Links),
        labels: maybe(Labels),
        documents: maybe(Documents),
        priority: maybe(about(Schema.NullOr(Priority), `${PriorityNote} Null removes it.`)),
        date: maybe(about(Schema.NullOr(Day), `${DateNote} Null removes it.`)),
        planned: maybe(about(Schema.NullOr(Period), `${PlannedNote} Null removes it.`)),
        project: maybe(ProjectRef),
        partOf: maybe(about(Schema.NullOr(Schema.String), "The id of the bigger task it becomes a part of. Null makes it stand on its own.")),
        pullRequest: maybe(
          about(
            Schema.NullOr(Schema.String),
            "The address of the pull request on GitHub with the work for this task. If the task is in progress, merging finishes it, and closing without merging puts it back in Next. Null removes it.",
          ),
        ),
      }),
      success: TaskLine,
      failure,
    }),
  ),
  adds(
    Tool.make("move_task", {
      description:
        "Moves a task: next (waiting), today (the few the user chose for today), in_progress (someone works on it now), done or canceled (nobody will do it). Finishing or canceling a big task does the same to its open sub-tasks. Moving a finished or canceled task reopens it.",
      parameters: Schema.Struct({
        id: TaskRef,
        place: Schema.Literals(["next", "today", "in_progress", "done", "canceled"]),
        swapWith: maybe(about(Schema.String, "When Today is full: the id of the task there that goes back to Next. Ask the user which.")),
      }),
      success: TaskLine,
      failure,
    }),
  ),
  replaces(
    Tool.make("delete_task", {
      description: "Puts a task and its sub-tasks in the bin. The user can bring them back from there for 30 days. For work that's finished or that nobody will do, use move_task.",
      parameters: Schema.Struct({ id: TaskRef }),
      success: Schema.Struct({ deleted: Schema.Array(Schema.String) }),
      failure,
    }),
  ),
  adds(
    Tool.make("create_project", {
      description: "Adds a project. Look in list_projects first.",
      parameters: Schema.Struct({ name: Project.fields.name.check(filled), ...projectInput }),
      success: Named,
      failure,
    }),
  ),
  replaces(
    Tool.make("update_project", {
      description: "Changes what you name and leaves the rest. When you stop working on a project, say where in stoppedAt.",
      parameters: Schema.Struct({ project: ProjectRef, name: maybe(Project.fields.name.check(filled)), ...projectInput }),
      success: Named,
      failure,
    }),
  ),
  reads(
    Tool.make("get_document", {
      description: "A document's text, as Markdown or HTML, and its version, which update_document asks for.",
      parameters: Schema.Struct({ id: about(Schema.String, "Its id. A project's own page is home:<project id>, a task's plan plan:<task id>.") }),
      success: Schema.Struct({
        ...DocumentLine.fields,
        text: Schema.String,
        pages: Schema.Array(Named),
        otherVersions: maybe(about(Schema.Array(Schema.Struct({ version: Schema.String, text: Schema.String })), "Edited on two devices at once. The user chooses between them in the hub.")),
      }),
      failure,
    }),
  ),
  adds(
    Tool.make("create_document", {
      description: "Adds a document: in a project, inside another document, or outside every project. Write Markdown for anything the user will read or edit as text. Write HTML for what needs a layout, a drawing or something to try out, such as a mockup, a diagram, a chart or a report.",
      parameters: Schema.Struct({
        title: Note.fields.title.check(filled),
        format: maybe(about(NoteFormat, "markdown if you leave it out. It can't be changed later.")),
        text: about(
          Schema.String.check(Schema.isMaxLength(1_000_000)),
          "Markdown, without the title. Or, with format html, a whole page in one file. Its scripts run, but it can't load anything or send anything: put styles, scripts and data in it, and pictures as SVG or data: addresses. The user may have a light or a dark theme, and may open it on a phone.",
        ),
        project: maybe(ProjectRef),
        inside: maybe(about(Schema.String, "The id of the document it becomes a page of. It then goes in that one's project.")),
      }),
      success: DocumentLine,
      failure,
    }),
  ),
  adds(
    Tool.make("update_document", {
      description: "Changes a document's title, or its text: append adds to the end, which only works for Markdown, and text replaces all of it. The older text stays in the document's history.",
      parameters: Schema.Struct({
        id: about(Schema.String, "Its id. A project's own page is home:<project id>, a task's plan plan:<task id>."),
        title: maybe(Note.fields.title.check(filled)),
        append: maybe(Schema.String.check(Schema.isMaxLength(1_000_000))),
        text: maybe(
          about(
            Schema.String.check(Schema.isMaxLength(1_000_000)),
            "All of the new text, in the format the document has. In Markdown, keep the ^id at the end of a checkbox and [[links]] as they are: they connect it to tasks and documents.",
          ),
        ),
        version: maybe(about(Schema.String, "With text: the version you started from, from get_document.")),
      }),
      success: DocumentLine,
      failure,
    }),
  ),
);

export const instructions = `The Hub is where the user keeps the tasks and documents for all their projects.

A task is in one place: the Inbox (no project yet), Next (waiting, in order), Today (the few the user chose for today), in progress, done, or canceled. A task with sub-tasks is a big one, and its details are its plan. Documents are Markdown, or HTML for what has to be seen and not only read.

Most tools want an id: get it from list_tasks, search or get_project. A task in a project also has a short one, such as HUB-12, which is what the user sees and says; use it when you talk about the task. It changes when the task moves to another project, and the older one still finds it. Move a task to in_progress when you start on it and to done only when it's really finished. Cancel one only when the user decided against it. Today is the user's own choice, so put something there only when they ask.`;
