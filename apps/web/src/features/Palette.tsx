import { shortIdOf } from "@hub/domain/numbers";
import { profilesOf } from "@hub/domain/profiles";
import { bigOf, type Status } from "@hub/domain/tasks";
import { search, visibleProjects, type SearchResult } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Box, Code, FileText, Inbox, CircleDot, Keyboard, Layers, Moon, Play, Plus, Send, Settings, SquarePen, Trash2, Undo2, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { placeNames } from "~/components/status-icon.tsx";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "~/components/ui/command.tsx";

import { carryOn, dialog, drop, newDocument, openProjectFolder, openPrompt, resume } from "../actions.ts";
import { useHubState, useServer } from "../hub.ts";
import { useProfile, useShownState } from "../profile.ts";
import { currentId } from "../ui/cursor.ts";
import { useKeys, type KeyId } from "../ui/keys.ts";
import { makeCell } from "../ui/store.ts";
import { undoLast } from "../ui/toast.ts";
import { useShowProfile } from "./Profiles.tsx";
import { TaskIcon } from "./TaskIcon.tsx";
import { useTaskActions } from "./TaskMenu.tsx";
import { useOpenTask } from "./TaskRow.tsx";

/** Open while there's something in it: the task it was opened on, if any. */
const palette = makeCell<{ readonly taskId: string | undefined } | null>(null);
export const openPalette = (): void =>
  palette.set({ taskId: currentId() ?? document.querySelector<HTMLElement>("[data-pick][aria-current=true]")?.dataset["pick"] });

interface Entry {
  readonly id: string;
  readonly title: string;
  readonly hint?: ReactNode;
  readonly icon: ReactNode;
  readonly run: () => void;
}

const useCommands = (): ReadonlyArray<Entry> => {
  const state = useShownState();
  const profile = useProfile();
  const showProfile = useShowProfile();
  const server = useServer();
  const navigate = useNavigate();
  return useMemo(() => {
    const command = (title: string, icon: ReactNode, run: () => void, key?: KeyId): Entry => ({
      id: `command:${title}`,
      title,
      icon,
      run,
      ...(key === undefined ? {} : { hint: <KeyHint of={key} /> }),
    });
    return [
      command("Add something", <SquarePen />, () => dialog.set({ type: "capture" }), "capture"),
      ...(server?.kind === "device" ? [command("Quick prompt to T3 Code", <Send />, openPrompt, "prompt")] : []),
      command("New project", <Plus />, () => dialog.set({ type: "new-project" })),
      command("Go to Today", <CircleDot />, () => void navigate({ to: "/" }), "goToday"),
      command("Go to Inbox", <Inbox />, () => void navigate({ to: "/inbox" }), "goInbox"),
      command("New document", <FileText />, () => void navigate({ to: "/documents/$noteId", params: { noteId: newDocument(null) } })),
      command("Go to Projects", <Box />, () => void navigate({ to: "/projects" }), "goProjects"),
      command("Go to Documents", <FileText />, () => void navigate({ to: "/documents" }), "goDocuments"),
      command("Settings", <Settings />, () => void navigate({ to: "/settings" }), "goSettings"),
      command("Bin", <Trash2 />, () => void navigate({ to: "/bin" })),
      command("Undo", <Undo2 />, undoLast, "undo"),
      command("Keyboard", <Keyboard />, () => dialog.set({ type: "keys" }), "help"),
      ...(profile === undefined ? [] : [command("Show all projects", <Layers />, () => showProfile(null), "goProfile")]),
      ...profilesOf(state).filter(({ id }) => id !== profile?.id).map(({ id, name }) => command(`Show profile ${name}`, <Layers />, () => showProfile(id))),
      ...(profile === undefined ? [] : [command(`Edit profile ${profile.name}`, <Layers />, () => dialog.set({ type: "profile", profileId: profile.id }))]),
      command("New profile", <Layers />, () => dialog.set({ type: "profile" })),
      ...visibleProjects(state).flatMap((project) => [
        ...(project.status === "dropped"
          ? []
          : [
              command(`Carry on ${project.name}`, <Play />, () => carryOn(project)),
              ...(server?.kind === "device" ? [command(`Open code ${project.name}`, <Code />, () => openProjectFolder(project))] : []),
              command(`New document in ${project.name}`, <FileText />, () => void navigate({ to: "/documents/$noteId", params: { noteId: newDocument(project.id) } })),
              command(`Drop ${project.name}`, <X />, () => drop(project)),
            ]),
        project.status === "active"
          ? command(`Pause ${project.name}`, <Moon />, () => dialog.set({ type: "pause", projectId: project.id }))
          : command(`Start again ${project.name}`, <Play />, () => resume(project)),
      ]),
    ];
  }, [state, profile, showProfile, navigate, server]);
};

const PaletteContent = () => {
  const state = useHubState();
  const shown = useShownState();
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const commands = useCommands();
  const actionsFor = useTaskActions();
  const task = state.task.get(palette.use()?.taskId ?? "");
  const [query, setQuery] = useState("");
  // The list only knows the arrow keys.
  const press = (key: "ArrowDown" | "ArrowUp") => () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  useKeys([
    ["resultDown", press("ArrowDown")],
    ["resultUp", press("ArrowUp")],
    ["search", () => palette.set(null)],
  ]);

  const groups = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "");
    const onTask =
      task === undefined || task.deletedAt !== null
        ? []
        : actionsFor(task).map(({ title, icon, run, shortcut }): Entry => ({ id: `task:${title}`, title, icon, run, hint: shortcut !== undefined && <KeyHint of={shortcut} /> }));
    if (terms.length === 0) {
      return [...(onTask.length === 0 ? [] : [{ heading: task?.title ?? "", entries: onTask }]), { heading: "Commands", entries: commands.slice(0, 12) }];
    }
    const matching = [...onTask, ...commands].filter((item) => terms.every((term) => item.title.toLowerCase().includes(term)));
    const open = (result: SearchResult) => {
      if (result.kind === "task") openTask(result.id);
      else if (result.kind === "project") void navigate({ to: "/projects/$projectId", params: { projectId: result.id } });
      else void navigate({ to: "/documents/$noteId", params: { noteId: result.id } });
    };
    const matches = search(shown, query).map((result): Entry => {
      const project = state.project.get(result.projectId ?? "");
      const place = result.place as Status;
      const found = result.kind === "task" ? state.task.get(result.id) : undefined;
      const big = found === undefined ? undefined : bigOf(state, found);
      const where = big?.title ?? project?.name ?? placeNames[place];
      const shortId = found === undefined ? undefined : shortIdOf(state, found);
      return {
        id: `${result.kind}:${result.id}`,
        title: result.title,
        hint: result.kind === "project" ? "Project" : result.kind === "note" ? (project?.name ?? "Document") : (shortId === undefined ? where : `${shortId} · ${where}`),
        icon: found !== undefined ? <TaskIcon task={found} /> : result.kind === "note" ? <FileText /> : <ProjectMark color={project?.color} />,
        run: () => open(result),
      };
    });
    // Starting with a command's word, as in "pause cave", means the command.
    const isCommand = matching.some((item) => item.title.toLowerCase().startsWith(terms[0] ?? ""));
    const results = { heading: "Results", entries: matches };
    return (isCommand ? [{ heading: "Commands", entries: matching.slice(0, 6) }, results] : [results, { heading: "Commands", entries: matching.slice(0, 4) }]).filter(
      (group) => group.entries.length > 0,
    );
  }, [query, commands, state, shown, navigate, openTask, actionsFor, task]);

  return (
    // Our own search already ranks across names, details and documents, so the list keeps its order.
    <Command filter={false} query={query} onQueryChange={setQuery} autoHighlight>
      <CommandInput aria-label="Search or run a command" placeholder="Search or run a command…" />
      <CommandEmpty>Nothing matches “{query}”</CommandEmpty>
      <CommandList>
        {groups.map((group) => (
          <CommandGroup key={group.heading} heading={group.heading}>
            {group.entries.map((entry) => (
              <CommandItem
                key={entry.id}
                value={entry.id}
                label={entry.title}
                onSelect={() => {
                  palette.set(null);
                  entry.run();
                }}
              >
                <span className="grid size-4 shrink-0 place-items-center text-fg-3">{entry.icon}</span>
                <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                <span className="flex shrink-0 gap-1 text-xs text-fg-3">{entry.hint}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
};

export const Palette = () => (
  <CommandDialog open={palette.use() !== null} onOpenChange={(open) => !open && palette.set(null)} title="Search" description="Find a task, document or project, or run a command">
    <PaletteContent />
  </CommandDialog>
);
