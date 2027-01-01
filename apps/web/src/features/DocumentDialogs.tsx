import { documentsOf, pagesInside, pathTo, titleOf } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import type { HubState } from "@hub/domain/state";
import { visibleProjects } from "@hub/domain/views";
import { Check, FileText, FileX, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Field, Modal } from "~/components/form.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "~/components/ui/command.tsx";

import { setDocuments } from "../actions.ts";
import { hub, useHubState } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { sayDone, sayProblem } from "../ui/toast.ts";
import { asUrl } from "./ProjectSettings.tsx";

interface Pick {
  readonly id: string;
  readonly title: string;
  readonly hint?: string | undefined;
  readonly icon: ReactNode;
  /** Already chosen. Picking it again takes it off. */
  readonly on?: boolean;
  readonly run: () => void;
}

interface PickDialogProps {
  readonly title: string;
  readonly placeholder: string;
  readonly picks: ReadonlyArray<Pick>;
  /** Makes a new one with what you typed as its name. */
  readonly create?: { readonly title: string; readonly run: (name: string) => void };
  readonly onClose: () => void;
}

/** Type a few letters and choose. */
export const PickDialog = ({ title, placeholder, picks, create, onClose }: PickDialogProps) => {
  const [query, setQuery] = useState("");
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "");
  const found = picks.filter((pick) => terms.every((term) => `${pick.title} ${pick.hint ?? ""}`.toLowerCase().includes(term)));
  const name = query.trim();
  const isNew = create !== undefined && !picks.some((pick) => pick.title.toLowerCase() === name.toLowerCase());
  return (
    <CommandDialog open onOpenChange={(open) => !open && onClose()} title={title} description={placeholder}>
      <Command filter={false} query={query} onQueryChange={setQuery} autoHighlight>
        <CommandInput aria-label={title} placeholder={placeholder} />
        <CommandEmpty>Nothing matches “{query}”</CommandEmpty>
        <CommandList>
          {found.slice(0, 50).map((pick) => (
            <CommandItem key={pick.id} value={pick.id} label={pick.title} onSelect={() => { onClose(); pick.run(); }}>
              <span className="grid size-4 shrink-0 place-items-center text-fg-3 [&>svg]:size-4">{pick.icon}</span>
              <span className="min-w-0 flex-1 truncate">{pick.title}</span>
              {pick.hint !== undefined && <span className="max-w-48 shrink-0 truncate text-xs text-fg-3">{pick.hint}</span>}
              {pick.on === true && <Check aria-label="Chosen" className="size-3.5! shrink-0 text-fg-2" />}
            </CommandItem>
          ))}
          {isNew && (
            <CommandItem value="new" label={create.title} onSelect={() => { onClose(); create.run(name); }}>
              <span className="grid size-4 shrink-0 place-items-center text-fg-3"><Plus className="size-3.5!" /></span>
              <span className="min-w-0 flex-1 truncate">{create.title}{name !== "" && <span className="text-fg-3"> “{name}”</span>}</span>
            </CommandItem>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
};

/** Every document as something to choose, with where it is. */
const documentPicks = (state: HubState, run: (noteId: string) => void, except: ReadonlySet<string>): ReadonlyArray<Pick> => {
  return [...documentsOf(state).byId.values()]
    .filter(({ note }) => !except.has(note.id))
    .sort((a, b) => b.editedAt - a.editedAt)
    .map(({ note }) => {
      const place = [state.project.get(note.projectId ?? "")?.name, ...pathTo(state, note).map(titleOf)].filter((name) => name !== undefined);
      return { id: note.id, title: titleOf(note), hint: place.length === 0 ? undefined : place.join(" / "), icon: <FileText />, run: () => run(note.id) };
    });
};

export const MoveDocumentDialog = ({ noteId, onClose }: { readonly noteId: string; readonly onClose: () => void }) => {
  const projectId = useHubState().note.get(noteId)?.projectId;
  const state = useShownState(projectId);
  const note = state.note.get(noteId);
  const move = (to: Parameters<typeof Rules.moveNote>[2], name: string) => {
    if (note === undefined) return;
    hub.act(Rules.moveNote(hub.store.state, noteId, to), `Moved ${titleOf(note)}`);
    sayDone(`Moved to ${name}`);
  };
  const own = new Set([noteId, ...pagesInside(state, noteId).map((page) => page.id)]);
  const documents = documentPicks(state, (parentId) => move({ parentId }, titleOf(state.note.get(parentId) ?? { title: "" })), own);
  const picks: ReadonlyArray<Pick> = [
    { id: "none", title: "No project", icon: <FileX />, run: () => move({ projectId: null }, "Documents") },
    ...visibleProjects(state)
      .filter((project) => project.status !== "dropped")
      .map((project) => ({ id: `project:${project.id}`, title: project.name, hint: "Project", icon: <ProjectMark color={project.color} />, run: () => move({ projectId: project.id }, project.name) })),
    ...documents,
  ];
  return <PickDialog title="Move document" placeholder="Move into a project or another document…" picks={picks} onClose={onClose} />;
};

export const AddDocumentDialog = ({ taskId, onClose }: { readonly taskId: string; readonly onClose: () => void }) => {
  const projectId = useHubState().task.get(taskId)?.projectId;
  const state = useShownState(projectId);
  const task = state.task.get(taskId);
  const picks = documentPicks(state, (id) => task !== undefined && setDocuments(task, [...task.documentIds, id]), new Set([...(task?.documentIds ?? []), task?.noteId ?? ""]));
  return <PickDialog title="Add a document to the task" placeholder="Find a document…" picks={picks} onClose={onClose} />;
};

export const LinkDialog = ({ projectId, linkId, onClose }: { readonly projectId: string; readonly linkId?: string; readonly onClose: () => void }) => {
  const state = useHubState();
  const link = linkId === undefined ? undefined : state.link.get(linkId);
  return (
    <Modal onClose={onClose} title={link === undefined ? "Add a link" : "Edit link"}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const url = asUrl(String(form.get("url") ?? ""));
          const title = String(form.get("title") ?? "").trim();
          if (!URL.canParse(url) || /\s/.test(url)) return sayProblem("That isn't a web address.");
          if (link === undefined) hub.act(Rules.createLink(state, projectId, { url, title }, Date.now()), "Added a link");
          else hub.act(Rules.editLink(link.id, { url, title }), "Changed a link");
          onClose();
        }}
      >
        <Field label="Address" name="url" required defaultValue={link?.url ?? ""} inputMode="url" placeholder="https://" />
        <Field label="Name" name="title" defaultValue={link?.title ?? ""} maxLength={200} hint="Leave it empty to show the address." />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit">{link === undefined ? "Add" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
};
