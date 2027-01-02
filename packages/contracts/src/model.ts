import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

/** Bump when a record gains or changes a field. A device won't sync to a server older than itself. */
export const SCHEMA_VERSION = 10;

/** Milliseconds since the epoch. */
export const Instant = Schema.Int;
/** A calendar day, `YYYY-MM-DD`, in the user's own time zone. */
export const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

/**
 * Hybrid logical clock: `<ms>-<counter>-<node>` in fixed-width base 36, so comparing two as plain
 * strings gives their order.
 */
export const Clock = Schema.String.check(Schema.isPattern(/^[0-9a-z]{9}-[0-9a-z]{4}-[0-9a-z]{4,32}$/));

export const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9:_-]{1,128}$/));
export const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

/** Only web links: they end up in `href`s and in the system browser. Empty means not set. */
const WebUrl = Schema.String.check(Schema.isPattern(/^(https?:\/\/\S+)?$/i), Schema.isMaxLength(4096));
const Name = Schema.String.check(Schema.isMaxLength(2000));
const Text = Schema.String.check(Schema.isMaxLength(1_000_000));

/** The ones to choose from. Each has a shade for light and one for dark. */
export const NamedColor = Schema.Literals(["coral", "gold", "mint", "sky", "pink", "violet"]);
export type NamedColor = typeof NamedColor.Type;
/** Any other one, `#rrggbb`. It ends up in a style, so nothing else may be in it. */
export const CustomColor = Schema.TemplateLiteral(["#", Schema.String]).check(Schema.isPattern(/^#[0-9a-f]{6}$/));
export type CustomColor = typeof CustomColor.Type;

/** Of a project or a label. */
export const ProjectColor = Schema.Union([NamedColor, CustomColor]);
export type ProjectColor = typeof ProjectColor.Type;

export const ProjectStatus = Schema.Literals(["active", "paused", "dropped"]);
export type ProjectStatus = typeof ProjectStatus.Type;

/** What decides the order of a project's Next list. `manual` is the order you put the tasks in. */
export const TaskSort = Schema.Literals(["manual", "priority", "date", "newest"]);
export type TaskSort = typeof TaskSort.Type;

/** What the short ids of a project's tasks start with. */
export const ProjectKey = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9]{0,6}$/));

export const Project = Schema.Struct({
  name: Name,
  /** The one it has now comes first, then those it had before. The home hub gives it one, and sees to it that no two are the same. */
  keys: Schema.Array(ProjectKey),
  color: ProjectColor,
  goal: Text,
  finishedWhen: Text,
  stoppedAt: Text,
  repoUrl: WebUrl,
  siteUrl: WebUrl,
  /** Whether the first message to T3 Code asks for a pull request. */
  asksForPullRequest: Schema.Boolean,
  status: ProjectStatus,
  pausedUntil: Schema.NullOr(Day),
  /** When the "this project went quiet" question was last answered. */
  quietAnsweredAt: Schema.NullOr(Instant),
  order: Schema.String,
  sort: TaskSort,
  /** The machine that T3 Code works on, if it's on. */
  usualDeviceId: Schema.NullOr(Id),
  /** The profiles that show it. One that isn't in the settings any more means nothing. */
  profileIds: Schema.Array(Id),
  createdAt: Instant,
  deletedAt: Schema.NullOr(Instant),
});
export type Project = typeof Project.Type;

/**
 * `t3` is "in progress", from when only T3 Code could be working on something. A canceled task is in
 * `done` too, and `canceledAt` says so: versions before 9 refuse a place that they don't know.
 */
export const Place = Schema.Literals(["inbox", "next", "today", "t3", "done"]);
export type Place = typeof Place.Type;

/** How far an agent goes by itself: until the pull request is merged, or until it's ready for you to merge. */
export const GoesUntil = Schema.Literals(["merged", "ready"]);
export type GoesUntil = typeof GoesUntil.Type;

/**
 * The hand-over to T3 Code. Whoever presses A writes `queued`; only the device named here starts the
 * thread, so two devices can never both start one.
 */
export const Handoff = Schema.Struct({
  deviceId: Id,
  /** The device whose own hub it was pressed on. That one may start it at once; any other asks the home hub first. */
  from: Schema.optionalKey(Id),
  status: Schema.Literals(["queued", "starting", "started", "failed"]),
  requestedAt: Instant,
  threadId: Schema.NullOr(Schema.String),
  threadUrl: Schema.NullOr(WebUrl),
  problem: Schema.NullOr(Schema.String),
  /** Works in a git worktree of its own, not in the project's folder. Older hand-overs don't say. */
  worktree: Schema.optionalKey(Schema.Boolean),
  /** Only there when the agent should do all of it by itself. */
  until: Schema.optionalKey(GoesUntil),
});
export type Handoff = typeof Handoff.Type;

export const PullRequest = Schema.Struct({
  url: WebUrl,
  repository: Schema.String,
  number: Schema.Int,
  state: Schema.Literals(["open", "closed", "merged"]),
});
export type PullRequest = typeof PullRequest.Type;

/** The most important one first. */
export const Priority = Schema.Literals(["urgent", "high", "medium", "low"]);
export type Priority = typeof Priority.Type;

/** The first and the last day of something, both included. */
export const Period = Schema.Struct({ from: Day, until: Day });
export type Period = typeof Period.Type;

/** A task's number in one project. */
export const TaskNumber = Schema.Struct({ projectId: Id, number: Schema.Int.check(Schema.isGreaterThan(0)) });
export type TaskNumber = typeof TaskNumber.Type;

export const Task = Schema.Struct({
  title: Name,
  /**
   * One for each project it has been in, so that an older short id still leads to it. Ask `shortIdOf`.
   * Only the home hub gives them, so the one for its project is missing until the task has been there.
   */
  numbers: Schema.Array(TaskNumber),
  details: Text,
  links: Schema.Array(WebUrl),
  place: Place,
  projectId: Schema.NullOr(Id),
  /** The bigger task this one is part of. */
  parentId: Schema.NullOr(Id),
  /** Position within its list. Fractional, so moving one task changes only that task. */
  order: Schema.String,
  /** Null is a task you gave none, which counts as less than low. */
  priority: Schema.NullOr(Priority),
  /** In the Inbox this hides the task until then. Elsewhere it is a reminder. */
  date: Schema.NullOr(Day),
  /** The date we last reminded about, so a reminder fires once across devices. */
  remindedFor: Schema.NullOr(Day),
  /**
   * When you plan to work on it. One field, so that two devices can't make one that ends before it
   * starts. Ask `plannedOf`: a big task goes by its sub-tasks.
   */
  planned: Schema.NullOr(Period),
  todaySince: Schema.NullOr(Day),
  /** Position within Today. Another one than `order`, because Today mixes lists that know nothing of each other. */
  todayOrder: Schema.NullOr(Schema.String),
  /** When "do you still want this?" was last answered with yes. */
  keptAt: Schema.NullOr(Instant),
  /** The document whose line became this task. */
  noteId: Schema.NullOr(Id),
  /** Documents that belong to the task. T3 Code gets their text along with it. */
  documentIds: Schema.Array(Id),
  /** Ask `labelsOf` which ones it has: a sub-task has those of its big task, and other projects' don't count. */
  labelIds: Schema.Array(Id),
  handoff: Schema.NullOr(Handoff),
  pullRequest: Schema.NullOr(PullRequest),
  createdAt: Instant,
  /** When it was finished or canceled. */
  doneAt: Schema.NullOr(Instant),
  /** The same moment as `doneAt` if it was canceled. Ask `isCanceled`: an older version can reopen and finish it, and leaves this as it was. */
  canceledAt: Schema.NullOr(Instant),
  deletedAt: Schema.NullOr(Instant),
});
export type Task = typeof Task.Type;

/** What a document's text is. HTML is a whole page, which is shown in a frame of its own and never as part of the hub. */
export const NoteFormat = Schema.Literals(["markdown", "html"]);
export type NoteFormat = typeof NoteFormat.Type;

/** What the interface calls a document. A project's own page is one too, with a fixed id. */
export const Note = Schema.Struct({
  /** Null for a document outside every project. The same for all pages inside one document. */
  projectId: Schema.NullOr(Id),
  /** The document this one is a page of. */
  parentId: Schema.NullOr(Id),
  /** The big task whose plan this is. Such a document is in no list. */
  taskId: Schema.NullOr(Id),
  title: Name,
  /** Not a document itself, but a text to start new ones from. */
  template: Schema.Boolean,
  format: NoteFormat,
  createdAt: Instant,
  deletedAt: Schema.NullOr(Instant),
});
export type Note = typeof Note.Type;

/**
 * One saved text of a note. `parents` are the versions it replaces. A version nobody replaced is
 * current; two current versions mean two devices edited the note apart from each other.
 */
export const NoteVersion = Schema.Struct({
  noteId: Id,
  parents: Schema.Array(Id),
  body: Text,
  createdAt: Instant,
  /** Which device wrote it, shown when two versions need comparing. */
  author: Schema.String,
  superseded: Schema.Boolean,
});
export type NoteVersion = typeof NoteVersion.Type;

/** A picture, in a task or in a document. */
export const Attachment = Schema.Struct({
  taskId: Schema.NullOr(Id),
  noteId: Schema.NullOr(Id),
  hash: Hash,
  name: Name,
  mime: Schema.String,
  size: Schema.Int,
  createdAt: Instant,
  deletedAt: Schema.NullOr(Instant),
});
export type Attachment = typeof Attachment.Type;

/** A web address kept with a project. */
export const ProjectLink = Schema.Struct({
  projectId: Id,
  url: WebUrl,
  /** Empty means that the address is the name. */
  title: Name,
  order: Schema.String,
  createdAt: Instant,
  deletedAt: Schema.NullOr(Instant),
});
export type ProjectLink = typeof ProjectLink.Type;

/** What some tasks of a project have in common. With a date, it's also what they're for: a demo, a version. */
export const Label = Schema.Struct({
  projectId: Id,
  name: Name,
  color: ProjectColor,
  date: Schema.NullOr(Day),
  createdAt: Instant,
  deletedAt: Schema.NullOr(Instant),
});
export type Label = typeof Label.Type;

export const Device = Schema.Struct({
  name: Name,
  lastSeenAt: Instant,
  /** Not in any list, and nothing is given to it. It comes back when you say so. */
  hiddenAt: Schema.NullOr(Instant),
});
export type Device = typeof Device.Type;

/** Where a project's folder is on one device. */
export const Checkout = Schema.Struct({
  projectId: Id,
  deviceId: Id,
  path: Schema.String.check(Schema.isMaxLength(4096)),
  chosenAt: Instant,
});
export type Checkout = typeof Checkout.Type;

export const Commit = Schema.Struct({
  projectId: Id,
  sha: Schema.String,
  subject: Name,
  at: Instant,
});
export type Commit = typeof Commit.Type;

/** A choice of projects to look at together. The projects say which ones they're in. */
export const Profile = Schema.Struct({ id: Id, name: Name });
export type Profile = typeof Profile.Type;

export const Settings = Schema.Struct({
  /** How many tasks fit in Today. Null removes the limit. */
  todayLimit: Schema.NullOr(Schema.Int),
  asksAboutQuietProjects: Schema.Boolean,
  /** What Ctrl A asks an agent for. */
  goesUntil: GoesUntil,
  /** In here and not records of their own, because versions before 9 refuse a kind they don't know. */
  profiles: Schema.Array(Profile),
});
export type Settings = typeof Settings.Type;
export const SETTINGS_ID = "settings";

const structs = {
  project: Project,
  task: Task,
  note: Note,
  noteVersion: NoteVersion,
  attachment: Attachment,
  link: ProjectLink,
  label: Label,
  device: Device,
  checkout: Checkout,
  commit: Commit,
  settings: Settings,
};
export const recordSchemas = structs;

export interface Models {
  project: Project;
  task: Task;
  note: Note;
  noteVersion: NoteVersion;
  attachment: Attachment;
  link: ProjectLink;
  label: Label;
  device: Device;
  checkout: Checkout;
  commit: Commit;
  settings: Settings;
}
export type Kind = keyof Models;
export const kinds = Object.keys(structs) as ReadonlyArray<Kind>;

/**
 * Fields added after version 1, and what they are in records written before that. Such a record is
 * complete without them; every other field has to be there.
 */
export const laterFields: { readonly [K in Kind]?: Partial<Models[K]> } = {
  project: { keys: [], sort: "manual", usualDeviceId: null, profileIds: [] },
  task: { canceledAt: null, documentIds: [], labelIds: [], numbers: [], parentId: null, planned: null, priority: null, todayOrder: null },
  note: { parentId: null, taskId: null, template: false, format: "markdown" },
  attachment: { noteId: null },
  device: { hiddenAt: null },
  settings: { goesUntil: "merged", profiles: [] },
};

const delta = <const K extends Kind, F extends Schema.Struct.Fields>(kind: K, struct: Schema.Struct<F>) =>
  Schema.Struct({
    kind: Schema.Literal(kind),
    id: Id,
    fields: struct.mapFields(Struct.map(Schema.optionalKey)),
    clocks: Schema.Record(Schema.String, Clock),
  });

/**
 * Some fields of one record, each with the clock of its last change. This is the only thing that
 * travels between browser, device and cloud: a full record is just a delta with every field.
 */
export const Delta = Schema.Union([
  delta("project", Project),
  delta("task", Task),
  delta("note", Note),
  delta("noteVersion", NoteVersion),
  delta("attachment", Attachment),
  delta("link", ProjectLink),
  delta("label", Label),
  delta("device", Device),
  delta("checkout", Checkout),
  delta("commit", Commit),
  delta("settings", Settings),
]);

export type DeltaOf<K extends Kind> = K extends Kind
  ? {
      readonly kind: K;
      readonly id: string;
      readonly fields: Partial<Models[K]>;
      readonly clocks: Readonly<Record<string, string>>;
    }
  : never;
export type Delta = DeltaOf<Kind>;

/** A change before it has a clock: what the domain rules produce. */
export type Change = {
  [K in Kind]: { readonly kind: K; readonly id: string; readonly fields: Partial<Models[K]> };
}[Kind];
