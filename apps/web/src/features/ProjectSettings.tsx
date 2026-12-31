import type { ProjectColor } from "@hub/contracts/model";
import * as Rules from "@hub/domain/rules";
import type { ProjectRec } from "@hub/domain/views";
import { useState } from "react";

import { Field, Modal, Toggle } from "~/components/form.tsx";
import { colorOf, colors } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Input } from "~/components/ui/input.tsx";

import { desktop } from "../desktop.ts";
import { hub, useHubState, useServer } from "../hub.ts";
import { sayProblem } from "../ui/toast.ts";

export const ColorPicker = ({ value, onChange, round = false }: { readonly value: ProjectColor; readonly onChange: (color: ProjectColor) => void; /** Labels are dots, projects are squares. */ readonly round?: boolean }) => (
  <fieldset>
    <legend className="mb-1.5 font-medium">Colour</legend>
    <div className="-ml-1.5 flex">
      {colors.map((color) => (
        <label key={color} className="grid size-8 place-items-center rounded-md hover:bg-hover has-checked:bg-selected has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:size-11">
          <input type="radio" name="color" className="sr-only" aria-label={color} checked={color === value} onChange={() => onChange(color)} />
          <span className={`size-3.5 ${round ? "rounded-full" : "rounded-[4px]"}`} style={{ background: colorOf(color) }} />
        </label>
      ))}
    </div>
  </fieldset>
);

/** Asks for the project's folder on this computer. The desktop app can show a folder window. */
export const FolderField = ({ value, onChange }: { readonly value: string; readonly onChange: (path: string) => void }) => (
  <div>
    <label className="font-medium" htmlFor="folder">Code folder on this computer</label>
    <div className="mt-1.5 flex gap-2">
      <Input id="folder" value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} placeholder={desktop?.platform === "win32" ? "C:\\Code\\my-project" : "/home/you/Code/my-project"} />
      {desktop !== undefined && (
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

  const submit = async () => {
    const urls = { repoUrl: asUrl(repoUrl), siteUrl: asUrl(siteUrl) };
    if (Object.values(urls).some((url) => url !== "" && (!URL.canParse(url) || /\s/.test(url)))) return sayProblem("One of the links isn't a web address.");
    hub.act(Rules.editProject(project.id, { name: name.trim() || project.name, color, ...urls, asksForPullRequest: asks }), `Changed ${project.name}`);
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
        {deviceId !== null && <FolderField value={folder} onChange={setFolder} />}
        <Field label="Repository" value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} inputMode="url" placeholder="https://github.com/you/project" />
        <Field label="Website" value={siteUrl} onChange={(event) => setSiteUrl(event.target.value)} inputMode="url" />
        <Toggle checked={asks} onChange={setAsks} label="Ask T3 Code for a pull request" hint="Adds “open a pull request” to the first message." />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </Modal>
  );
};
