import { nameOf, noteBody, plainMarkdown } from "./notes.ts";
import type { HubState, Rec } from "./state.ts";

/** Tells the agent, which knows nothing about the hub, where the task comes from and what it's part of. */
const background = (project: Rec<"project"> | undefined): string => {
  const source = "This task was sent from Hub, the app where I keep the tasks and documents for my projects.";
  if (project === undefined) return source;
  const facts = [
    ["Goal", project.goal],
    ["Finished when", project.finishedWhen],
    ["Where I stopped", project.stoppedAt],
  ].flatMap(([label, value = ""]) => (value.trim() === "" ? [] : [`- ${label}: ${value.trim()}`]));
  const part = `${source} It's part of the project "${project.name}".`;
  return facts.length === 0
    ? part
    : `${part} About the project, as background and not as extra work:\n${facts.join("\n")}`;
};

/** The documents T3 Code gets with a task: the one it was written in, and those added to it. */
export const documentsFor = (state: HubState, task: Rec<"task">): ReadonlyArray<Rec<"note">> =>
  [...new Set([...(task.noteId === null ? [] : [task.noteId]), ...task.documentIds])].flatMap((id) => {
    const note = state.note.get(id);
    return note === undefined || note.deletedAt !== null ? [] : [note];
  });

/** The first message of a T3 Code thread. Its first line becomes the thread's title, so the task goes first. */
export const handoffMessage = (
  state: HubState,
  task: Rec<"task">,
  pictures: ReadonlyArray<string>,
  /** Where the pictures in the documents are on this computer, by hash. */
  documentPictures: ReadonlyMap<string, string> = new Map(),
): string => {
  const project = task.projectId === null ? undefined : state.project.get(task.projectId);
  const list = (title: string, items: ReadonlyArray<string>) =>
    items.length === 0 ? "" : `${title}\n${items.map((item) => `- ${item}`).join("\n")}`;
  return [
    task.title,
    task.details.trim(),
    list("Links:", task.links),
    list("Pictures (local files):", pictures),
    ...documentsFor(state, task).map((note) => {
      const text = plainMarkdown(state, noteBody(state, note.id), (hash) => documentPictures.get(hash)).trim();
      const opening = note.id === task.noteId ? `This task comes from my document "${nameOf(state, note)}":` : `A document that belongs to this task, "${nameOf(state, note)}":`;
      return text === "" ? "" : `${opening}\n\n${text}`;
    }),
    background(project),
    project?.asksForPullRequest === true ? "When you're finished, open a pull request." : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};
