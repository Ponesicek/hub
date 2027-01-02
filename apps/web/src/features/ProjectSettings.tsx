import type { CustomColor, NamedColor, ProjectColor } from "@hub/contracts/model";
import * as Rules from "@hub/domain/rules";
import type { ProjectRec } from "@hub/domain/views";
import { cn } from "cn";
import { Plus } from "lucide-react";
import { useState } from "react";

import { Field, Modal, Select, Toggle } from "~/components/form.tsx";
import { colorOf, colors, isCustom } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Input } from "~/components/ui/input.tsx";

import { desktop } from "../desktop.ts";
import { hub, serverInfo, useHubState, useServer } from "../hub.ts";
import { sayProblem } from "../ui/toast.ts";
import { ProfilePicks } from "./Profiles.tsx";

interface ColorPickerProps {
  readonly value: ProjectColor;
  readonly onChange: (color: ProjectColor) => void;
  /** Labels are dots, projects are squares. */
  readonly round?: boolean;
}

const swatch = "relative grid size-8 place-items-center rounded-md hover:bg-hover has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:size-11";

const hexOf = (color: NamedColor) => getComputedStyle(document.documentElement).getPropertyValue(`--${color}`).trim();

export const ColorPicker = ({ value, onChange, round = false }: ColorPickerProps) => {
  // Stays there after you try one of the others.
  const [custom, setCustom] = useState<CustomColor | null>(isCustom(value) ? value : null);
  const shape = `size-3.5 ${round ? "rounded-full" : "rounded-[4px]"}`;
  return (
    <fieldset>
      <legend className="mb-1.5 font-medium">Colour</legend>
      <div className="-ml-1.5 flex flex-wrap">
        {colors.map((color) => (
          <label key={color} className={cn(swatch, "has-checked:bg-selected")}>
            <input type="radio" name="color" className="sr-only" aria-label={color} checked={color === value} onChange={() => onChange(color)} />
            <span className={shape} style={{ background: colorOf(color) }} />
          </label>
        ))}
        <label className={cn(swatch, isCustom(value) && "bg-selected")} title="Custom colour">
          {/* The system's own picker opens next to it, so it's as big as the button. */}
          <input
            type="color"
            className="absolute inset-0 size-full opacity-0"
            aria-label="Custom colour"
            value={isCustom(value) ? value : (custom ?? hexOf(value))}
            onClick={() => custom !== null && onChange(custom)}
            onChange={(event) => {
              const color = event.target.value as CustomColor;
              // Closing the picker with Escape gives back the colour it started with.
              const named = colors.find((item) => hexOf(item) === color);
              setCustom(named === undefined ? color : null);
              onChange(named ?? color);
            }}
          />
          {custom === null ? <Plus aria-hidden className="size-3.5 text-fg-3" /> : <span className={shape} style={{ background: colorOf(custom) }} />}
        </label>
      </div>
    </fieldset>
  );
};

interface FolderFieldProps {
  readonly value: string;
  readonly onChange: (path: string) => void;
  /** The name of another computer, if it's not about this one. */
  readonly machine?: string | undefined;
}

/** Asks for the project's folder on a computer. The desktop app can show a folder window for its own. */
export const FolderField = ({ value, onChange, machine }: FolderFieldProps) => (
  <div>
    <label className="font-medium" htmlFor="folder">Code folder on {machine ?? "this computer"}</label>
    <div className="mt-1.5 flex gap-2">
      <Input id="folder" value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} placeholder={desktop?.platform === "win32" ? "C:\\Code\\my-project" : "/home/you/Code/my-project"} />
      {desktop !== undefined && machine === undefined && (
        <Button
          variant="outline"
          className="h-8"
          onClick={() =>
            void desktop?.chooseFolder().then((path) => {
              if (path !== null) onChange(path);
            })
          }
        >
          Choose
        </Button>
      )}
    </div>
    {machine !== undefined && <p className="mt-1 text-xs text-pretty text-fg-3">Write the whole path. Nobody checks from here whether it’s there.</p>}
  </div>
);

const isWholePath = (path: string): boolean => /^(\/|\\\\|[a-z]:[\\/])/i.test(path);

/** Finds out about a folder, or says what's wrong with it. Only the computer that it's on can look. */
export const checkFolder = async (deviceId: string, path: string): Promise<{ readonly repoUrl: string | null } | undefined> => {
  if (path === "") return { repoUrl: null };
  if (deviceId !== serverInfo()?.deviceId) {
    if (isWholePath(path)) return { repoUrl: null };
    sayProblem("Write the whole path, such as /home/you/Code/my-project.");
    return undefined;
  }
  const check = await hub.call((rpc) => rpc.CheckFolder({ path }));
  if (check.exists) return check;
  sayProblem(`There's no folder at ${path}.`);
  return undefined;
};

/** Saves a folder after checking it, and fills in the repository's address. */
export const saveFolder = async (projectId: string, deviceId: string, path: string): Promise<boolean> => {
  const check = await checkFolder(deviceId, path);
  if (check === undefined) return false;
  hub.act(Rules.chooseFolder(projectId, deviceId, path, Date.now()));
  if (check.repoUrl !== null && hub.store.state.project.get(projectId)?.repoUrl === "") {
    hub.act(Rules.editProject(projectId, { repoUrl: check.repoUrl }));
  }
  return true;
};

export const asUrl = (text: string): string => {
  const trimmed = text.trim();
  return trimmed === "" || /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
};

export const ProjectSettings = ({ project, onClose }: { readonly project: ProjectRec; readonly onClose: () => void }) => {
  const state = useHubState();
  const server = useServer();
  const deviceId = server?.deviceId ?? null;
  const saved = state.checkout.get(`${project.id}:${deviceId}`)?.path ?? "";
  const [name, setName] = useState(project.name);
  const [color, setColor] = useState(project.color);
  const [repoUrl, setRepoUrl] = useState(project.repoUrl);
  const [siteUrl, setSiteUrl] = useState(project.siteUrl);
  const [asks, setAsks] = useState(project.asksForPullRequest);
  const [folder, setFolder] = useState(saved);
  const [profileIds, setProfileIds] = useState(project.profileIds);
  const [usual, setUsual] = useState(project.usualDeviceId);
  const machines = Rules.devicesFor(state, project.id).flatMap((id) => state.device.get(id) ?? []);

  const standard = state.device.get(Rules.settingsOf(state).defaultDeviceId ?? "");

  const submit = async () => {
    const urls = { repoUrl: asUrl(repoUrl), siteUrl: asUrl(siteUrl) };
    if (Object.values(urls).some((url) => url !== "" && (!URL.canParse(url) || /\s/.test(url)))) return sayProblem("One of the links isn't a web address.");
    hub.act(Rules.editProject(project.id, { name: name.trim() || project.name, color, ...urls, asksForPullRequest: asks, usualDeviceId: usual, profileIds }), `Changed ${project.name}`);
    if (deviceId !== null && folder.trim() !== saved && !(await saveFolder(project.id, deviceId, folder.trim()))) return;
    onClose();
  };

  return (
    <Modal onClose={onClose} title="Project settings">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit().catch(sayProblem);
        }}
      >
        <Field label="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <ColorPicker value={color} onChange={setColor} />
        <ProfilePicks value={profileIds} onChange={setProfileIds} />
        {deviceId !== null && <FolderField value={folder} onChange={setFolder} />}
        <Field label="Repository" value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} inputMode="url" placeholder="https://github.com/you/project" />
        <Field label="Website" value={siteUrl} onChange={(event) => setSiteUrl(event.target.value)} inputMode="url" />
        <Toggle checked={asks} onChange={setAsks} label="Ask T3 Code for a pull request" hint="Adds “open a pull request” to the first message." />
        {(machines.length > 1 || usual !== null) && (
          <label className="block">
            <span className="font-medium">Usual machine for T3 Code</span>
            <Select value={usual ?? ""} onChange={(event) => setUsual(event.target.value === "" ? null : event.target.value)} className="mt-1.5 w-full">
              <option value="">{standard === undefined ? "The one I’m at" : `Your default, ${standard.name}`}</option>
              {machines.map(({ id, name: machine }) => <option key={id} value={id}>{machine}</option>)}
            </Select>
            <span className="mt-1 block text-xs text-pretty text-fg-3">When it’s off, another one that’s on takes its place.</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </Modal>
  );
};
