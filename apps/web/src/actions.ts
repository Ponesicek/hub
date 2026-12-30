import type { ProjectColor } from "@hub/contracts/model";
import { suggestProject } from "@hub/domain/capture";
import { newId } from "@hub/domain/ids";
import * as Rules from "@hub/domain/rules";
import type { HubState } from "@hub/domain/state";
import type { ProjectRec, TaskRec } from "@hub/domain/views";

import { authorName, hub, serverInfo } from "./hub.ts";
import { colors } from "~/components/project-mark.tsx";

import { say, sayDone, sayProblem } from "./ui/toast.ts";
import { makeCell } from "./ui/store.ts";

/** What a task was waiting for while you choose its project. */
export type AfterProject = "next" | "today" | "t3" | "note";

export type DialogState =
  | { readonly type: "capture" }
  | { readonly type: "keys" }
  | { readonly type: "swap"; readonly taskId: string; readonly projectId?: string }
  | { readonly type: "project"; readonly taskId: string; readonly after: AfterProject }
  | { readonly type: "new-project"; readonly taskId?: string; readonly after?: AfterProject }
  | { readonly type: "folder"; readonly projectId: string; readonly handOver?: string }
  | { readonly type: "split"; readonly taskId: string }
  | { readonly type: "date"; readonly taskId: string }
  | { readonly type: "pause"; readonly projectId: string };

export const dialog = makeCell<DialogState | null>(null);
/** The project whose "Where did you stop?" question is showing. */
export const stoppedQuestion = makeCell<string | null>(null);

const state = (): HubState => hub.store.state;
const now = Date.now;

const refresh = (task: TaskRec): TaskRec => state().task.get(task.id) ?? task;

export const finish = (task: TaskRec): void => {
  hub.act(Rules.complete(task.id, now()), task.title);
  sayDone("Done");
  if (task.projectId !== null) stoppedQuestion.set(task.projectId);
};

export const reopen = (task: TaskRec): void => {
  hub.act(Rules.putBack(state(), task.id), `Reopened ${task.title}`);
  sayDone(task.projectId === null ? "Back in the Inbox" : "Back in Next");
};

export const putBack = (task: TaskRec): void => {
  hub.act(Rules.putBack(state(), task.id), `Put back ${task.title}`);
  sayDone(task.projectId === null ? "Back in the Inbox" : "Back in Next");
};

export const toToday = (task: TaskRec, projectId = task.projectId): void => {
  if (projectId === null) {
    dialog.set({ type: "project", taskId: task.id, after: "today" });
    return;
  }
  if (task.place === "today") return;
  if (Rules.todayIsFull(state())) {
    dialog.set({ type: "swap", taskId: task.id, projectId });
    return;
  }
  hub.act(Rules.putInToday(state(), task.id, now(), { projectId }), `Moved ${task.title} to Today`);
  sayDone("Added to Today");
};

export const swapToday = (taskId: string, replacing: string, projectId?: string): void => {
  hub.act(
    Rules.putInToday(state(), taskId, now(), { replacing, ...(projectId === undefined ? {} : { projectId }) }),
    "Swapped a task in Today",
  );
  sayDone("Swapped");
};

export const toProject = (task: TaskRec, projectId: string): void => {
  const changes = Rules.changeProject(state(), task.id, projectId);
  if (changes.length === 0) return;
  hub.act(changes, `Moved ${task.title}`);
  sayDone(`Moved to ${state().project.get(projectId)?.name ?? "the project"}`);
};

export const toNote = (task: TaskRec, projectId: string): void => {
  hub.act(Rules.inboxToNote(state(), task.id, projectId, authorName(), now()), `Saved ${task.title} as a note`);
  sayDone(`Saved as a note in ${state().project.get(projectId)?.name ?? "the project"}`);
};

/** Gives the task to T3 Code. That's all the hub does: the rest happens there. */
export const handOver = (given: TaskRec, projectId = given.projectId): void => {
  const task = refresh(given);
  if (task.place === "t3" && task.handoff?.status !== "failed") return;
  if (projectId === null) {
    dialog.set({ type: "project", taskId: task.id, after: "t3" });
    return;
  }
  const info = serverInfo();
  const deviceId = Rules.deviceFor(state(), projectId, info?.deviceId ?? null);
  if (deviceId === undefined) {
    if (info?.kind === "device") dialog.set({ type: "folder", projectId, handOver: task.id });
    else say("Open the hub on your computer once and choose this project's code folder.");
    return;
  }
  const move = task.projectId === projectId ? [] : Rules.moveToNext(state(), task.id, projectId);
  hub.act([...move, ...Rules.handOver(task.id, deviceId, now())], `Gave ${task.title} to T3 Code`);
  const name = state().device.get(deviceId)?.name;
  say(deviceId === info?.deviceId || name === undefined ? "Given to T3 Code" : `Given to T3 Code on ${name}`);
};

export const chooseProject = (task: TaskRec, projectId: string, after: AfterProject): void => {
  if (after === "next") toProject(task, projectId);
  else if (after === "today") toToday(task, projectId);
  else if (after === "note") toNote(task, projectId);
  else handOver(task, projectId);
};

export const remove = (task: TaskRec): void => {
  hub.act(Rules.removeTask(task.id, now()), `Deleted ${task.title}`);
  sayDone("Moved to the bin");
};

export const setDate = (task: TaskRec, date: string | null): void => {
  hub.act(Rules.editTask(task.id, { date }), date === null ? "Removed a date" : "Set a date");
  if (date !== null) sayDone(task.place === "inbox" ? "Hidden until then" : "Reminder set");
};

/** Saves a captured line. Pictures and link names are filled in afterwards. */
export const saveCapture = async (text: string, pictures: ReadonlyArray<File>): Promise<string> => {
  const id = newId();
  const changes = Rules.capture(state(), text, now(), id);
  const created = changes[0]?.kind === "task" ? changes[0].fields : undefined;
  const title = created?.title === "" ? (pictures.length > 1 ? "Pictures" : "Picture") : undefined;
  hub.act([...changes, ...(title === undefined ? [] : Rules.editTask(id, { title }))], "Added a task");
  await addPictures(id, pictures);
  if (created?.links?.[0] !== undefined && created.title === created.links[0]) {
    // Fine to fail: the address stays as the name.
    if (hub.store.getSnapshot().connection === "online") nameLink(id);
  }
  const project = created?.projectId == null ? undefined : state().project.get(created.projectId);
  return project === undefined ? "Added to the Inbox" : `Added to ${project.name}`;
};

const nameLink = (taskId: string): void => {
  // The server has to have the task before it can name it.
  const wait = (tries: number): void => {
    if (hub.store.getSnapshot().unsent > 0 && tries > 0) setTimeout(() => wait(tries - 1), 100);
    else hub.call((rpc) => rpc.NameLink({ taskId })).catch(() => undefined);
  };
  wait(50);
};

const pictureTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const MAX_PICTURE = 20 * 1024 * 1024;

export const addPictures = async (taskId: string, files: ReadonlyArray<File>): Promise<void> => {
  for (const file of files) {
    if (!pictureTypes.has(file.type)) {
      sayProblem(`${file.name || "That file"} isn't a picture the hub can show.`);
      continue;
    }
    if (file.size > MAX_PICTURE) {
      sayProblem(`${file.name || "That picture"} is larger than 20 MB.`);
      continue;
    }
    try {
      const hash = await hub.addPicture(file);
      hub.act(
        [
          {
            kind: "attachment",
            id: newId(),
            fields: {
              taskId,
              hash,
              name: file.name.slice(0, 200),
              mime: file.type,
              size: file.size,
              createdAt: now(),
              deletedAt: null,
            },
          },
        ],
        "Added a picture",
      );
    } catch {
      sayProblem("Couldn't save that picture.");
    }
  }
};

export const picturesFrom = (data: DataTransfer | null): ReadonlyArray<File> =>
  [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));

/** The colour used least, so neighbouring projects look different. */
export const freeColor = (projects: ReadonlyArray<ProjectRec>): ProjectColor =>
  [...colors].sort(
    (a, b) => projects.filter((item) => item.color === a).length - projects.filter((item) => item.color === b).length,
  )[0] ?? "coral";

export const suggestionFor = (task: TaskRec): ProjectRec | undefined =>
  suggestProject(state(), `${task.title} ${task.details}`);

export const openProjectFolder = (project: ProjectRec): void => {
  const info = serverInfo();
  if (info?.kind !== "device") return;
  if ((state().checkout.get(`${project.id}:${info.deviceId}`)?.path ?? "") === "") {
    dialog.set({ type: "folder", projectId: project.id });
    return;
  }
  hub.call((rpc) => rpc.OpenProject({ projectId: project.id })).catch(sayProblem);
};

export const carryOn = (project: ProjectRec): void => {
  const full = Rules.todayIsFull(state());
  const top = Rules.nextTasks(state(), project.id)[0];
  hub.act(Rules.carryOn(state(), project.id, now()), `Carried on with ${project.name}`);
  if (top === undefined) say(`${project.name} is active. It has no tasks in Next yet.`);
  else if (full) say(`${project.name} is active. Today is full, so its top task stays in Next.`);
  else sayDone(`“${top.title}” is in Today`);
};

export const drop = (project: ProjectRec): void => {
  hub.act(Rules.dropProject(project.id, now()), `Dropped ${project.name}`);
  sayDone(`Dropped ${project.name}`);
};

export const resume = (project: ProjectRec): void => {
  hub.act(Rules.resumeProject(project.id, now()), `Restarted ${project.name}`);
  sayDone(`${project.name} is active again`);
};
