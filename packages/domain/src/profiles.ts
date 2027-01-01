/** Profiles: which projects you see together. A project can be in several of them, or in none. */
import type { Profile } from "@hub/contracts/model";

import { editProject, editSettings, settingsOf, type Changes } from "./rules.ts";
import type { HubState } from "./state.ts";

export const profilesOf = (state: HubState): ReadonlyArray<Profile> => settingsOf(state).profiles;

const views = new WeakMap<HubState, Map<string, HubState>>();

/**
 * The hub as one profile shows it: without the other projects, their tasks and their documents. What
 * has no project is in every profile. Without a profile, or with one that's gone, it's all there.
 *
 * `also` is a project that stays in it, because you have something of it open.
 */
export const shownIn = (state: HubState, profileId: string | null, also: string | null = null): HubState => {
  if (profileId === null || !profilesOf(state).some((profile) => profile.id === profileId)) return state;
  const byProfile = views.get(state) ?? new Map<string, HubState>();
  views.set(state, byProfile);
  const key = `${profileId} ${also ?? ""}`;
  const known = byProfile.get(key);
  if (known !== undefined) return known;
  const hidden = new Set([...state.project.values()].filter((project) => project.id !== also && !project.profileIds.includes(profileId)).map((project) => project.id));
  const without = <A extends { readonly projectId: string | null }>(all: ReadonlyMap<string, A>): ReadonlyMap<string, A> =>
    new Map([...all].filter(([, { projectId }]) => projectId === null || !hidden.has(projectId)));
  const shown: HubState = {
    ...state,
    project: new Map([...state.project].filter(([id]) => !hidden.has(id))),
    task: without(state.task),
    note: without(state.note),
  };
  byProfile.set(key, shown);
  return shown;
};

/** Makes a profile or changes it, so that it has exactly these projects. */
export const saveProfile = (state: HubState, profile: Profile, projectIds: ReadonlyArray<string>): Changes => {
  const all = profilesOf(state);
  const isNew = !all.some((item) => item.id === profile.id);
  return [
    ...editSettings(state, { profiles: isNew ? [...all, profile] : all.map((item) => (item.id === profile.id ? profile : item)) }),
    ...[...state.project.values()].flatMap(({ id, profileIds }) => {
      const isIn = profileIds.includes(profile.id);
      if (isIn === projectIds.includes(id)) return [];
      return editProject(id, { profileIds: isIn ? profileIds.filter((item) => item !== profile.id) : [...profileIds, profile.id] });
    }),
  ];
};

/** Its projects keep its id, which then means nothing. So undoing this brings all of it back. */
export const removeProfile = (state: HubState, id: string): Changes =>
  editSettings(state, { profiles: profilesOf(state).filter((profile) => profile.id !== id) });
