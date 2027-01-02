import { newId } from "./ids.ts";
import { chooseFolder, createProject, editProject, type Changes } from "./rules.ts";
import type { HubState } from "./state.ts";
import { freeColor, visibleProjects, type ProjectRec } from "./views.ts";

export interface Folder {
  readonly path: string;
  /** What to call a new project. An older one with this name, or with the same repository, gets the folder instead. */
  readonly name: string;
  /** You chose the name, so it alone decides which project gets the folder. */
  readonly isNamed: boolean;
  readonly repoUrl: string;
}

export interface FolderAdded {
  readonly name: string;
  /** `known` changed nothing: the folder belongs to this project already. `linked` is a project that was there. */
  readonly outcome: "known" | "linked" | "added";
  readonly changes: Changes;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const withoutEnd = (path: string): string => path.replace(/(?<=.)[\\/]+$/, "");
const repository = (url: string): string => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/(\.git)?\/*$/i, "");

/** Gives a folder on a computer to the project it belongs to, and makes that project if there's none. */
export const addFolder = (state: HubState, deviceId: string, { path, name, isNamed, repoUrl }: Folder, now: number): FolderAdded => {
  const projects = visibleProjects(state);
  const folderOf = (project: ProjectRec): string => state.checkout.get(`${project.id}:${deviceId}`)?.path ?? "";
  const owner = projects.find((project) => withoutEnd(folderOf(project)) === withoutEnd(path));
  if (owner !== undefined) return { name: owner.name, outcome: "known", changes: [] };

  const free = projects.filter((project) => folderOf(project) === "");
  const ofRepository = free.filter((project) => repoUrl !== "" && same(repository(project.repoUrl), repository(repoUrl)));
  // Two projects can have the same name by chance, and another repository says that they do.
  const named = (from: ReadonlyArray<ProjectRec>) => from.find((project) => same(project.name, name));
  const found = isNamed
    ? (named(free) ?? named(projects))
    : (named(ofRepository) ?? ofRepository[0] ?? named(free.filter((project) => project.repoUrl === "" || repoUrl === "")));
  if (found !== undefined) {
    return {
      name: found.name,
      outcome: "linked",
      changes: [...chooseFolder(found.id, deviceId, path, now), ...(found.repoUrl === "" && repoUrl !== "" ? editProject(found.id, { repoUrl }) : [])],
    };
  }
  const id = newId();
  return {
    name,
    outcome: "added",
    changes: [...createProject(state, { name, color: freeColor(projects), repoUrl }, now, id), ...chooseFolder(id, deviceId, path, now)],
  };
};
