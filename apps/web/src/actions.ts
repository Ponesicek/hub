import type { Period, Priority, TaskSort } from "@hub/contracts/model";
import type { Column } from "@hub/domain/board";
import { openProjects } from "@hub/domain/capture";
import { handoffMessage, textsFor, untilNames } from "@hub/domain/handoff";
import { newId } from "@hub/domain/ids";
import { readPullRequest } from "@hub/domain/pull-requests";
import * as Rules from "@hub/domain/rules";
import { asTemplate, noteBody, picturesIn, titleOf } from "@hub/domain/notes";
import type { HubState, Rec } from "@hub/domain/state";
import { isBig, isHandedOver, openSubTasks, placeOf, plannedParts } from "@hub/domain/tasks";
import { taskAttachments, type ProjectRec, type TaskRec } from "@hub/domain/views";

import { authorName, hub, isHere, serverInfo } from "./hub.ts";

import { canMoveFrom, isOn } from "./machines.ts";
import { shownState } from "./profile.ts";
import { moveInList } from "./ui/arrange.ts";
import { currentId, leaveField } from "./ui/cursor.ts";
import { count } from "./ui/format.ts";
import { keys, type KeyId } from "./ui/keys.ts";
import { say, sayDone, sayProblem } from "./ui/toast.ts";
import { makeCell } from "./ui/store.ts";

/** What a task was waiting for while you choose its project. */
export type AfterProject = "next" | "today" | "start" | "t3" | "note";

export type DialogState =
  | { readonly type: "capture" }
  /** `projectId` is where it goes unless you name another project in it. */
  | { readonly type: "prompt"; readonly projectId: string | null }
  | { readonly type: "keys" }
  | { readonly type: "swap"; readonly taskId: string; readonly projectId?: string; readonly order?: Rules.Changes }
  | { readonly type: "project"; readonly taskId: string; readonly after: AfterProject; readonly wishes?: Rules.HandoffWishes }
  | { readonly type: "new-project"; readonly taskId?: string; readonly after?: AfterProject; readonly wishes?: Rules.HandoffWishes | undefined }
  | { readonly type: "folder"; readonly projectId: string; readonly handOver?: string; readonly wishes?: Rules.HandoffWishes; /** Goes back to the prompt that needs the folder. */ readonly prompt?: true }
  | { readonly type: "split"; readonly taskId: string }
  | { readonly type: "date"; readonly taskId: string }
  | { readonly type: "plan"; readonly taskId: string }
  | { readonly type: "into"; readonly taskId: string }
  | { readonly type: "labels"; readonly taskId: string }
  | { readonly type: "priority"; readonly taskId: string }
  | { readonly type: "label"; readonly projectId: string; readonly labelId?: string; readonly taskId?: string; readonly name?: string }
  | { readonly type: "profiles" }
  | { readonly type: "profile"; /** The one to change. Without it this makes a new one. */ readonly profileId?: string }
  | { readonly type: "pause"; readonly projectId: string }
  | { readonly type: "move-document"; readonly noteId: string }
  | { readonly type: "add-document"; readonly taskId: string }
  | { readonly type: "pull-request"; readonly taskId: string }
  | { readonly type: "link"; readonly projectId: string; readonly linkId?: string };

export const dialog = makeCell<DialogState | null>(null);
/** The project whose "Where did you stop?" question is showing. */
export const stoppedQuestion = makeCell<string | null>(null);

const state = (): HubState => hub.store.state;
const now = Date.now;

const refresh = (task: TaskRec): TaskRec => state().task.get(task.id) ?? task;

export const finish = (task: TaskRec): void => {
  const left = openSubTasks(state(), task.id).length;
  hub.act(Rules.complete(state(), task.id, now()), task.title);
  sayDone(left === 0 ? "Done" : `Done, with ${count(left, "open sub-task")}`);
  if (task.projectId !== null) stoppedQuestion.set(task.projectId);
};

/** You won't do it, so nothing asks where you stopped. */
export const cancel = (task: TaskRec): void => {
  const left = openSubTasks(state(), task.id).length;
  hub.act(Rules.cancel(state(), task.id, now()), `Canceled ${task.title}`);
  sayDone(left === 0 ? "Canceled" : `Canceled, with ${count(left, "open sub-task")}`);
};

export const reopen = (task: TaskRec): void => {
  hub.act(Rules.putBack(state(), task.id), `Reopened ${task.title}`);
  sayDone(task.projectId === null ? "Back in the Inbox" : "Back in Next");
};

export const putBack = (task: TaskRec): void => {
  hub.act(Rules.putBack(state(), task.id), `Put back ${task.title}`);
  sayDone(task.projectId === null ? "Back in the Inbox" : "Back in Next");
};

/** `order` is where it goes in its project's order, when you say so at the same time. */
export const toToday = (task: TaskRec, projectId = task.projectId, order: Rules.Changes = []): void => {
  if (projectId === null) {
    dialog.set({ type: "project", taskId: task.id, after: "today" });
    return;
  }
  if (isBig(state(), task.id)) {
    // Today holds what you can do in one go, so the next step goes there.
    const step = openSubTasks(state(), task.id).find((sub) => sub.place === "next");
    if (step === undefined) say("It has no sub-task waiting in Next");
    else toToday(step, step.projectId, order);
    return;
  }
  if (task.place === "today") return;
  // Each profile has room for its own tasks. What it hides doesn't count.
  if (Rules.todayIsFull(shownState(projectId))) {
    dialog.set({ type: "swap", taskId: task.id, projectId, order });
    return;
  }
  hub.act([...Rules.putInToday(state(), task.id, now(), { projectId }), ...order], `Moved ${task.title} to Today`);
  sayDone(task.parentId === null ? "Added to Today" : `“${task.title}” is in Today`);
};

export const swapToday = (taskId: string, replacing: string, projectId?: string, order: Rules.Changes = []): void => {
  hub.act(
    [...Rules.putInToday(state(), taskId, now(), { replacing, ...(projectId === undefined ? {} : { projectId }) }), ...order],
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

export const toNote = (task: TaskRec, projectId: string | null): void => {
  hub.act(Rules.inboxToNote(state(), task.id, projectId, authorName(), now()), `Saved ${task.title} as a document`);
  const name = projectId === null ? undefined : state().project.get(projectId)?.name;
  sayDone(name === undefined ? "Saved as a document" : `Saved as a document in ${name}`);
};

export const addSubTask = (big: TaskRec, title: string): void => hub.act(Rules.createTask(state(), { title, parentId: big.id }, now()), `Added ${title}`);

/** Makes a task part of a bigger one, or lets it stand on its own again. */
export const putInto = (task: TaskRec, big: TaskRec | undefined): void => {
  const changes = big === undefined ? Rules.takeOut(state(), task.id) : Rules.putInto(state(), task.id, big.id);
  if (changes.length === 0) return;
  hub.act(changes, `Moved ${task.title}`);
  sayDone(big === undefined ? "It stands on its own now" : `Now part of ${big.title}`);
};

/** Starts an empty document and returns its id, for the caller to open. */
export const newDocument = (projectId: string | null, parentId: string | null = null): string => {
  const id = newId();
  hub.act(Rules.createNote(projectId, "", "", authorName(), now(), id, { parentId }), "Added a document");
  return id;
};

/** A document's name and text as a new template, without its tasks. */
export const saveAsTemplate = (note: Rec<"note">): void => {
  hub.act(Rules.createNote(null, titleOf(note), asTemplate(note, noteBody(state(), note.id)), authorName(), now(), newId(), { template: true, format: note.format }), "Saved a template");
  sayDone("Saved as a template");
};

export const removeDocument = (note: Rec<"note">): void => {
  hub.act(Rules.removeNote(state(), note.id, now()), `Deleted ${titleOf(note)}`);
  sayDone("Moved to the bin");
};

/** Changes which documents belong to a task. */
export const setDocuments = (task: TaskRec, documentIds: ReadonlyArray<string>): void =>
  hub.act(Rules.editTask(task.id, { documentIds }), "Changed a task’s documents");

/** Changes which labels a task has. */
export const setLabels = (task: TaskRec, labelIds: ReadonlyArray<string>): void =>
  hub.act(Rules.editTask(task.id, { labelIds }), `Labelled ${task.title}`);

export const setPriority = (task: TaskRec, priority: Priority | null): void => {
  if (priority === task.priority) return;
  hub.act(Rules.editTask(task.id, { priority }), priority === null ? `Took the priority off ${task.title}` : `Changed the priority of ${task.title}`);
};

/** Plans a task for some days, or takes them away again. */
export const planTask = (task: TaskRec, planned: Period | null): void => {
  const changes = Rules.planTask(state(), task.id, planned);
  if (changes.length > 0) hub.act(changes, planned === null ? `Took ${task.title} out of the plan` : `Planned ${task.title}`);
};

/** Asks for the days of a task. A big one may go by its sub-tasks. */
export const askForDays = (task: TaskRec): void => {
  if (plannedParts(state(), task.id).length > 0) return say(`“${task.title}” goes by its sub-tasks. Plan those instead.`);
  dialog.set({ type: "plan", taskId: task.id });
};

/** Moves a task one place in the list it's shown in. */
export const moveTask = (task: TaskRec, step: 1 | -1): void => {
  const problem = moveInList(task.id, step);
  if (problem !== undefined) say(problem);
};

export const sortNames: Record<TaskSort, string> = { manual: "Your own order", priority: "Priority", date: "Date", newest: "Newest first" };

export const sortProject = (project: ProjectRec, sort: TaskSort): void => {
  if (sort !== project.sort) hub.act(Rules.editProject(project.id, { sort }), `Sorted ${project.name}`);
};

/** Marks a task as something you're working on yourself. */
export const start = (task: TaskRec, projectId = task.projectId, order: Rules.Changes = []): void => {
  if (projectId === null) {
    dialog.set({ type: "project", taskId: task.id, after: "start" });
    return;
  }
  const move = task.projectId === projectId ? [] : Rules.moveToNext(state(), task.id, projectId);
  hub.act([...move, ...Rules.start(state(), task.id), ...order], `Started ${task.title}`);
  sayDone("In progress");
};

/** Moves a task to another column of the board. `order` is where in it, if you can choose that. */
export const moveToColumn = (task: TaskRec, column: Column, order: Rules.Changes): void => {
  if (column === "done") return finish(task);
  if (column === "canceled") return cancel(task);
  if (column === "t3") return start(task, task.projectId, order);
  if (column === "next") {
    hub.act([...Rules.putAllBack(state(), task.id), ...order], `Put back ${task.title}`);
    return sayDone("Back in Next");
  }
  // Only one of its sub-tasks would go to Today. The others, or the whole, would keep it in progress.
  if (isBig(state(), task.id) && placeOf(state(), task) === "t3") return say(`“${task.title}” is in progress. Put it back in Next first.`);
  toToday(task, task.projectId, order);
};

/** Links the pull request at an address. Says so when there is none. */
export const linkPullRequest = (task: TaskRec, address: string): boolean => {
  const found = readPullRequest(address);
  if (found === undefined) {
    sayProblem("That isn’t the address of a pull request on GitHub.");
    return false;
  }
  hub.act(Rules.linkPullRequest(state(), task.id, found), `Linked #${found.number}`);
  sayDone(`Linked #${found.number}`);
  return true;
};

export const unlinkPullRequest = (task: TaskRec): void => {
  hub.act(Rules.linkPullRequest(state(), task.id, null), "Took a pull request off a task");
  sayDone("Took it off the task");
};

/** The keys that give a task to T3 Code. They differ in what they ask for. */
export const t3Keys = ["t3", "t3Worktree", "t3Full", "t3FullWorktree"] as const;

export const wishesOf = (key: (typeof t3Keys)[number]): Rules.HandoffWishes => ({
  worktree: key === "t3Worktree" || key === "t3FullWorktree",
  ...(key === "t3Full" || key === "t3FullWorktree" ? { until: Rules.settingsOf(state()).goesUntil } : {}),
});

/** What a key does, with the settings as they are now. */
export const nameOfKey = (current: HubState, key: KeyId): string => {
  const full = untilNames[Rules.settingsOf(current).goesUntil];
  return key === "t3Full" ? `${full} with T3 Code` : key === "t3FullWorktree" ? `${full} in a worktree` : keys[key].name;
};

/** Gives the task to T3 Code. That's all the hub does: the rest happens there. */
export const handOver = (given: TaskRec, wishes: Rules.HandoffWishes = {}, projectId = given.projectId, to?: string): void => {
  const task = refresh(given);
  if (isHandedOver(task)) return;
  if (projectId === null) {
    dialog.set({ type: "project", taskId: task.id, after: "t3", wishes });
    return;
  }
  const info = serverInfo();
  const deviceId = to ?? Rules.deviceFor(state(), projectId, info?.deviceId ?? null, isOn);
  if (deviceId === undefined) {
    if (info?.kind === "device") dialog.set({ type: "folder", projectId, handOver: task.id, wishes });
    else say("Open the hub on your computer once and choose this project's code folder.");
    return;
  }
  const move = task.projectId === projectId ? [] : Rules.moveToNext(state(), task.id, projectId);
  hub.act([...move, ...Rules.handOver(task.id, deviceId, now(), wishes, info?.deviceId ?? null)], `Gave ${task.title} to T3 Code`);
  const name = state().device.get(deviceId)?.name;
  const where = deviceId === info?.deviceId || name === undefined ? "T3 Code" : `T3 Code on ${name}`;
  const waits = deviceId !== info?.deviceId && isOn(deviceId) === false ? `, which is off now` : "";
  say(`${wishes.until === undefined ? "Given" : `${untilNames[wishes.until]}: given`} to ${where}${wishes.worktree === true ? ", in a worktree" : ""}${waits}`);
};

/** The other machines that could take a task, by name. */
export const machinesFor = (task: TaskRec): ReadonlyArray<{ readonly id: string; readonly name: string; readonly isOff: boolean }> =>
  Rules.devicesFor(state(), task.projectId).flatMap((id) => {
    const device = state().device.get(id);
    return device === undefined ? [] : [{ id, name: device.name, isOff: isOn(id) === false }];
  });

/** Whether it still waits for a machine that asks before it starts. */
export const canMoveOn = (task: TaskRec): boolean =>
  task.place === "t3" && task.handoff?.status === "queued" && task.handoff.from !== task.handoff.deviceId && canMoveFrom(task.handoff.deviceId);

/** Gives a task that waits to another machine. Only the home hub can say whether the first one has started it. */
export const moveOn = (given: TaskRec, to: string): void => {
  const { id: taskId, handoff } = refresh(given);
  if (handoff === null) return;
  const { deviceId, requestedAt } = handoff;
  hub
    .call((rpc) => rpc.MoveHandoff({ taskId, deviceId, requestedAt, to }))
    .then(() => {
      hub.wake();
      say(`Given to T3 Code on ${state().device.get(to)?.name ?? "the other machine"}`);
    })
    .catch(sayProblem);
};

/** The project of whatever has this id. */
export const projectBehind = (id = ""): string | null =>
  state().project.has(id) ? id : ((state().task.get(id) ?? state().note.get(id))?.projectId ?? null);

/** Asks for a prompt, for the project of what the cursor is on or of this page. */
export const openPrompt = (): void => {
  if (serverInfo()?.kind === "cloud") return say("Only the hub on your computer can send a prompt to T3 Code.");
  const page = decodeURIComponent(window.location.pathname.split("/")[2] ?? "");
  const projectId = projectBehind(currentId()) ?? projectBehind(page);
  if (openProjects(shownState(projectId)).length === 0) return say("Add a project first. T3 Code works in its code folder.");
  dialog.set({ type: "prompt", projectId });
};

/** Starts a T3 Code thread that no task knows about. */
export const sendPrompt = async (project: ProjectRec, text: string): Promise<void> => {
  const { threadUrl } = await hub.call((rpc) => rpc.SendPrompt({ projectId: project.id, text }));
  say(`Sent to T3 Code in ${project.name}`, threadUrl === null ? undefined : { label: "Open", run: () => void window.open(threadUrl, "_blank", "noreferrer") });
};

/** For the button of a task. When a thread didn't start, it asks for the same as before. */
export const handOverAgain = (task: TaskRec): void => handOver(task, (task.place === "t3" ? task.handoff : null) ?? {});

/** Where an agent on this computer finds pictures, by hash. Only the hub on this computer can write them there. */
const pictureFiles = async (hashes: ReadonlyArray<string>): Promise<ReadonlyMap<string, string>> => {
  if (!isHere || serverInfo()?.kind !== "device") return new Map();
  return new Map(Object.entries(await hub.call((rpc) => rpc.SavePictures({ hashes })).catch(() => ({}))));
};

/** Copies what T3 Code would get, for any other agent. */
export const copyPrompt = async (given: TaskRec): Promise<void> => {
  // What you were typing belongs in it, and a field saves when you leave it.
  leaveField();
  const current = refresh(given);
  // How far an agent should go was about that time, as in `handOverAgain`.
  const task = current.place === "t3" ? current : { ...current, handoff: null };
  const attached = taskAttachments(state(), task.id).map(({ hash }) => hash);
  const pictures = [...new Set([...attached, ...textsFor(state(), task).flatMap(picturesIn)])];
  // Without pictures nothing may come before the copying: some browsers only allow it right after the key.
  const files = pictures.length === 0 ? new Map<string, string>() : await pictureFiles(pictures);
  const message = handoffMessage(state(), task, attached.flatMap((hash) => files.get(hash) ?? []), files);
  try {
    await navigator.clipboard.writeText(message);
  } catch {
    return sayProblem("Couldn’t copy. Browsers only allow it over HTTPS or on this computer.");
  }
  const missing = pictures.filter((hash) => !files.has(hash)).length;
  say(missing === 0 ? "Prompt copied" : `Prompt copied, without ${count(missing, "picture")}`);
};

export const chooseProject = (task: TaskRec, projectId: string | null, after: AfterProject, wishes?: Rules.HandoffWishes): void => {
  if (after === "note") toNote(task, projectId);
  else if (projectId === null) return;
  else if (after === "next") toProject(task, projectId);
  else if (after === "today") toToday(task, projectId);
  else if (after === "start") start(task, projectId);
  else handOver(task, wishes, projectId);
};

export const remove = (task: TaskRec): void => {
  hub.act(Rules.removeTask(state(), task.id, now()), `Deleted ${task.title}`);
  sayDone("Moved to the bin");
};

export const setDate = (task: TaskRec, date: string | null): void => {
  hub.act(Rules.editTask(task.id, { date }), date === null ? "Removed a date" : "Set a date");
  if (date !== null) sayDone(task.place === "inbox" ? "Hidden until then" : "Reminder set");
};

/** Saves a captured line. Pictures and link names are filled in afterwards. */
export const saveCapture = async (text: string, pictures: ReadonlyArray<File>): Promise<string> => {
  const id = newId();
  const changes = Rules.capture(shownState(), text, now(), id);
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

/** Saves a picture for a task or a document. Returns its hash, or says what's wrong with it. */
const addPicture = async (owner: { readonly taskId: string } | { readonly noteId: string }, file: File): Promise<string | undefined> => {
  if (!pictureTypes.has(file.type)) {
    sayProblem(`${file.name || "That file"} isn't a picture the hub can show.`);
    return undefined;
  }
  if (file.size > MAX_PICTURE) {
    sayProblem(`${file.name || "That picture"} is larger than 20 MB.`);
    return undefined;
  }
  try {
    const hash = await hub.addPicture(file);
    const fields = { taskId: null, noteId: null, ...owner, hash, name: file.name.slice(0, 200), mime: file.type, size: file.size, createdAt: now(), deletedAt: null };
    // In a document the text shows the picture, so undoing it is the editor's work.
    hub.act([{ kind: "attachment", id: newId(), fields }], "taskId" in owner ? "Added a picture" : undefined);
    return hash;
  } catch {
    sayProblem("Couldn't save that picture.");
    return undefined;
  }
};

export const addPictures = async (taskId: string, files: ReadonlyArray<File>): Promise<void> => {
  for (const file of files) await addPicture({ taskId }, file);
};

/** Saves a picture for a document and returns the address to write in its text. */
export const addDocumentPicture = async (noteId: string, file: File): Promise<string | undefined> => {
  const hash = await addPicture({ noteId }, file);
  return hash === undefined ? undefined : `/api/files/${hash}`;
};

export const picturesFrom = (data: DataTransfer | null): ReadonlyArray<File> =>
  [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));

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
  const shown = shownState(project.id);
  const full = Rules.todayIsFull(shown);
  const top = Rules.nextUp(shown, project.id)[0];
  hub.act(Rules.carryOn(shown, project.id, now()), `Carried on with ${project.name}`);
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
