import { byOrder } from "./order.ts";
import type { HubState, Rec } from "./state.ts";

const words = (text: string): ReadonlyArray<string> => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export const openProjects = (state: HubState): ReadonlyArray<Rec<"project">> =>
  [...state.project.values()].filter((project) => project.deletedAt === null && project.status !== "dropped").sort(byOrder);

/** Finds the project behind `#cave`: the whole name first, then its start, then any word's start. */
export const projectForTag = (state: HubState, tag: string): Rec<"project"> | undefined => {
  const wanted = words(tag).join("");
  if (wanted === "") return undefined;
  const candidates = openProjects(state).map((project) => ({ project, parts: words(project.name) }));
  return (
    candidates.find(({ parts }) => parts.join("") === wanted) ??
    candidates.find(({ parts }) => parts.join("").startsWith(wanted)) ??
    candidates.find(({ parts }) => parts.some((part) => part.startsWith(wanted)))
  )?.project;
};

const link = /https?:\/\/[^\s<>"]+/gi;

export interface Captured {
  readonly title: string;
  readonly projectId: string | null;
  readonly links: ReadonlyArray<string>;
}

/** Takes the first `#cave` that names a project out of a text. */
const takeTag = (state: HubState, text: string): { readonly rest: string; readonly projectId: string | null } => {
  let projectId: string | null = null;
  const rest = text.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (whole, space, tag) => {
    const project = projectId === null ? projectForTag(state, tag) : undefined;
    if (project === undefined) return whole;
    projectId = project.id;
    return space;
  });
  return { rest, projectId };
};

/** A prompt as it goes to T3 Code: what you wrote, without the project you named in it. */
export const parsePrompt = (state: HubState, text: string): { readonly prompt: string; readonly projectId: string | null } => {
  const { rest, projectId } = takeTag(state, text);
  return { prompt: rest.trim(), projectId };
};

export const parseCapture = (state: HubState, text: string): Captured => {
  const links = text.match(link) ?? [];
  const { rest: withoutTag, projectId } = takeTag(state, text.replace(link, " "));
  const title = withoutTag.replace(/\s+/g, " ").trim();
  return {
    title: title === "" ? (links[0] ?? "") : title.charAt(0).toUpperCase() + title.slice(1),
    projectId,
    links,
  };
};

/** The project a task's words mention, if any. "emails" counts as mentioning "Email app". */
export const suggestProject = (state: HubState, text: string): Rec<"project"> | undefined => {
  const mentioned = words(text);
  const related = (a: string, b: string) =>
    a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
  let best: { project: Rec<"project">; score: number } | undefined;
  for (const project of openProjects(state)) {
    const score = words(project.name)
      .filter((part) => part.length >= 3 && mentioned.some((word) => related(word, part)))
      .reduce((sum, part) => sum + part.length, 0);
    if (score > (best?.score ?? 0)) best = { project, score };
  }
  return best?.project;
};
