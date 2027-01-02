import type { GoesUntil } from "@hub/contracts/model";

import { nameOf, noteBody, plainText } from "./notes.ts";
import { shortIdOf } from "./numbers.ts";
import type { HubState, Rec } from "./state.ts";
import { bigOf, openSubTasks, plainPlan, planOf } from "./tasks.ts";

/** Tells the agent, which knows nothing about the hub, where the task comes from and what it's part of. */
const background = (state: HubState, task: Rec<"task">, project: Rec<"project"> | undefined): string => {
  const id = shortIdOf(state, task);
  const source = `This task${id === undefined ? "" : `, ${id},`} was sent from Hub, the app where I keep the tasks and documents for my projects.`;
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

/** The documents T3 Code gets with a task: the one it was written in, and those added to it or to its big task. */
export const documentsFor = (state: HubState, task: Rec<"task">): ReadonlyArray<Rec<"note">> =>
  [...new Set([...(task.noteId === null ? [] : [task.noteId]), ...task.documentIds, ...(bigOf(state, task)?.documentIds ?? [])])].flatMap((id) => {
    const note = state.note.get(id);
    return note === undefined || note.deletedAt !== null ? [] : [note];
  });

/** Every text of the hub's that goes with a task. Their pictures have to be there too. */
export const textsFor = (state: HubState, task: Rec<"task">): ReadonlyArray<string> => {
  const big = bigOf(state, task);
  return [planOf(state, task), ...(big === undefined ? [] : [planOf(state, big)]), ...documentsFor(state, task).map((note) => noteBody(state, note.id))];
};

/** HTML goes between fences, which have to be longer than any in the text, so that it's clear where it ends. */
const fenced = (html: string): string => {
  const fence = "`".repeat(Math.max(2, ...[...html.matchAll(/`{3,}/g)].map(([run]) => run.length)) + 1);
  return `${fence}html\n${html}\n${fence}`;
};

/** What the rest of a big task is about, for someone who does only one part. */
const around = (big: Rec<"task">, plan: string): string => {
  const part = `This is one part of a bigger task, "${big.title}". Do only this part.`;
  return plan === "" ? part : `${part} The plan for all of it, as background:\n\n${plan}`;
};

const withDetails = ({ title, details }: Rec<"task">): string =>
  details.trim() === "" ? title : `${title}\n${details.trim().replace(/^(?=.)/gm, "  ")}`;

/** The words that agents know these by, from their own instructions. */
export const untilNames: Record<GoesUntil, string> = { merged: "Full send", ready: "Full stop" };

const ending = (task: Rec<"task">, project: Rec<"project"> | undefined): string => {
  switch (task.handoff?.until) {
    case "merged":
      return `${untilNames.merged}: finish this on your own, from here to a merged pull request.`;
    case "ready":
      return `${untilNames.ready}: finish this on your own, up to a pull request that's ready to merge. Leave the merging to me.`;
    case undefined:
      return project?.asksForPullRequest === true ? "When you're finished, open a pull request." : "";
  }
};

/** The first message of a T3 Code thread. Its first line becomes the thread's title, so the task goes first. */
export const handoffMessage = (
  state: HubState,
  task: Rec<"task">,
  pictures: ReadonlyArray<string>,
  /** Where the pictures in the texts are on this computer, by hash. */
  documentPictures: ReadonlyMap<string, string> = new Map(),
): string => {
  const project = task.projectId === null ? undefined : state.project.get(task.projectId);
  const big = bigOf(state, task);
  const plan = (item: Rec<"task">) => plainPlan(state, item, (hash) => documentPictures.get(hash)).trim();
  const list = (title: string, items: ReadonlyArray<string>) =>
    items.length === 0 ? "" : `${title}\n${items.map((item) => `- ${item}`).join("\n")}`;
  return [
    task.title,
    plan(task),
    list("What's left to do:", openSubTasks(state, task.id).map(withDetails)),
    list("Links:", task.links),
    list("Pictures (local files):", pictures),
    big === undefined ? "" : around(big, plan(big)),
    ...documentsFor(state, task).map((note) => {
      const text = plainText(state, note, noteBody(state, note.id), (hash) => documentPictures.get(hash)).trim();
      const opening = note.id === task.noteId ? `This task comes from my document "${nameOf(state, note)}":` : `A document that belongs to this task, "${nameOf(state, note)}":`;
      return text === "" ? "" : `${opening}\n\n${note.format === "html" ? fenced(text) : text}`;
    }),
    background(state, task, project),
    ending(task, project),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};
