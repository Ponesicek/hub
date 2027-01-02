import { isCanceled } from "@hub/domain/state";
import { bigOf, isBig, isHandedOver } from "@hub/domain/tasks";
import { activeProjects, activityOf, inboxView, type TaskRec } from "@hub/domain/views";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { Link, Outlet, useNavigate, useSearch } from "@tanstack/react-router";
import { CircleArrowUp, CircleDot, CloudOff, FileText, Inbox, Box, Plus, Search, Settings, SquarePen } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { NextKeys } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";
import { Toaster } from "~/components/ui/toast.tsx";

import { askForDays, cancel, dialog, finish, handOver, moveTask, openPrompt, putBack, remove, reopen, start, stoppedQuestion, t3Keys, toToday, wishesOf } from "../actions.ts";
import { useUpdate } from "../desktop.ts";
import { hub, isHere, useFirstStart, useHubState, useServer, useSnapshot, useToday } from "../hub.ts";
import { useFreshMachines } from "../machines.ts";
import { useShownState } from "../profile.ts";
import { currentId, editName, followRow, goToRow, isOnRow, keepCursor, leaveField, moveBy, moveHalfPage, moveToEnd, noTaskOpen, openRow } from "../ui/cursor.ts";
import { isInOrder } from "../ui/arrange.ts";
import { useKeys, useProjectNumbers, type Binding } from "../ui/keys.ts";
import { say, undoLast } from "../ui/toast.ts";
import { CaptureDialog } from "./CaptureBox.tsx";
import { Dialogs } from "./Dialogs.tsx";
import { preloadEditor } from "./DocumentBody.tsx";
import { openPalette, Palette } from "./Palette.tsx";
import { SidebarProfile } from "./Profiles.tsx";
import { Reminders } from "./Reminders.tsx";
import { StoppedQuestion } from "./StoppedQuestion.tsx";
import { toggleFold } from "./TaskList.tsx";
import { TaskMenu } from "./TaskMenu.tsx";
import { TaskPanel } from "./TaskPanel.tsx";
import { useOpenTask } from "./TaskRow.tsx";

const navItem =
  "group flex h-7 items-center gap-2 rounded-md px-2 text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:bg-selected data-[status=active]:font-medium data-[status=active]:text-foreground [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-fg-3 data-[status=active]:[&>svg]:text-foreground";

/** A link you clicked with the mouse gives up the focus. Otherwise the browser draws the focus ring on it at the next key you press. */
const nav = {
  className: navItem,
  onClick: ({ detail, currentTarget }: MouseEvent<HTMLAnchorElement>) => {
    // A click from the keyboard has no count.
    if (detail > 0) currentTarget.blur();
  },
};

const ConnectionNote = () => {
  const { connection, unsent } = useSnapshot();
  const server = useServer();
  if (connection !== "offline") return null;
  return (
    <p role="status" className="flex items-start gap-2 px-2 py-2 text-xs text-pretty text-fg-3">
      <CloudOff size={14} className="mt-px shrink-0" />
      <span>
        {server?.kind !== "device" ? "Offline." : isHere ? "The hub on this computer isn’t running." : `The hub on ${server.name} can’t be reached.`}{" "}
        {unsent > 0 ? "Your changes are saved here and sent later." : ""}
      </span>
    </p>
  );
};

/** For a phone that still comes in over plain HTTP. What it hasn't sent is kept under this address, so that has to go first. */
const MovingNote = ({ className = "" }: { readonly className?: string }) => {
  const { connection, unsent } = useSnapshot();
  const server = useServer();
  if (isHere || window.location.protocol !== "http:" || connection !== "online" || server?.kind !== "device") return null;
  const { address } = server;
  return (
    <p role="status" className={`px-2 py-2 text-xs text-pretty text-fg-3 ${className}`}>
      This address without HTTPS goes away in a later version.{" "}
      {address == null ? (
        `Turn on “Host it for my other devices” in the settings on ${server.name}.`
      ) : unsent > 0 ? (
        "Sending your changes before you move."
      ) : (
        <>Your hub is now at <a href={address} className="underline underline-offset-2">{address.replace("https://", "")}</a>. Sign in there with the key.</>
      )}
    </p>
  );
};

/** Leads to Settings and doesn't restart at once, because you may be in the middle of something. */
const UpdateNote = () => {
  const update = useUpdate();
  if (update?.state !== "ready") return null;
  return (
    <Link to="/settings" activeOptions={{ includeSearch: false }} {...nav} activeProps={{ className: "hidden" }}>
      <CircleArrowUp strokeWidth={1.75} /> Version {update.next} is ready
    </Link>
  );
};

const Sidebar = () => {
  const state = useShownState();
  const today = useToday();
  const inbox = useMemo(() => inboxView(state, today).tasks.length, [state, today]);
  const projects = useMemo(() => activeProjects(state, today), [state, today]);
  const activity = useMemo(() => activityOf(state), [state]);
  const navigate = useNavigate();
  const showsNumbers = useProjectNumbers(projects.map(({ id }) => () => void navigate({ to: "/projects/$projectId", params: { projectId: id } })));
  return (
    <nav aria-label="Main" className="hidden w-61 shrink-0 flex-col px-3 pt-2.5 pb-2 md:flex">
      <div className="mb-3 flex h-7 items-center gap-0.5 pl-1.5">
        <SidebarProfile />
        <IconButton label="Search" shortcut="search" onClick={() => openPalette()}><Search /></IconButton>
        <IconButton label="Add" shortcut="capture" variant="outline" onClick={() => dialog.set({ type: "capture" })}><SquarePen /></IconButton>
      </div>
      <div className="grid gap-px">
        <Link to="/" activeOptions={{ exact: true, includeSearch: false }} {...nav}><CircleDot strokeWidth={1.75} /> Today</Link>
        <Link to="/inbox" activeOptions={{ includeSearch: false }} {...nav}>
          <Inbox strokeWidth={1.75} /> <span className="flex-1">Inbox</span>
          {inbox > 0 && <span className="text-xs text-fg-3 tabular-nums">{inbox}</span>}
        </Link>
        <Link to="/projects" activeOptions={{ exact: true, includeSearch: false }} {...nav}><Box strokeWidth={1.75} /> Projects</Link>
        <Link to="/documents" activeOptions={{ includeSearch: false }} {...nav}><FileText strokeWidth={1.75} /> Documents</Link>
      </div>
      {projects.length > 0 && (
        <div className="mt-4 flex h-7 items-center pr-1 pl-2">
          <p className="flex-1 text-xs font-medium text-fg-3">Your projects</p>
          <IconButton label="Add a project" size="icon-sm" onClick={() => dialog.set({ type: "new-project" })}><Plus /></IconButton>
        </div>
      )}
      {/* The space around the links is for their focus ring, which this would cut off. */}
      <div className="-mx-1 grid min-h-0 flex-1 scroll-py-0.5 content-start gap-px overflow-y-auto px-1 pt-0.5 pb-2">
        {projects.map((project, index) => {
          const inT3 = activity.get(project.id)?.inT3 ?? 0;
          return (
            <Link key={project.id} to="/projects/$projectId" params={{ projectId: project.id }} activeOptions={{ includeSearch: false }} {...nav}>
              <ProjectMark color={project.color} className="size-4" />
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              {inT3 > 0 && (
                <span className="flex items-center gap-1 text-xs text-fg-3 tabular-nums" title={`${inT3} in progress`}>
                  <StatusIcon place="t3" className="size-3" /> {inT3}
                </span>
              )}
              {showsNumbers && index < 9 && <Kbd>{index + 1}</Kbd>}
            </Link>
          );
        })}
      </div>
      <MovingNote />
      <ConnectionNote />
      <UpdateNote />
      <Link to="/settings" activeOptions={{ includeSearch: false }} {...nav}><Settings strokeWidth={1.75} /> Settings</Link>
    </nav>
  );
};

const tab =
  "flex h-13 flex-1 flex-col items-center justify-center gap-1 text-[0.6875rem] leading-none text-fg-3 data-[status=active]:font-medium data-[status=active]:text-foreground [&>svg]:size-5";

const Tab = ({ to, label, children }: { readonly to: "/" | "/inbox" | "/projects" | "/documents"; readonly label: string; readonly children: ReactNode }) => (
  <Link to={to} activeOptions={{ exact: to === "/", includeSearch: false }} className={tab}>
    {children}
    {label}
  </Link>
);

const TabBar = () => {
  const { connection } = useSnapshot();
  return (
    <div className="shrink-0 border-t bg-background safe-bottom md:hidden">
      <MovingNote className="text-center" />
      {connection === "offline" && <p role="status" className="pt-1.5 text-center text-xs text-fg-3">Offline. Changes are sent later.</p>}
      <nav aria-label="Main" className="flex items-center">
        <Tab to="/" label="Today"><CircleDot strokeWidth={1.75} /></Tab>
        <Tab to="/inbox" label="Inbox"><Inbox strokeWidth={1.75} /></Tab>
        <button type="button" onClick={() => dialog.set({ type: "capture" })} className={tab}><Plus strokeWidth={1.75} /> Add</button>
        <Tab to="/projects" label="Projects"><Box strokeWidth={1.75} /></Tab>
        <Tab to="/documents" label="Documents"><FileText strokeWidth={1.75} /></Tab>
        <button type="button" onClick={() => openPalette()} className={tab}><Search strokeWidth={1.75} /> Search</button>
      </nav>
    </div>
  );
};

/** The hub's own keys. Those of a page or a dialog win over them. */
const useHubKeys = () => {
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const current = () => hub.store.state.task.get(currentId() ?? "");
  const is = (test: (task: TaskRec) => boolean) => () => {
    const task = current();
    return task !== undefined && test(task);
  };
  const act = (run: (task: TaskRec) => void) => () => {
    const task = current();
    if (task !== undefined) keepCursor(() => run(task));
  };
  const canHandOver = is((task) => task.place !== "done" && !isHandedOver(task));
  useKeys([
    ["down", () => moveBy(1)],
    ["up", () => moveBy(-1)],
    ["first", () => moveToEnd("first")],
    ["last", () => moveToEnd("last")],
    ["halfDown", () => moveHalfPage(1)],
    ["halfUp", () => moveHalfPage(-1)],
    ["moveDown", act((task) => followRow(task.id, () => moveTask(task, 1))), is((task) => isInOrder(task.id))],
    ["moveUp", act((task) => followRow(task.id, () => moveTask(task, -1))), is((task) => isInOrder(task.id))],
    ["open", openRow, () => noTaskOpen() && isOnRow()],
    ["close", () => {
      if (leaveField()) return;
      if (noTaskOpen()) stoppedQuestion.set(null);
      else openTask(undefined);
    }],

    ["done", act((task) => { if (task.place === "done") return reopen(task); openTask(undefined); finish(task); }), is(() => true)],
    ["cancel", act((task) => { openTask(undefined); cancel(task); }), is((task) => !isCanceled(task))],
    ["today", act(toToday), is((task) => task.place !== "today")],
    ["start", act((task) => start(task)), is((task) => task.place !== "done" && task.place !== "t3")],
    ...t3Keys.map((key): Binding => [key, act((task) => handOver(task, wishesOf(key))), canHandOver]),
    ["putBack", act(putBack), is((task) => task.place === "today" || task.place === "t3")],
    ["project", act((task) => dialog.set({ type: "project", taskId: task.id, after: "next" })), is(() => true)],
    ["into", act((task) => dialog.set({ type: "into", taskId: task.id })), is((task) => task.place !== "done" && !isBig(hub.store.state, task.id))],
    ["labels", act((task) => dialog.set({ type: "labels", taskId: task.id })), is((task) => task.projectId !== null)],
    ["priority", act((task) => dialog.set({ type: "priority", taskId: task.id })), is((task) => task.place !== "done")],
    ["fold", () => {
      const task = current();
      const big = task === undefined ? undefined : (bigOf(hub.store.state, task) ?? task);
      if (big === undefined) return;
      goToRow(big.id);
      toggleFold(big.id);
    }, is((task) => noTaskOpen() && (isBig(hub.store.state, task.id) || bigOf(hub.store.state, task) !== undefined))],
    ["date", act((task) => dialog.set({ type: "date", taskId: task.id })), is((task) => task.place !== "done")],
    ["plan", act(askForDays), is((task) => task.projectId !== null && task.place !== "done")],
    ["edit", editName, is(() => true)],
    ["remove", act((task) => { openTask(undefined); remove(task); }), is(() => true)],
    ["newTask", () => dialog.set({ type: "capture" })],

    ["goToday", () => void navigate({ to: "/" })],
    ["goInbox", () => void navigate({ to: "/inbox" })],
    ["goProjects", () => void navigate({ to: "/projects" })],
    ["goDocuments", () => void navigate({ to: "/documents" })],
    ["goSettings", () => void navigate({ to: "/settings" })],
    ["goProfile", () => dialog.set({ type: "profiles" })],
    ["back", () => window.history.back()],
    ["forward", () => window.history.forward()],

    ["search", () => openPalette()],
    ["capture", () => dialog.set({ type: "capture" })],
    ["prompt", openPrompt],
    ["undo", undoLast],
    ["help", () => dialog.set({ type: "keys" })],
  ]);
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

const HubShell = () => {
  const { loaded } = useSnapshot();
  const { task } = useSearch({ strict: false });
  const selected = useHubState().task.get(task ?? "");
  const [shared, clearShared] = useShared();
  useHubKeys();
  useEffect(preloadEditor, []);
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
      {/* The page is a panel set into the window, and the sidebar is part of the window. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:my-2 md:mr-2 md:rounded-lg md:border">
        <div className="flex min-h-0 flex-1">
          <main id="main" className="@container min-w-0 flex-1">
            <HotkeysProvider scope="page">{loaded && <Outlet />}</HotkeysProvider>
          </main>
          {selected !== undefined && selected.deletedAt === null && <HotkeysProvider scope="panel"><TaskPanel key={selected.id} taskId={selected.id} /></HotkeysProvider>}
        </div>
        <StoppedQuestion />
      </div>
      <TabBar />
      <Dialogs />
      <Palette />
      <TaskMenu />
      <Reminders />
      <CaptureDialog open={shared !== null} {...(shared === null ? {} : { shared })} onDone={(message) => { clearShared(); if (message !== undefined) say(message); }} />
      <NextKeys />
      <Toaster align="end" />
    </div>
  );
};

const Onboarding = lazy(() => import("./Onboarding.tsx"));

export const Shell = () => {
  useFreshMachines();
  const firstStart = useFirstStart();
  // The answer takes a moment only when the hub is empty, so nothing flashes by in normal use.
  if (firstStart === "asking") return null;
  return firstStart === "needed" ? <Suspense><Onboarding /></Suspense> : <HubShell />;
};
