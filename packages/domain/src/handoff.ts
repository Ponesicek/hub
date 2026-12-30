import { noteBody, plainMarkdown } from "./notes.ts";
import type { HubState, Rec } from "./state.ts";

/** Tells the agent, which knows nothing about the hub, where the task comes from and what it's part of. */
const background = (project: Rec<"project"> | undefined): string => {
  const source = "This task was sent from Hub, the app where I keep the tasks and notes for my projects.";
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

/** The first message of a T3 Code thread. Its first line becomes the thread's title, so the task goes first. */
export const handoffMessage = (
  state: HubState,
  task: Rec<"task">,
  pictures: ReadonlyArray<string>,
): string => {
  const project = task.projectId === null ? undefined : state.project.get(task.projectId);
  const note = task.noteId === null ? undefined : state.note.get(task.noteId);
  const list = (title: string, items: ReadonlyArray<string>) =>
    items.length === 0 ? "" : `${title}\n${items.map((item) => `- ${item}`).join("\n")}`;
  return [
    task.title,
    task.details.trim(),
    list("Links:", task.links),
    list("Pictures (local files):", pictures),
    note === undefined || note.deletedAt !== null
      ? ""
      : `This task comes from my note "${note.title}":\n\n${plainMarkdown(state, noteBody(state, note.id)).trim()}`,
    background(project),
    project?.asksForPullRequest === true ? "When you're finished, open a pull request." : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};
