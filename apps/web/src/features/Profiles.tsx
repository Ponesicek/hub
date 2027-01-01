/** Profiles: the button that says which one you see, and the dialogs to choose, make and change one. */
import { newId } from "@hub/domain/ids";
import { profilesOf, removeProfile, saveProfile } from "@hub/domain/profiles";
import { visibleProjects } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Field, Modal } from "~/components/form.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";

import { dialog, projectBehind } from "../actions.ts";
import { hub, useHubState } from "../hub.ts";
import { setProfile, shownState, useProfile } from "../profile.ts";
import { openTaskId } from "../ui/cursor.ts";
import { sayDone } from "../ui/toast.ts";
import { Empty } from "./Page.tsx";

/** Shows another profile. If that hides what you have open, you go to Today. */
export const useShowProfile = () => {
  const navigate = useNavigate();
  return (id: string | null): void => {
    setProfile(id);
    const isHidden = (projectId: string | null) => projectId !== null && !shownState().project.has(projectId);
    const page = decodeURIComponent(window.location.pathname.split("/")[2] ?? "");
    if (isHidden(projectBehind(page))) void navigate({ to: "/" });
    else if (isHidden(projectBehind(openTaskId()))) void navigate({ to: ".", search: {} });
  };
};

/** In the sidebar, where the hub's name is. */
export const SidebarProfile = () => {
  const name = useProfile()?.name;
  return (
    <button
      type="button"
      aria-label={`Profile: ${name ?? "All projects"}`}
      title="Choose which projects you see"
      onClick={() => dialog.set({ type: "profiles" })}
      className="group -ml-1.5 flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img src="/icon.svg" alt="" className="size-5" />
      <span className="truncate font-semibold">{name ?? "Hub"}</span>
      <ChevronDown size={14} className="shrink-0 text-fg-4 group-hover:text-fg-2" />
    </button>
  );
};

/** On a phone, where there's no sidebar. Without profiles there's nothing to say. */
export const PageProfile = () => {
  const name = useProfile()?.name ?? "All projects";
  if (profilesOf(useHubState()).length === 0) return null;
  return (
    <Button variant="ghost" aria-label={`Profile: ${name}`} className="peer max-w-44 min-w-0 px-2 text-fg-3 md:hidden" data-profile onClick={() => dialog.set({ type: "profiles" })}>
      <span className="truncate">{name}</span> <ChevronDown />
    </Button>
  );
};

/** What a page says when the profile has no projects yet. Undefined when it has some. */
export const useEmptyProfile = (): ReactNode => {
  const profile = useProfile();
  const state = useHubState();
  if (profile === undefined || visibleProjects(state).some((project) => project.profileIds.includes(profile.id))) return undefined;
  return (
    <Empty title={`No projects in “${profile.name}”`}>
      <p>Choose the projects that belong in this profile, or add a new one to it.</p>
      <Button className="mt-4" onClick={() => dialog.set({ type: "profile", profileId: profile.id })}>Choose projects</Button>
    </Empty>
  );
};

interface PicksProps {
  readonly legend: string;
  readonly options: ReadonlyArray<{ readonly id: string; readonly name: string; readonly icon?: ReactNode }>;
  readonly value: ReadonlyArray<string>;
  readonly onChange: (value: ReadonlyArray<string>) => void;
}

/** Any number of these. */
const Picks = ({ legend, options, value, onChange }: PicksProps) => (
  <fieldset>
    <legend className="mb-1.5 font-medium">{legend}</legend>
    <div className="flex flex-wrap gap-1.5">
      {options.map(({ id, name, icon }) => {
        const on = value.includes(id);
        return (
          <label key={id} className="flex h-7 max-w-full items-center gap-2 rounded-full border border-border-strong px-2.5 text-fg-3 hover:bg-hover has-checked:bg-selected has-checked:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:h-10">
            <input type="checkbox" className="sr-only" checked={on} onChange={() => onChange(on ? value.filter((item) => item !== id) : [...value, id])} />
            {icon} <span className="truncate">{name}</span> {on && <Check aria-hidden className="size-3.5 shrink-0" />}
          </label>
        );
      })}
    </div>
  </fieldset>
);

/** The profiles of a project, in its settings. Not there until you have made one. */
export const ProfilePicks = ({ value, onChange }: Pick<PicksProps, "value" | "onChange">) => {
  const profiles = profilesOf(useHubState());
  return profiles.length === 0 ? null : <Picks legend="Profiles" options={profiles} value={value} onChange={onChange} />;
};

/** Makes a profile, or changes one. */
export const ProfileDialog = ({ profileId, onClose }: { readonly profileId?: string; readonly onClose: () => void }) => {
  const state = useHubState();
  const showProfile = useShowProfile();
  const profile = profilesOf(state).find((item) => item.id === profileId);
  const projects = visibleProjects(state);
  const [picked, setPicked] = useState<ReadonlyArray<string>>(() => projects.filter((project) => profileId !== undefined && project.profileIds.includes(profileId)).map((project) => project.id));
  const save = (form: FormData) => {
    const name = String(form.get("name") ?? "").trim();
    if (name === "") return;
    const id = profile?.id ?? newId();
    hub.act(saveProfile(hub.store.state, { id, name }, picked), profile === undefined ? `Added ${name}` : `Changed ${profile.name}`);
    onClose();
    if (profile === undefined) showProfile(id);
  };
  return (
    <Modal onClose={onClose} title={profile === undefined ? "New profile" : "Edit profile"}>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); save(new FormData(event.currentTarget)); }}>
        {profile === undefined && <p className="text-pretty text-fg-3">A profile shows only the projects you choose, with their tasks and documents. A project can be in more than one.</p>}
        <Field label="Name" name="name" required maxLength={100} defaultValue={profile?.name ?? ""} placeholder="Job" />
        {projects.length > 0 && (
          <Picks legend="Projects" options={projects.map(({ id, name, color }) => ({ id, name, icon: <ProjectMark color={color} /> }))} value={picked} onChange={setPicked} />
        )}
        <div className="flex justify-end gap-2">
          {profile !== undefined && (
            <Button
              variant="ghost"
              className="mr-auto -ml-2.5 text-destructive hover:text-destructive"
              onClick={() => {
                hub.act(removeProfile(hub.store.state, profile.id), `Deleted ${profile.name}`);
                sayDone("Deleted. Its projects are still here");
                onClose();
              }}
            >
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit">{profile === undefined ? "Create" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
};
