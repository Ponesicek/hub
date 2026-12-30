import type { ProjectColor } from "@hub/contracts/model";
import * as Rules from "@hub/domain/rules";
import type { ProjectRec } from "@hub/domain/views";
import { useState } from "react";

import { desktop } from "../desktop.ts";
import { hub, useHubState, useServer } from "../hub.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { colorOf, colors } from "../ui/Ribbon.tsx";
import { Switch } from "../ui/Switch.tsx";
import { sayProblem } from "../ui/Toast.tsx";

export const ColorPicker = ({ value, onChange }: { readonly value: ProjectColor; readonly onChange: (color: ProjectColor) => void }) => (
  <fieldset className="flex gap-1">
    <legend className="mb-1 font-semibold">Colour</legend>
    {colors.map((color) => (
      <label key={color} className="grid size-11 cursor-pointer place-items-center rounded-xl has-checked:bg-hover has-focus-visible:outline-2 has-focus-visible:outline-focus">
        <input type="radio" name="color" className="sr-only" aria-label={color} checked={color === value} onChange={() => onChange(color)} />
        <span className={`w-2.5 rounded-full transition-[height] ${color === value ? "h-8" : "h-5"}`} style={{ background: colorOf(color) }} />
      </label>
    ))}
  </fieldset>
);

/** Asks for the project's folder on this computer. The desktop app can show a folder window. */
export const FolderField = ({ value, onChange }: { readonly value: string; readonly onChange: (path: string) => void }) => (
  <div>
    <label className="font-semibold" htmlFor="folder">Code folder on this computer</label>
    <div className="mt-1 flex gap-2">
      <input id="folder" value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} placeholder={desktop?.platform === "win32" ? "C:\\Code\\my-project" : "/home/you/Code/my-project"} className="field" />
      {desktop !== undefined && (
        <Button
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
  </div>
);

/** Saves a folder after checking it, and fills in the repository's address. */
export const saveFolder = async (projectId: string, deviceId: string, path: string): Promise<boolean> => {
  const check = path === "" ? undefined : await hub.call((rpc) => rpc.CheckFolder({ path }));
  if (check?.exists === false) {
    sayProblem(`There's no folder at ${path}.`);
    return false;
  }
  hub.act(Rules.chooseFolder(projectId, deviceId, path, Date.now()));
  if (check?.repoUrl != null && hub.store.state.project.get(projectId)?.repoUrl === "") {
    hub.act(Rules.editProject(projectId, { repoUrl: check.repoUrl }));
  }
  return true;
};

const asUrl = (text: string): string => {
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

  const submit = async () => {
    const urls = { repoUrl: asUrl(repoUrl), siteUrl: asUrl(siteUrl) };
    if (Object.values(urls).some((url) => url !== "" && (!URL.canParse(url) || /\s/.test(url)))) return sayProblem("One of the links isn't a web address.");
    hub.act(Rules.editProject(project.id, { name: name.trim() || project.name, color, ...urls, asksForPullRequest: asks }), `Changed ${project.name}`);
    if (deviceId !== null && folder.trim() !== saved && !(await saveFolder(project.id, deviceId, folder.trim()))) return;
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title="Project settings">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit().catch(sayProblem);
        }}
      >
        <label className="font-semibold">Name<input value={name} onChange={(event) => setName(event.target.value)} className="field mt-1 font-normal" /></label>
        <ColorPicker value={color} onChange={setColor} />
        {deviceId !== null && <FolderField value={folder} onChange={setFolder} />}
        <label className="font-semibold">Repository<input value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} inputMode="url" placeholder="https://github.com/you/project" className="field mt-1 font-normal" /></label>
        <label className="font-semibold">Website<input value={siteUrl} onChange={(event) => setSiteUrl(event.target.value)} inputMode="url" className="field mt-1 font-normal" /></label>
        <Switch checked={asks} onChange={setAsks} hint="Adds “open a pull request” to the first message.">Ask T3 Code for a pull request</Switch>
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={onClose}>Cancel</Button>
          <Button type="submit" look="strong">Save</Button>
        </div>
      </form>
    </Dialog>
  );
};
