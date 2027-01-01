/** The profile you're looking at. Each device has its own, so your computer at work can stay on "Job". */
import { profilesOf, shownIn } from "@hub/domain/profiles";
import type { HubState, Rec } from "@hub/domain/state";

import { hub, useHubState } from "./hub.ts";
import { makeCell } from "./ui/store.ts";

const PROFILE = "hub.profile";
const chosen = makeCell<string | null>(localStorage.getItem(PROFILE));
// The desktop app's capture window stays open, and has to follow the main one.
window.addEventListener("storage", ({ key, newValue }) => key === PROFILE && chosen.set(newValue));

/** Null shows all projects. */
export const setProfile = (id: string | null): void => {
  if (id === null) localStorage.removeItem(PROFILE);
  else localStorage.setItem(PROFILE, id);
  chosen.set(id);
};

/** Undefined while you see all projects. */
export const useProfile = () => {
  const id = chosen.use();
  return profilesOf(useHubState()).find((profile) => profile.id === id);
};

/** The hub without what the profile hides. For lists and choices; what you open by its address is there either way. */
export const useShownState = (also: string | null = null): HubState => {
  const id = chosen.use();
  return shownIn(useHubState(), id, also);
};
export const shownState = (also: string | null = null): HubState => shownIn(hub.store.state, chosen.get(), also);

/** The profiles that a new project starts in: the one you're looking at. */
export const currentProfileIds = (): Rec<"project">["profileIds"] => profilesOf(hub.store.state).flatMap(({ id }) => (id === chosen.get() ? [id] : []));
