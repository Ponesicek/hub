import type { Place } from "@hub/contracts/model";
import { search, visibleProjects, type SearchResult } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Box, Code, FileText, Inbox, CircleDot, Keyboard, Moon, Play, Plus, Settings, SquarePen, Trash2, Undo2, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { placeNames, StatusIcon } from "~/components/status-icon.tsx";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "~/components/ui/command.tsx";

import { carryOn, dialog, drop, openProjectFolder, resume } from "../actions.ts";
import { useHubState, useServer } from "../hub.ts";
import { useKeys, type KeyId } from "../ui/keys.ts";
import { makeCell } from "../ui/store.ts";
import { undoLast } from "../ui/toast.ts";
import { useOpenTask } from "./TaskRow.tsx";

export const palette = makeCell(false);

interface Entry {
  readonly id: string;
  readonly title: string;
  readonly hint?: ReactNode;
  readonly icon: ReactNode;
  readonly run: () => void;
}

const useCommands = (): ReadonlyArray<Entry> => {
  const state = useHubState();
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
      command("New project", <Plus />, () => dialog.set({ type: "new-project" })),
      command("Go to Today", <CircleDot />, () => void navigate({ to: "/" }), "goToday"),
      command("Go to Inbox", <Inbox />, () => void navigate({ to: "/inbox" }), "goInbox"),
      command("Go to Projects", <Box />, () => void navigate({ to: "/projects" }), "goProjects"),
      command("Settings", <Settings />, () => void navigate({ to: "/settings" }), "goSettings"),
      command("Bin", <Trash2 />, () => void navigate({ to: "/bin" })),
      command("Undo", <Undo2 />, undoLast, "undo"),
      command("Keyboard", <Keyboard />, () => dialog.set({ type: "keys" }), "help"),
      ...visibleProjects(state).flatMap((project) => [
        ...(project.status === "dropped"
          ? []
          : [
              command(`Carry on ${project.name}`, <Play />, () => carryOn(project)),
              ...(server?.kind === "device" ? [command(`Open code ${project.name}`, <Code />, () => openProjectFolder(project))] : []),
              command(`Drop ${project.name}`, <X />, () => drop(project)),
            ]),
        project.status === "active"
          ? command(`Pause ${project.name}`, <Moon />, () => dialog.set({ type: "pause", projectId: project.id }))
          : command(`Start again ${project.name}`, <Play />, () => resume(project)),
      ]),
    ];
  }, [state, navigate, server]);
};

const PaletteContent = () => {
  const state = useHubState();
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const commands = useCommands();
  const [query, setQuery] = useState("");
  // The list only knows the arrow keys.
  const press = (key: "ArrowDown" | "ArrowUp") => () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  useKeys([
    ["resultDown", press("ArrowDown")],
    ["resultUp", press("ArrowUp")],
    ["search", () => palette.set(false)],
  ]);

  const groups = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "");
    if (terms.length === 0) return [{ heading: "Commands", entries: commands.slice(0, 9) }];
    const matching = commands.filter((item) => terms.every((term) => item.title.toLowerCase().includes(term)));
    const open = (result: SearchResult) => {
      if (result.kind === "task") openTask(result.id);
      else if (result.kind === "project") void navigate({ to: "/projects/$projectId", params: { projectId: result.id } });
      else void navigate({ to: "/projects/$projectId/notes/$noteId", params: { projectId: result.projectId ?? "", noteId: result.id } });
    };
    const found = search(state, query).map((result): Entry => {
      const project = state.project.get(result.projectId ?? "");
      const place = result.place as Place;
      return {
        id: `${result.kind}:${result.id}`,
        title: result.title,
        hint: result.kind === "project" ? "Project" : result.kind === "note" ? project?.name : (project?.name ?? placeNames[place]),
        icon: result.kind === "task" ? <StatusIcon place={place} className="m-px" /> : result.kind === "note" ? <FileText /> : <ProjectMark color={project?.color} />,
        run: () => open(result),
      };
    });
    // Starting with a command's word, as in "pause cave", means the command.
    const isCommand = matching.some((item) => item.title.toLowerCase().startsWith(terms[0] ?? ""));
    const results = { heading: "Results", entries: found };
    return (isCommand ? [{ heading: "Commands", entries: matching.slice(0, 6) }, results] : [results, { heading: "Commands", entries: matching.slice(0, 4) }]).filter(
      (group) => group.entries.length > 0,
    );
  }, [query, commands, state, navigate, openTask]);

  return (
    // Our own search already ranks across names, details and notes, so the list keeps its order.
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
                  palette.set(false);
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
  <CommandDialog open={palette.use()} onOpenChange={(open) => palette.set(open)} title="Search" description="Find a task, note or project, or run a command">
    <PaletteContent />
  </CommandDialog>
);
