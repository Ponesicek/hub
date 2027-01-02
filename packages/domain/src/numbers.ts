/**
 * The short id of a task, such as `HUB-12`: the key of its project, and its number there. Both come
 * from the home hub, because two devices that are apart would take the same ones. Until the task has
 * been there, and in the Inbox, it has none.
 */
import type { TaskNumber } from "@hub/contracts/model";

import { liveTasks } from "./rules.ts";
import type { HubState, Rec } from "./state.ts";

type Project = Rec<"project">;

const liveProjects = (state: HubState): ReadonlyArray<Project> => [...state.project.values()].filter((project) => project.deletedAt === null);

export const shortIdOf = (state: HubState, task: Rec<"task">): string | undefined => {
  const key = state.project.get(task.projectId ?? "")?.keys[0];
  const number = task.numbers.find((item) => item.projectId === task.projectId)?.number;
  return key === undefined || number === undefined ? undefined : `${key}-${number}`;
};

/** The task that `HUB-12` stands for, or did before it moved or the project's key changed. What's in the bin isn't found. */
export const taskByShortId = (state: HubState, text: string): Rec<"task"> | undefined => {
  const [, key, number] = /^([A-Z][A-Z0-9]*)-(\d+)$/.exec(text.trim().toUpperCase()) ?? [];
  if (key === undefined) return undefined;
  const projects = liveProjects(state);
  const project = projects.find((item) => item.keys[0] === key) ?? projects.find((item) => item.keys.includes(key));
  return project === undefined ? undefined : liveTasks(state).find((task) => task.numbers.some((item) => item.projectId === project.id && item.number === Number(number)));
};

// ---- Keys ---------------------------------------------------------------------------------------

/** What's wrong with a key that you chose for a project, if anything. */
export const keyProblem = (state: HubState, projectId: string, key: string): string | undefined => {
  if (!/^[A-Z][A-Z0-9]{0,6}$/.test(key)) return "The prefix has up to 7 letters and digits, and starts with a letter.";
  const other = liveProjects(state).find((project) => project.id !== projectId && project.keys.includes(key));
  if (other === undefined) return undefined;
  return other.keys[0] === key ? `${other.name} has the prefix ${key} already.` : `Older task IDs of ${other.name} start with ${key}. Choose another prefix.`;
};

/** The project's keys once it has this one. The earlier ones stay, so that what you wrote down still leads to the task. */
export const withKey = ({ keys }: Pick<Project, "keys">, key: string): ReadonlyArray<string> => [key, ...keys.filter((other) => other !== key)];

/** The start of the name, and more of it or a number if that's taken. */
const freeKey = (name: string, taken: ReadonlySet<string>): string => {
  const letters = name.normalize("NFD").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^\d+/, "") || "TASK";
  const found = [3, 4, 5].map((length) => letters.slice(0, length)).find((key) => !taken.has(key));
  if (found !== undefined) return found;
  let count = 2;
  while (taken.has(`${letters.slice(0, 3)}${count}`)) count += 1;
  return `${letters.slice(0, 3)}${count}`;
};

/**
 * What the home hub changes so that each project has a key of its own. `projects` are those that
 * aren't deleted, the oldest first. One that just `arrived` gives way to one that was here.
 */
export const giveKeys = (
  projects: ReadonlyArray<Pick<Project, "id" | "name" | "keys">>,
  arrived: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const changed = new Map<string, ReadonlyArray<string>>();
  const taken = new Set<string>();
  for (const { id, name, keys } of [...projects.filter((item) => !arrived.has(item.id)), ...projects.filter((item) => arrived.has(item.id))]) {
    let [key] = keys;
    if (key === undefined || taken.has(key)) {
      key = freeKey(name, new Set([...taken, ...projects.flatMap((other) => other.keys)]));
      changed.set(id, [key, ...keys.slice(1)]);
    }
    taken.add(key);
  }
  return changed;
};

// ---- Numbers ------------------------------------------------------------------------------------

type Numbers = ReadonlyArray<TaskNumber>;

/**
 * What the home hub changes so that each task has a number in its project, and keeps it. `tasks` are
 * all there are, the oldest first. `arrived` has those that just came in, with the numbers they had
 * here before: those stay, and a number that's taken goes to nobody else. `last` has the highest one
 * ever given in each project, because its task may be gone for good.
 */
export const giveNumbers = (
  tasks: ReadonlyArray<Pick<Rec<"task">, "id" | "projectId" | "numbers">>,
  arrived: ReadonlyMap<string, Numbers>,
  last: Readonly<Record<string, number>>,
): { readonly changed: ReadonlyMap<string, Numbers>; readonly last: Readonly<Record<string, number>> } => {
  const highest: Record<string, number> = { ...last };
  const taken = new Set<string>();
  const claim = ({ projectId, number }: TaskNumber): boolean => {
    highest[projectId] = Math.max(highest[projectId] ?? 0, number);
    const isFree = !taken.has(`${projectId} ${number}`);
    taken.add(`${projectId} ${number}`);
    return isFree;
  };
  const known = new Map(tasks.map(({ id, numbers }) => [id, (arrived.get(id) ?? numbers).filter(claim)]));
  for (const { id, numbers } of tasks) {
    if (arrived.has(id)) known.get(id)?.push(...numbers.filter((item) => known.get(id)?.every((own) => own.projectId !== item.projectId) === true && claim(item)));
  }
  const changed = new Map<string, Numbers>();
  for (const { id, projectId, numbers } of tasks) {
    const own = known.get(id) ?? [];
    if (projectId !== null && own.every((item) => item.projectId !== projectId)) {
      const number = (highest[projectId] ?? 0) + 1;
      highest[projectId] = number;
      own.push({ projectId, number });
    }
    if (own.length !== numbers.length || own.some((item, i) => item.projectId !== numbers[i]?.projectId || item.number !== numbers[i]?.number)) changed.set(id, own);
  }
  return { changed, last: highest };
};
