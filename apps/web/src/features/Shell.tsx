import { activityOf, activeProjects, inboxView } from "@hub/domain/views";
import { Link, Outlet, useSearch } from "@tanstack/react-router";
import { CalendarCheck, CloudOff, Folder, Inbox, Plus, Search, Settings } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { dialog } from "../actions.ts";
import { hub, useHubState, useServer, useSnapshot, useToday } from "../hub.ts";
import { Key } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Ribbon } from "../ui/Ribbon.tsx";
import { say, Toaster, undoLast } from "../ui/Toast.tsx";
import { CaptureBox } from "./CaptureBox.tsx";
import { Dialogs } from "./Dialogs.tsx";
import { Palette, palette } from "./Palette.tsx";
import { Reminders } from "./Reminders.tsx";
import { StoppedQuestion } from "./StoppedQuestion.tsx";
import { TaskPanel } from "./TaskPanel.tsx";
import { focusRow } from "./TaskRow.tsx";

const item = "flex min-h-9 items-center gap-3 rounded-lg px-2.5 hover:bg-hover data-[status=active]:bg-hover data-[status=active]:font-semibold";

const ConnectionNote = () => {
  const { connection, unsent } = useSnapshot();
  const server = useServer();
  if (connection !== "offline") return null;
  return (
    <p role="status" className="flex items-start gap-2 px-2.5 py-2 text-sm text-pretty text-muted">
      <CloudOff size={16} className="mt-0.5 shrink-0" />
      {server?.kind === "device" ? "The hub on this computer isn’t running." : "Offline."}{" "}
      {unsent > 0 ? "Your changes are saved here and sent later." : ""}
    </p>
  );
};

const Sidebar = () => {
  const state = useHubState();
  const today = useToday();
  const inbox = useMemo(() => inboxView(state, today).tasks.length, [state, today]);
  const projects = useMemo(() => activeProjects(state, today), [state, today]);
  const activity = useMemo(() => activityOf(state), [state]);
  return (
    <nav aria-label="Main" className="hidden w-60 shrink-0 flex-col border-r border-line bg-side p-3 md:flex">
      <button type="button" onClick={() => dialog.set({ type: "capture" })} className="mb-1 flex min-h-10 items-center gap-3 rounded-lg bg-strong px-2.5 font-semibold text-on-strong hover:opacity-90">
        <Plus size={18} /> Add
      </button>
      <button type="button" onClick={() => palette.set(true)} className={`${item} mb-3 text-muted`}>
        <Search size={17} /> <span className="flex-1 text-left">Search</span> <Key>Ctrl K</Key>
      </button>
      <Link to="/" activeOptions={{ exact: true, includeSearch: false }} className={item}><CalendarCheck size={17} className="text-muted" /> Today</Link>
      <Link to="/inbox" activeOptions={{ includeSearch: false }} className={item}>
        <Inbox size={17} className="text-muted" /> <span className="flex-1">Inbox</span>
        {inbox > 0 && <span className="text-sm font-semibold text-muted tabular-nums">{inbox}</span>}
      </Link>
      <Link to="/projects" activeOptions={{ exact: true, includeSearch: false }} className={item}><Folder size={17} className="text-muted" /> Projects</Link>
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        {projects.map((project) => (
          <Link key={project.id} to="/projects/$projectId" params={{ projectId: project.id }} activeOptions={{ includeSearch: false }} className={item}>
            <Ribbon color={project.color} className="mx-1.5 h-5 w-1.5" />
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            {(activity.get(project.id)?.inT3 ?? 0) > 0 && (
              <span className="text-sm text-muted" title="In T3 Code">{activity.get(project.id)?.inT3}</span>
            )}
          </Link>
        ))}
      </div>
      <ConnectionNote />
      <Link to="/settings" className={item}><Settings size={17} className="text-muted" /> Settings</Link>
    </nav>
  );
};

const Tab = ({ to, label, children }: { readonly to: "/" | "/inbox" | "/projects" | "/settings"; readonly label: string; readonly children: ReactNode }) => (
  <Link to={to} activeOptions={{ exact: to === "/", includeSearch: false }} className="flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted data-[status=active]:font-semibold data-[status=active]:text-ink">
    {children}
    {label}
  </Link>
);

const TabBar = () => {
  const { connection } = useSnapshot();
  return (
    <div className="border-t border-line bg-side safe-bottom md:hidden">
      {connection === "offline" && <p role="status" className="pt-1.5 text-center text-xs text-muted">Offline. Changes are sent later.</p>}
      <nav aria-label="Main" className="flex items-center px-1">
        <Tab to="/" label="Today"><CalendarCheck size={21} /></Tab>
        <Tab to="/inbox" label="Inbox"><Inbox size={21} /></Tab>
        <button type="button" aria-label="Add" onClick={() => dialog.set({ type: "capture" })} className="mx-2 grid size-12 place-items-center rounded-2xl bg-strong text-on-strong">
          <Plus size={24} />
        </button>
        <Tab to="/projects" label="Projects"><Folder size={21} /></Tab>
        <button type="button" onClick={() => palette.set(true)} className="flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted"><Search size={21} /> Search</button>
      </nav>
    </div>
  );
};

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']") !== null;

/** Places where the arrow keys already mean something. */
const ownsArrows = (target: EventTarget | null): boolean =>
  isTyping(target) || (target instanceof HTMLElement && target.closest("[data-task-row], [role='menu'], [role='listbox']") !== null);

const useGlobalKeys = () => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey;
      const blocked = document.querySelector('[role="dialog"]') !== null;
      if (command && event.shiftKey && event.code === "Space") {
        event.preventDefault();
        if (!blocked) dialog.set({ type: "capture" });
      } else if (command && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (palette.get() || !blocked) palette.set(!palette.get());
      } else if (command && !event.shiftKey && event.key.toLowerCase() === "z" && !isTyping(event.target)) {
        event.preventDefault();
        undoLast();
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !blocked && !ownsArrows(event.target)) {
        event.preventDefault();
        focusRow(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
};

interface Shared {
  readonly text: string;
  readonly pictures: ReadonlyArray<File>;
}

/** What another phone app shared with the hub. The service worker put it aside for us. */
const useShared = (): readonly [Shared | null, () => void] => {
  const [shared, setShared] = useState<Shared | null>(null);
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("shared") || !("caches" in window)) return;
    window.history.replaceState(null, "", "/");
    void (async () => {
      const cache = await caches.open("hub-shared");
      const text = (await (await cache.match("/shared/text"))?.text()) ?? "";
      const pictures: Array<File> = [];
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith("/shared/picture/")) {
          const blob = await (await cache.match(request))?.blob();
          if (blob !== undefined) pictures.push(new File([blob], "Shared picture", { type: blob.type }));
        }
        await cache.delete(request);
      }
      if (text !== "" || pictures.length > 0) setShared({ text, pictures });
    })();
  }, []);
  return [shared, () => setShared(null)];
};

export const Shell = () => {
  const { loaded } = useSnapshot();
  const { task } = useSearch({ strict: false });
  const selected = useHubState().task.get(task ?? "");
  const [shared, clearShared] = useShared();
  useGlobalKeys();
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && hub.wake();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", hub.wake);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", hub.wake);
    };
  }, []);

  return (
    <div className="flex h-full flex-col md:flex-row">
      <Sidebar />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <main id="main" className="min-w-0 flex-1 overflow-y-auto">{loaded && <Outlet />}</main>
          {selected !== undefined && selected.deletedAt === null && <TaskPanel key={selected.id} taskId={selected.id} />}
        </div>
        <StoppedQuestion />
      </div>
      <TabBar />
      <Dialogs />
      <Palette />
      <Reminders />
      {shared !== null && (
        <Dialog open onClose={clearShared} title="Add to the hub">
          <CaptureBox shared={shared} onDone={(message) => { clearShared(); if (message !== undefined) say(message); }} />
        </Dialog>
      )}
      <Toaster />
    </div>
  );
};
