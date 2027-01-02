import type { Rec } from "@hub/domain/state";
import { newId } from "@hub/domain/ids";
import * as Rules from "@hub/domain/rules";
import { freeColor, visibleProjects } from "@hub/domain/views";
import { useState } from "react";

import { Field, Modal, Select } from "~/components/form.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";

import { hub, useHubState, useServer } from "../hub.ts";
import { currentProfileIds } from "../profile.ts";
import { sayDone, sayProblem } from "../ui/toast.ts";
import { checkFolder, FolderField } from "./ProjectSettings.tsx";

/** Which projects a computer has, and adding one. Works from every device, so a server needs no screen. */
export const MachineProjects = ({ device, onClose }: { readonly device: Rec<"device">; readonly onClose: () => void }) => {
  const state = useHubState();
  const isThis = useServer()?.deviceId === device.id;
  const [projectId, setProjectId] = useState("");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const projects = visibleProjects(state);
  const folderOf = (id: string) => state.checkout.get(`${id}:${device.id}`)?.path ?? "";
  const there = projects.filter(({ id }) => folderOf(id) !== "");
  const others = projects.filter(({ id, status }) => folderOf(id) === "" && status !== "dropped");
  const nameFromFolder = folder.trim().split(/[\\/]/).findLast((part) => part !== "") ?? "";

  const add = async () => {
    const path = folder.trim();
    if (path === "") return;
    const found = await checkFolder(device.id, path);
    if (found === undefined) return;
    const now = Date.now();
    const old = state.project.get(projectId);
    const id = old?.id ?? newId();
    const title = old?.name ?? (name.trim() || nameFromFolder);
    const repoUrl = found.repoUrl ?? "";
    hub.act(
      [
        ...(old === undefined ? Rules.createProject(state, { name: title, color: freeColor(projects), repoUrl, profileIds: currentProfileIds() }, now, id) : []),
        ...(old?.repoUrl === "" && repoUrl !== "" ? Rules.editProject(id, { repoUrl }) : []),
        ...Rules.chooseFolder(id, device.id, path, now),
      ],
      `Added ${title} to ${device.name}`,
    );
    sayDone(`${device.name} has ${title}`);
    setProjectId("");
    setName("");
    setFolder("");
  };

  return (
    <Modal onClose={onClose} title={`Projects on ${device.name}`}>
      {there.length === 0 ? (
        <p className="text-pretty text-fg-3">None yet. T3 Code works there on the projects whose folder you add.</p>
      ) : (
        <ul className="max-h-60 overflow-y-auto">
          {there.map((project) => (
            <li key={project.id} className="flex min-h-10 items-center gap-2.5">
              <ProjectMark color={project.color} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{project.name}</span>
                <span className="block truncate text-xs text-fg-3">{folderOf(project.id)}</span>
              </span>
              <Button size="sm" variant="ghost" aria-label={`Take ${project.name} off ${device.name}`} onClick={() => hub.act(Rules.chooseFolder(project.id, device.id, "", Date.now()), `Took ${project.name} off ${device.name}`)}>Take off</Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-4 border-t pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          add().catch(sayProblem);
        }}
      >
        <label className="block">
          <span className="font-medium">Project</span>
          <Select className="mt-1.5 w-full" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">A new project</option>
            {others.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
        </label>
        <FolderField value={folder} onChange={setFolder} machine={isThis ? undefined : device.name} />
        {projectId === "" && <Field label="Name" value={name} maxLength={200} placeholder={nameFromFolder || "The folder’s name"} onChange={(event) => setName(event.target.value)} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit">Add</Button>
        </div>
      </form>
    </Modal>
  );
};
