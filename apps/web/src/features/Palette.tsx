import { Dialog as Base } from "@base-ui/react/dialog";
import { search, visibleProjects, type SearchResult } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, CircleCheck, Folder, NotebookText, Search } from "lucide-react";
import { useMemo, useState } from "react";

import { carryOn, dialog, drop, openProjectFolder, resume } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { makeCell } from "../ui/store.ts";
import { undoLast } from "../ui/Toast.tsx";
import { useOpenTask } from "./TaskRow.tsx";

export const palette = makeCell(false);

interface Entry {
  readonly id: string;
  readonly title: string;
  readonly hint: string;
  readonly icon: typeof Search;
  readonly run: () => void;
}

const icons = { task: CircleCheck, note: NotebookText, project: Folder } as const;
const placeNames: Record<string, string> = { inbox: "Inbox", next: "Next", today: "Today", t3: "In T3 Code", done: "Done", note: "Note", active: "Project", paused: "Paused project", dropped: "Dropped project" };

const useCommands = (): ReadonlyArray<Entry> => {
  const state = useHubState();
  const navigate = useNavigate();
  return useMemo(() => {
    const command = (title: string, run: () => void, hint = "") => ({ id: `command:${title}`, title, hint, icon: ArrowRight, run });
    return [
      command("Add something", () => dialog.set({ type: "capture" }), "Ctrl Shift Space"),
      command("New project", () => dialog.set({ type: "new-project" })),
      command("Go to Today", () => void navigate({ to: "/" })),
      command("Go to Inbox", () => void navigate({ to: "/inbox" })),
      command("Go to Projects", () => void navigate({ to: "/projects" })),
      command("Settings", () => void navigate({ to: "/settings" })),
      command("Bin", () => void navigate({ to: "/bin" })),
      command("Undo", undoLast, "Ctrl Z"),
      ...visibleProjects(state).flatMap((project) => [
        ...(project.status === "dropped" ? [] : [command(`Carry on ${project.name}`, () => carryOn(project)), command(`Open code ${project.name}`, () => openProjectFolder(project)), command(`Drop ${project.name}`, () => drop(project))]),
        project.status === "active" ? command(`Pause ${project.name}`, () => dialog.set({ type: "pause", projectId: project.id })) : command(`Start again ${project.name}`, () => resume(project)),
      ]),
    ];
  }, [state, navigate]);
};

const PaletteContent = () => {
  const state = useHubState();
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const commands = useCommands();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  // Not deferred: Enter must always act on what is typed, however fast.
  const query = text;

  const entries = useMemo<ReadonlyArray<Entry>>(() => {
    const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "");
    const matching = commands.filter((item) => terms.every((term) => item.title.toLowerCase().includes(term)));
    if (terms.length === 0) return commands.slice(0, 8);
    const open = (result: SearchResult) => {
      if (result.kind === "task") openTask(result.id);
      else if (result.kind === "project") void navigate({ to: "/projects/$projectId", params: { projectId: result.id } });
      else void navigate({ to: "/projects/$projectId/notes/$noteId", params: { projectId: result.projectId ?? "", noteId: result.id } });
    };
    const found = search(state, query).map((result) => {
      const project = result.kind === "project" || result.projectId === null ? undefined : state.project.get(result.projectId);
      return {
        id: `${result.kind}:${result.id}`,
        title: result.title,
        hint: [project?.name, placeNames[result.place]].filter((part) => part !== undefined).join(", "),
        icon: icons[result.kind],
        run: () => open(result),
      };
    });
    // Starting with a command's word, as in "pause cave", means the command.
    const isCommand = matching.some((item) => item.title.toLowerCase().startsWith(terms[0] ?? ""));
    return isCommand ? [...matching.slice(0, 6), ...found] : [...found, ...matching.slice(0, 4)];
  }, [query, commands, state, navigate, openTask]);

  const chosen = Math.min(active, entries.length - 1);
  const run = (entry: Entry | undefined) => {
    if (entry === undefined) return;
    palette.set(false);
    entry.run();
  };
  return (
    <>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={19} className="shrink-0 text-muted" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={entries[chosen] === undefined ? undefined : `palette-${chosen}`}
          aria-label="Search or run a command"
          placeholder="Search or run a command"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = (chosen + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % Math.max(1, entries.length);
              setActive(next);
              document.querySelector(`#palette-${next}`)?.scrollIntoView({ block: "nearest" });
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              run(entries[chosen]);
            }
          }}
          className="min-h-14 flex-1 bg-transparent text-lg outline-none"
        />
      </div>
      <ul id="palette-results" role="listbox" aria-label="Results" className="max-h-[min(26rem,60dvh)] overflow-y-auto p-1.5">
        {entries.map((entry, index) => (
          <li
            key={entry.id}
            id={`palette-${index}`}
            role="option"
            aria-selected={index === chosen}
            onMouseMove={() => setActive(index)}
            onClick={() => run(entry)}
            className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 ${index === chosen ? "bg-hover" : ""}`}
          >
            <entry.icon size={17} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            <span className="shrink-0 text-sm text-muted">{entry.hint}</span>
          </li>
        ))}
        {entries.length === 0 && <li className="px-3 py-8 text-center text-muted">Nothing matches “{query}”.</li>}
      </ul>
    </>
  );
};

export const Palette = () => {
  const open = palette.use();
  return (
    <Base.Root open={open} onOpenChange={palette.set}>
      <Base.Portal>
        <Base.Backdrop className="fixed inset-0 z-40 bg-black/35" />
        <Base.Popup className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-40 overflow-hidden rounded-2xl bg-surface shadow-2xl md:inset-x-auto md:top-[14vh] md:left-1/2 md:w-[38rem] md:-translate-x-1/2">
          <Base.Title className="sr-only">Search</Base.Title>
          <PaletteContent />
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
};
