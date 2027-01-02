import { kinds, type Kind, type NoteFormat, type Period } from "@hub/contracts/model";
import { openProjects } from "@hub/domain/capture";
import { dayOf } from "@hub/domain/days";
import { newId } from "@hub/domain/ids";
import { labelProgress, labelsIn, labelsOf } from "@hub/domain/labels";
import { documentsOf, homeId, isHome, isOwned, isPlan, nameOf, noteBody, noteVersions, planId, titleOf, type DocumentNode } from "@hub/domain/notes";
import { shortIdOf, taskByShortId } from "@hub/domain/numbers";
import { isFromThread, readPullRequest } from "@hub/domain/pull-requests";
import * as Rules from "@hub/domain/rules";
import { sortOf, sortTasks } from "@hub/domain/sorts";
import { isCanceled, type HubState, type Rec } from "@hub/domain/state";
import { bigOf, isBig, isPeriod, openSubTasks, placeOf, plannedOf, plannedParts, planOf, progressOf, statusOf, subTasks, type Status } from "@hub/domain/tasks";
import { activityOf, freeColor, inboxView, search, taskAttachments, visibleProjects } from "@hub/domain/views";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";

import { serverProblem } from "./Handlers.ts";
import { instructions, Refused, tools, type places, type TaskLine } from "./McpTools.ts";
import { Records } from "./Records.ts";
import { VERSION } from "./Version.ts";

type Task = Rec<"task">;
type Project = Rec<"project">;

/** Who wrote a version of a document, next to the names of the user's devices. */
const AUTHOR = "Agent";
const RECENT = 10;
/** There can be thousands of commits, and only what happened in a project needs them. */
const withoutCommits: ReadonlyArray<Kind> = kinds.filter((kind) => kind !== "commit");

// ---- Finding what the agent means ---------------------------------------------------------------

const refuse = (message: string): never => {
  throw new Refused({ message });
};
const quoted = (names: ReadonlyArray<string>): string => names.map((name) => `"${name}"`).join(", ");

/** By its id, or the short one that the user says. */
const taskIn = (state: HubState, id: string): Task => {
  const task = state.task.get(id) ?? taskByShortId(state, id);
  if (task === undefined) return refuse(`There's no task with the id "${id}". Find it with search or list_tasks.`);
  return task.deletedAt === null ? task : refuse(`"${task.title}" is in the bin. The user can bring it back in the hub.`);
};

/** Only an exact name: a guess would put things in the wrong project. */
const projectIn = (state: HubState, ref: string): Project => {
  const wanted = ref.trim().toLowerCase();
  const all = visibleProjects(state);
  const byId = all.find((project) => project.id === ref);
  if (byId !== undefined) return byId;
  const named = all.filter((project) => project.name.trim().toLowerCase() === wanted);
  if (named.length > 1) return refuse(`Several projects are called "${ref}". Use the id: ${named.map((project) => project.id).join(", ")}.`);
  return named[0] ?? refuse(`There's no project "${ref}". There are: ${quoted(openProjects(state).map((project) => project.name))}.`);
};

const labelIdsIn = (state: HubState, projectId: string | null, names: ReadonlyArray<string>): ReadonlyArray<string> => {
  const known = projectId === null ? [] : labelsIn(state, projectId);
  return names.map((name) => {
    const label = known.find((item) => item.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (label !== undefined) return label.id;
    return refuse(
      known.length === 0
        ? `There's no label "${name}": ${projectId === null ? "only tasks in a project have labels" : "this project has none"}.`
        : `This project has no label "${name}". It has: ${quoted(known.map((item) => item.name))}.`,
    );
  });
};

const documentIdsIn = (state: HubState, ids: ReadonlyArray<string>): ReadonlyArray<string> =>
  ids.map((id) => (documentsOf(state).byId.has(id) ? id : refuse(`There's no document with the id "${id}".`)));

interface Document {
  readonly id: string;
  readonly title: string;
  readonly projectId: string | null;
  readonly format: NoteFormat;
  /** What's there now. A plan that nobody wrote yet is what the task's details say. */
  readonly text: string;
}

/** When the agent plans a task for, which the chart has to be able to show. */
const planFor = (state: HubState, id: string, planned: Period | null): Rules.Changes => {
  if (planned !== null && !isPeriod(planned)) return refuse("planned needs two days that exist, and until can't be before from.");
  if (plannedParts(state, id).length > 0) return refuse("This task goes by its sub-tasks, which are planned themselves. Plan those instead.");
  return Rules.editTask(id, { planned });
};

/** A document, or the page of a project or a task, which may not exist yet but can be written. */
const documentIn = (state: HubState, id: string): Document => {
  const note = state.note.get(id);
  if (isPlan(id)) {
    const task = taskIn(state, id.slice(planId("").length));
    return { id: planId(task.id), title: task.title, projectId: task.projectId, format: "markdown", text: planOf(state, task) };
  }
  if (isHome(id)) {
    const project = projectIn(state, id.slice(homeId("").length));
    return { id: homeId(project.id), title: project.name, projectId: project.id, format: "markdown", text: noteBody(state, homeId(project.id)) };
  }
  if (note === undefined) return refuse(`There's no document with the id "${id}". Find it with search or get_project.`);
  if (note.deletedAt !== null) return refuse(`"${titleOf(note)}" is in the bin. The user can bring it back in the hub.`);
  return { id, title: titleOf(note), projectId: note.projectId, format: note.format, text: noteBody(state, id) };
};

// ---- What the agent sees ------------------------------------------------------------------------

const placeName = (place: Status): (typeof places)[number] => (place === "t3" ? "in_progress" : place);

const projectName = (state: HubState, projectId: string | null): { readonly project?: string } => {
  const name = projectId === null ? undefined : state.project.get(projectId)?.name;
  return name === undefined ? {} : { project: name };
};

/** Leaves out what a task doesn't have, so that a long list stays short. */
const taskLine = (state: HubState, task: Task): TaskLine => {
  const big = bigOf(state, task);
  const labels = labelsOf(state, task).map((label) => label.name);
  const progress = progressOf(state, task.id);
  const planned = plannedOf(state, task);
  const shortId = shortIdOf(state, task);
  return {
    id: task.id,
    ...(shortId === undefined ? {} : { shortId }),
    title: task.title,
    place: placeName(statusOf(state, task)),
    ...projectName(state, task.projectId),
    ...(big === undefined ? {} : { partOf: { id: big.id, title: big.title } }),
    ...(labels.length === 0 ? {} : { labels }),
    ...(task.priority === null ? {} : { priority: task.priority }),
    ...(task.date === null ? {} : { date: task.date }),
    ...(planned === undefined ? {} : { planned }),
    ...(progress === undefined ? {} : { subTasks: progress }),
    ...(task.place === "t3" && task.handoff !== null ? { t3Code: task.handoff.problem ?? task.handoff.status } : {}),
    ...(task.pullRequest === null ? {} : { pullRequest: { url: task.pullRequest.url, state: task.pullRequest.state } }),
  };
};

const taskInFull = (state: HubState, task: Task) => ({
  ...taskLine(state, task),
  details: planOf(state, task),
  links: task.links,
  parts: subTasks(state, task.id).map((sub) => taskLine(state, sub)),
  documents: [...new Set([...(task.noteId === null ? [] : [task.noteId]), ...task.documentIds])].flatMap((id) => {
    const note = state.note.get(id);
    return note === undefined || note.deletedAt !== null ? [] : [{ id, title: nameOf(state, note) }];
  }),
  pictures: taskAttachments(state, task.id).length,
  ...(task.handoff?.threadUrl == null ? {} : { thread: task.handoff.threadUrl }),
  addedOn: dayOf(task.createdAt),
  ...(task.doneAt === null ? {} : { [isCanceled(task) ? "canceledOn" : "doneOn"]: dayOf(task.doneAt) }),
});

const projectLine = (state: HubState, project: Project) => {
  const activity = activityOf(state).get(project.id);
  return {
    id: project.id,
    name: project.name,
    ...(project.keys[0] === undefined ? {} : { key: project.keys[0] }),
    status: project.status,
    goal: project.goal,
    stoppedAt: project.stoppedAt,
    openTasks: activity?.open ?? 0,
    lastWorkedOn: dayOf(activity?.lastWorkedAt ?? project.createdAt),
  };
};

const projectInFull = (state: HubState, project: Project) => {
  const flat = (nodes: ReadonlyArray<DocumentNode>, inside?: string): ReadonlyArray<{ readonly id: string; readonly title: string; readonly format: NoteFormat; readonly inside?: string }> =>
    nodes.flatMap(({ note, pages }) => [{ id: note.id, title: titleOf(note), format: note.format, ...(inside === undefined ? {} : { inside }) }, ...flat(pages, note.id)]);
  return {
    ...projectLine(state, project),
    finishedWhen: project.finishedWhen,
    repoUrl: project.repoUrl,
    siteUrl: project.siteUrl,
    links: Rules.projectLinks(state, project.id).map(({ title, url }) => ({ title: title || url, url })),
    labels: labelsIn(state, project.id).map((label) => {
      const { done, all } = labelProgress(state, label.id);
      return { name: label.name, ...(label.date === null ? {} : { date: label.date }), done, all };
    }),
    page: { id: homeId(project.id), text: noteBody(state, homeId(project.id)) },
    documents: flat(documentsOf(state).byProject.get(project.id) ?? []),
    recent: (activityOf(state).get(project.id)?.history ?? []).slice(0, RECENT).map(({ at, title }) => ({ on: dayOf(at), what: title })),
  };
};

const documentLine = (state: HubState, { id, title, projectId, format }: Document) => ({
  id,
  title,
  format,
  ...projectName(state, projectId),
  version: noteVersions(state, id)[0]?.id ?? null,
});

const listTasks = (
  state: HubState,
  today: string,
  { project, place, label }: { readonly project?: string; readonly place?: (typeof places)[number]; readonly label?: string },
): ReadonlyArray<Task> => {
  const projectId = project === undefined ? undefined : projectIn(state, project).id;
  if (label !== undefined && projectId !== undefined) labelIdsIn(state, projectId, [label]);
  const fits = (task: Task) =>
    (projectId === undefined ? !Rules.isDropped(state, task.projectId) : task.projectId === projectId) &&
    (label === undefined || labelsOf(state, task).some((item) => item.name.toLowerCase() === label.trim().toLowerCase()));
  if (place === "today") return Rules.todayTasks(state).filter(fits);
  if (place === "inbox") return inboxView(state, today).tasks.filter(fits);
  const found = Rules.liveTasks(state).filter((task) => fits(task) && (place === undefined ? placeOf(state, task) !== "done" : placeName(statusOf(state, task)) === place));
  return place === "done" || place === "canceled" ? [...found].sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)) : projectId === undefined ? found : sortTasks(state, found, sortOf(state, projectId));
};

// ---- What the agent changes ---------------------------------------------------------------------

/** The same rules as in the interface. Where that would ask something, this says what to decide. */
const moveTask = (state: HubState, now: number, ref: string, place: "next" | "today" | "in_progress" | "done" | "canceled", swapWith: string | undefined): Rules.Changes => {
  const task = taskIn(state, ref);
  const { id } = task;
  if (place === "done") return task.place === "done" && !isCanceled(task) ? [] : Rules.complete(state, id, now);
  if (place === "canceled") return isCanceled(task) ? [] : Rules.cancel(state, id, now);
  if (task.projectId === null) return refuse("This task is in the Inbox. Give it a project with update_task first; it then goes to Next.");
  if (place === "next") return task.place === "next" ? [] : Rules.putBack(state, id);
  if (place === "in_progress") return task.place === "t3" ? [] : Rules.start(state, id);
  if (isBig(state, id)) {
    const steps = openSubTasks(state, id).map((sub) => `${sub.id} (${sub.title})`);
    return refuse(`Today holds sub-tasks and not the big task itself. Choose one: ${steps.join(", ") || "it has none open"}.`);
  }
  if (task.place === "today") return [];
  if (!Rules.todayIsFull(state)) return Rules.putInToday(state, id, now);
  const there = Rules.todayTasks(state);
  const leaves = swapWith === undefined ? undefined : there.find((item) => item.id === swapWith || item.id === taskByShortId(state, swapWith)?.id);
  if (leaves !== undefined) return Rules.putInToday(state, id, now, { replacing: leaves.id });
  return refuse(`Today is full. Name the one that goes back to Next in swapWith: ${there.map((item) => `${item.id} (${item.title})`).join(", ")}.`);
};

/** Puts a task in another project or in a bigger task. */
const relocate = (state: HubState, task: Task, project: Project | undefined, partOf: string | null | undefined): Rules.Changes => {
  if (project !== undefined && typeof partOf === "string") return refuse("Give either project or partOf: a sub-task is in the project of its big task.");
  if (project !== undefined) return Rules.changeProject(state, task.id, project.id);
  if (partOf === undefined) return [];
  if (partOf === null) return Rules.takeOut(state, task.id);
  const big = taskIn(state, partOf);
  if (!Rules.fitsInto(state, task, big)) return refuse(`"${task.title}" can't be part of "${big.title}". There is one level of sub-tasks, and the big task has to be in a project.`);
  return Rules.putInto(state, task.id, big.id);
};

const linkPullRequest = (state: HubState, task: Task, address: string | null): Rules.Changes => {
  const found = address === null ? null : readPullRequest(address);
  if (found === undefined) return refuse(`"${address}" isn't a pull request on GitHub. It looks like https://github.com/owner/repository/pull/1.`);
  if (isFromThread(task) && found?.url !== task.pullRequest?.url) return refuse(`T3 Code works on this task, and its pull request is ${task.pullRequest?.url}.`);
  return Rules.linkPullRequest(state, task.id, found);
};

const writeDocument = (state: HubState, now: number, document: Document, text: string): Rules.Changes => {
  // Only the text it replaces. If there's a second one, it stays for the user to look at.
  const parents = noteVersions(state, document.id).slice(0, 1).map((version) => version.id);
  if (isHome(document.id)) return Rules.saveHome(state, document.id.slice(homeId("").length), parents, text, AUTHOR, now);
  if (isPlan(document.id)) return Rules.savePlan(state, document.id.slice(planId("").length), parents, text, AUTHOR, now);
  return Rules.saveNote(document.id, parents, text, AUTHOR, now);
};

const handlers = tools.toLayer(
  Effect.gen(function* () {
    const records = yield* Records;

    /** Turns a refusal that was thrown while looking something up into the tool's answer. */
    const orRefuse = <A>(run: () => A): Effect.Effect<A, Refused> =>
      Effect.suspend(() => {
        try {
          return Effect.succeed(run());
        } catch (error) {
          if (error instanceof Refused) return Effect.fail(error);
          throw error;
        }
      });

    const read = <A>(wanted: ReadonlyArray<Kind>, view: (state: HubState, now: number) => A) =>
      Effect.gen(function* () {
        const state = yield* serverProblem("loading")(records.load(wanted));
        const now = yield* Clock.currentTimeMillis;
        return yield* orRefuse(() => view(state, now));
      });

    /** Saves what a rule changes, and then shows the result. A refusal changes nothing. */
    const change = <A>(rule: (state: HubState, now: number) => Rules.Changes, view: (state: HubState) => A) =>
      Effect.gen(function* () {
        const refusals: Array<Refused> = [];
        yield* serverProblem("saving")(
          records.act(withoutCommits, (state, now) => {
            try {
              return rule(state, now);
            } catch (error) {
              if (!(error instanceof Refused)) throw error;
              refusals.push(error);
              return [];
            }
          }),
        );
        if (refusals[0] !== undefined) return yield* refusals[0];
        return yield* read(withoutCommits, view);
      });

    const changeTask = (id: string, rule: (state: HubState, now: number) => Rules.Changes) => change(rule, (state) => taskLine(state, taskIn(state, id)));
    const changeDocument = (id: string, rule: (state: HubState, now: number) => Rules.Changes) =>
      change(rule, (state) => documentLine(state, documentIn(state, id)));

    return tools.of({
      list_projects: () => read(kinds, (state) => ({ projects: visibleProjects(state).map((project) => projectLine(state, project)) })),
      get_project: ({ project }) => read(kinds, (state) => projectInFull(state, projectIn(state, project))),
      list_tasks: ({ limit = 50, ...filter }) =>
        read(withoutCommits, (state, now) => {
          const found = listTasks(state, dayOf(now), filter);
          return { tasks: found.slice(0, limit).map((task) => taskLine(state, task)), more: Math.max(0, found.length - limit) };
        }),
      get_task: ({ id }) => read(withoutCommits, (state) => taskInFull(state, taskIn(state, id))),
      search: ({ query }) =>
        read(withoutCommits, (state) => ({
          results: search(state, query).map(({ kind, id, title, projectId }) => {
            const task = kind === "task" ? state.task.get(id) : undefined;
            const shortId = task === undefined ? undefined : shortIdOf(state, task);
            return {
              kind: kind === "note" ? ("document" as const) : kind,
              id,
              ...(shortId === undefined ? {} : { shortId }),
              title,
              ...(kind === "project" ? {} : projectName(state, projectId)),
              ...(task === undefined ? {} : { place: placeName(statusOf(state, task)) }),
            };
          }),
        })),

      create_task: ({ title, project, partOf, details, links, labels, documents, priority, date, planned }) => {
        const id = newId();
        return changeTask(id, (state, now) => {
          const big = partOf === undefined ? undefined : taskIn(state, partOf);
          if (big !== undefined && (big.projectId === null || bigOf(state, big) !== undefined)) {
            return refuse(`"${big.title}" can't have sub-tasks. There is one level of them, and the big task has to be in a project.`);
          }
          const named = project === undefined ? undefined : projectIn(state, project).id;
          if (big !== undefined && named !== undefined && named !== big.projectId) return refuse("A sub-task is in the project of its big task. Leave out project.");
          if (big !== undefined && labels !== undefined) return refuse("A sub-task has the labels of its big task. Leave out labels.");
          const projectId = big?.projectId ?? named ?? null;
          return [
            ...Rules.createTask(
              state,
              {
                title: title.trim(),
                projectId,
                parentId: big?.id ?? null,
                details: details ?? "",
                links: links ?? [],
                labelIds: labelIdsIn(state, projectId, labels ?? []),
                documentIds: documentIdsIn(state, documents ?? []),
                priority: priority ?? null,
              },
              now,
              id,
            ),
            ...(date === undefined ? [] : Rules.editTask(id, { date })),
            ...(planned === undefined ? [] : planFor(state, id, planned)),
          ];
        });
      },
      update_task: ({ id: ref, title, details, links, labels, documents, priority, date, planned, project, partOf, pullRequest }) =>
        changeTask(ref, (state, now) => {
          const task = taskIn(state, ref);
          const { id } = task;
          const target = project === undefined ? undefined : projectIn(state, project);
          const big = typeof partOf === "string" ? taskIn(state, partOf) : partOf === null || target !== undefined ? undefined : bigOf(state, task);
          if (big !== undefined && labels !== undefined) return refuse(`A sub-task has the labels of its big task, ${big.id} (${big.title}).`);
          const hasPlan = state.note.get(planId(id))?.deletedAt === null;
          return [
            ...relocate(state, task, target, partOf),
            ...(pullRequest === undefined ? [] : linkPullRequest(state, task, pullRequest)),
            ...(details !== undefined && hasPlan ? writeDocument(state, now, documentIn(state, planId(id)), details) : []),
            ...Rules.editTask(id, {
              ...(title === undefined ? {} : { title: title.trim() }),
              ...(details === undefined || hasPlan ? {} : { details }),
              ...(links === undefined ? {} : { links }),
              ...(labels === undefined ? {} : { labelIds: labelIdsIn(state, target?.id ?? task.projectId, labels) }),
              ...(documents === undefined ? {} : { documentIds: documentIdsIn(state, documents) }),
              ...(priority === undefined ? {} : { priority }),
              ...(date === undefined ? {} : { date }),
            }),
            ...(planned === undefined ? [] : planFor(state, id, planned)),
          ];
        }),
      move_task: ({ id, place, swapWith }) => changeTask(id, (state, now) => moveTask(state, now, id, place, swapWith)),
      delete_task: ({ id: ref }) => {
        let deleted: ReadonlyArray<string> = [];
        return change(
          (state, now) => {
            const task = taskIn(state, ref);
            deleted = [task, ...subTasks(state, task.id)].map(({ title }) => title);
            return Rules.removeTask(state, task.id, now);
          },
          () => ({ deleted }),
        );
      },

      create_project: ({ name, ...fields }) => {
        const id = newId();
        return change(
          (state, now) => {
            const same = visibleProjects(state).find((project) => project.name.trim().toLowerCase() === name.trim().toLowerCase());
            if (same !== undefined) return refuse(`There already is a project "${same.name}", with the id ${same.id}.`);
            return Rules.createProject(state, { ...fields, name: name.trim(), color: freeColor(visibleProjects(state)) }, now, id);
          },
          () => ({ id, title: name.trim() }),
        );
      },
      update_project: ({ project, name, ...fields }) => {
        let id = "";
        return change(
          (state) => {
            ({ id } = projectIn(state, project));
            return Rules.editProject(id, { ...fields, ...(name === undefined ? {} : { name: name.trim() }) });
          },
          (state) => ({ id, title: projectIn(state, id).name }),
        );
      },

      get_document: ({ id }) =>
        read(withoutCommits, (state) => {
          const document = documentIn(state, id);
          const others = noteVersions(state, document.id).slice(1);
          return {
            ...documentLine(state, document),
            text: document.text,
            pages: (documentsOf(state).byId.get(document.id)?.pages ?? []).map(({ note }) => ({ id: note.id, title: titleOf(note) })),
            ...(others.length === 0 ? {} : { otherVersions: others.map((version) => ({ version: version.id, text: version.body })) }),
          };
        }),
      create_document: ({ title, format = "markdown", text, project, inside }) => {
        const id = newId();
        return changeDocument(id, (state, now) => {
          const parent = inside === undefined ? undefined : state.note.get(documentIn(state, inside).id);
          if (inside !== undefined && (parent === undefined || isOwned(parent.id) || parent.template)) return refuse("A page goes inside a document, not inside the page of a project or a task.");
          const named = project === undefined ? undefined : projectIn(state, project).id;
          if (parent !== undefined && named !== undefined && named !== parent.projectId) return refuse("A page is in the project of the document around it. Leave out project.");
          const projectId = parent === undefined ? (named ?? null) : parent.projectId;
          return Rules.createNote(projectId, title.trim(), text, AUTHOR, now, id, { parentId: parent?.id ?? null, format });
        });
      },
      update_document: ({ id, title, text, append, version }) =>
        changeDocument(id, (state, now) => {
          const document = documentIn(state, id);
          if (text !== undefined && append !== undefined) return refuse("Give either text or append.");
          if (append !== undefined && document.format === "html") return refuse("This document is an HTML page, and nothing goes after its end. Read it with get_document and give all of it in text.");
          if (title !== undefined && isOwned(document.id)) return refuse("This page goes by the name of its project or task. Change it there.");
          const current = noteVersions(state, document.id)[0]?.id;
          if (text !== undefined && version !== current) {
            return refuse(version === undefined ? "Read the document with get_document first, and give the version you started from." : "The document has changed since you read it. Read it again with get_document.");
          }
          const next = text ?? (append === undefined ? undefined : document.text.trim() === "" ? append : `${document.text.trimEnd()}\n\n${append}`);
          return [...(title === undefined ? [] : Rules.renameNote(id, title.trim())), ...(next === undefined ? [] : writeDocument(state, now, document, next))];
        }),
    });
  }),
);

/**
 * The hub for agents, at `/mcp`. It needs the key like everything else; `Http.ts` sees to that.
 * Clients that speak an older protocol get a session. It's only in memory, so after a restart such a
 * client hears that it's gone and starts another.
 */
export const layer = McpServer.layerHttp({
  name: "hub",
  version: VERSION,
  instructions,
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  allowSessionTermination: true,
  // Its tools never change while it runs, so there's nothing to wait for with an open connection.
  allowSubscriptions: false,
  registrations: McpServer.toolkit(tools).pipe(Layer.provide(handlers)),
});
