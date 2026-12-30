import { noteBody, plainMarkdown } from "./notes.ts";
import type { HubState, Rec } from "./state.ts";

/** The first message of a T3 Code thread. Its first line becomes the thread's title. */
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
    project?.asksForPullRequest === true ? "When you're finished, open a pull request." : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};
