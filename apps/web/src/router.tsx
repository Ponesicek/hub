import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet } from "@tanstack/react-router";

import { desktop } from "./desktop.ts";
import { BinView } from "./features/BinView.tsx";
import { CaptureBox } from "./features/CaptureBox.tsx";
import { InboxView } from "./features/InboxView.tsx";
import { ProjectsView } from "./features/ProjectsView.tsx";
import { ProjectView } from "./features/ProjectView.tsx";
import { Shell } from "./features/Shell.tsx";
import { TodayView } from "./features/TodayView.tsx";
import { Toaster } from "./ui/Toast.tsx";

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
    return <ProjectView key={projectId} projectId={projectId} />;
  },
});
const note = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/notes/$noteId",
  component: lazyRouteComponent(() => import("./features/NotePage.tsx"), "NotePage"),
});
const settings = createRoute({ getParentRoute: () => shell, path: "/settings", component: lazyRouteComponent(() => import("./features/SettingsView.tsx"), "SettingsView") });
const bin = createRoute({ getParentRoute: () => shell, path: "/bin", component: BinView });

/** The desktop app's small capture window: only the box, no shell. */
const capture = createRoute({
  getParentRoute: () => root,
  path: "/capture",
  component: () => (
    <div className="h-full overflow-y-auto border border-line bg-surface">
      <div
        className="p-5"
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

export const router = createRouter({
  routeTree: root.addChildren([shell.addChildren([today, inbox, projects, project, note, settings, bin]), capture]),
  defaultPreload: false,
  scrollRestoration: true,
  scrollToTopSelectors: ["#main"],
  defaultNotFoundComponent: () => <p className="p-10 text-center">There’s nothing at this address.</p>,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
