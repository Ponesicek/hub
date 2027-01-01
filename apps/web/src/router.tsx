import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect } from "@tanstack/react-router";

import { Toaster } from "~/components/ui/toast.tsx";

import { desktop } from "./desktop.ts";
import { BinView } from "./features/BinView.tsx";
import { CaptureBox } from "./features/CaptureBox.tsx";
import { ConnectView } from "./features/ConnectView.tsx";
import { DocumentView } from "./features/DocumentView.tsx";
import { DocumentsView } from "./features/DocumentsView.tsx";
import { InboxView } from "./features/InboxView.tsx";
import { ProjectsView } from "./features/ProjectsView.tsx";
import { ProjectHistory, ProjectOverview, ProjectTasks } from "./features/ProjectView.tsx";
import { Shell } from "./features/Shell.tsx";
import { TaskPage } from "./features/TaskPage.tsx";
import { TodayView } from "./features/TodayView.tsx";


const root = createRootRoute({
  component: Outlet,
  /** `task` opens a task beside any page, so Back closes it. */
  validateSearch: (search: Record<string, unknown>): { task?: string } =>
    typeof search["task"] === "string" ? { task: search["task"] } : {},
});

const shell = createRoute({ getParentRoute: () => root, id: "shell", component: Shell });
const today = createRoute({ getParentRoute: () => shell, path: "/", component: TodayView });
const inbox = createRoute({ getParentRoute: () => shell, path: "/inbox", component: InboxView });
const projects = createRoute({ getParentRoute: () => shell, path: "/projects", component: ProjectsView });
const project = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId",
  component: () => {
    const { projectId } = project.useParams();
    return <ProjectOverview key={projectId} projectId={projectId} />;
  },
});
const projectTasks = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/tasks",
  component: () => {
    const { projectId } = projectTasks.useParams();
    return <ProjectTasks key={projectId} projectId={projectId} />;
  },
});
const projectHistory = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/history",
  component: () => {
    const { projectId } = projectHistory.useParams();
    return <ProjectHistory key={projectId} projectId={projectId} />;
  },
});
const task = createRoute({
  getParentRoute: () => shell,
  path: "/tasks/$taskId",
  component: () => {
    const { taskId } = task.useParams();
    return <TaskPage key={taskId} taskId={taskId} />;
  },
});
const documents = createRoute({ getParentRoute: () => shell, path: "/documents", component: DocumentsView });
const document = createRoute({
  getParentRoute: () => shell,
  path: "/documents/$noteId",
  component: () => {
    const { noteId } = document.useParams();
    return <DocumentView key={noteId} noteId={noteId} />;
  },
});
const note = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/notes/$noteId",
  // Where documents were when they were called notes.
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/documents/$noteId", params: { noteId: params.noteId }, replace: true });
  },
});
const settings = createRoute({ getParentRoute: () => shell, path: "/settings", component: lazyRouteComponent(() => import("./features/SettingsView.tsx"), "SettingsView") });
const bin = createRoute({ getParentRoute: () => shell, path: "/bin", component: BinView });

/** The desktop app's small capture window: only the box, no shell. */
const capture = createRoute({
  getParentRoute: () => root,
  path: "/capture",
  component: () => (
    <div className="h-full overflow-y-auto border border-border-strong bg-popover">
      <div
        ref={(element) => {
          if (element === null || desktop === undefined) return undefined;
          const { resizeCapture } = desktop;
          const observer = new ResizeObserver(() => resizeCapture(element.offsetHeight + 2));
          observer.observe(element);
          return () => observer.disconnect();
        }}
      >
        <CaptureBox onDone={() => desktop?.closeCapture()} />
      </div>
      <Toaster />
    </div>
  ),
});

/** Where an agent's client sends you to ask whether it may come in. */
const connect = createRoute({ getParentRoute: () => root, path: "/connect", component: ConnectView });

export const router = createRouter({
  routeTree: root.addChildren([shell.addChildren([today, inbox, projects, project, projectTasks, projectHistory, task, documents, document, note, settings, bin]), capture, connect]),
  defaultPreload: false,
  scrollRestoration: true,
  scrollToTopSelectors: ["#page"],
  defaultNotFoundComponent: () => <p className="p-10 text-center">There’s nothing at this address.</p>,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
