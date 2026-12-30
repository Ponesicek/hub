import { dayOf } from "@hub/domain/days";
import { isActive } from "@hub/domain/rules";
import { activityOf, visibleProjects, weeklyWork, type ProjectRec } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Ellipsis, Plus } from "lucide-react";
import { useMemo } from "react";

import { carryOn, dialog, drop, resume } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { count, relativeDay } from "../ui/format.ts";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { colorOf, Ribbon } from "../ui/Ribbon.tsx";
import { Empty, Page, Section } from "./Page.tsx";

const Weeks = ({ weeks, color, most }: { readonly weeks: ReadonlyArray<number>; readonly color: string; readonly most: number }) => (
  <span
    role="img"
    aria-label={`Last 12 weeks, oldest first: ${weeks.join(", ")}`}
    title="Work in each of the last 12 weeks"
    className="flex h-8 w-29 shrink-0 items-end gap-0.5"
  >
    {weeks.map((amount, index) => (
      <span
        // oxlint-disable-next-line react/no-array-index-key -- A week's place is its identity.
        key={index}
        className="w-2 rounded-xs"
        style={amount === 0 ? { height: 2, background: "var(--line)" } : { height: `${Math.max(16, Math.sqrt(amount / most) * 100)}%`, background: color }}
      />
    ))}
  </span>
);

export const ProjectsView = () => {
  const state = useHubState();
  const today = useToday();
  const navigate = useNavigate();
  const activity = useMemo(() => activityOf(state), [state]);
  const projects = useMemo(() => visibleProjects(state), [state]);
  const weeks = useMemo(() => new Map(projects.map((item) => [item.id, weeklyWork(activity.get(item.id)?.moments ?? [], today)])), [projects, activity, today]);
  const most = Math.max(1, ...[...weeks.values()].flat());

  const row = (project: ProjectRec) => {
    const facts = activity.get(project.id);
    const go = () => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    return (
      <li key={project.id} className="group relative flex items-center gap-4 rounded-xl px-2 py-3 hover:bg-hover">
        <Ribbon color={project.color} className="h-9 w-2" />
        <div className="min-w-0 flex-1">
          <button type="button" onClick={go} className="max-w-full truncate rounded font-display text-lg leading-tight font-semibold after:absolute after:inset-0">
            {project.name}
          </button>
          <p className="truncate text-sm text-muted">
            {facts === undefined ? "" : `Last worked on ${relativeDay(dayOf(facts.lastWorkedAt), today)}, ${facts.open} open${facts.inT3 > 0 ? `, ${facts.inT3} in T3 Code` : ""}`}
          </p>
        </div>
        <span className="max-sm:hidden"><Weeks weeks={weeks.get(project.id) ?? []} color={colorOf(project.color)} most={most} /></span>
        <span className="relative z-10 flex items-center gap-1">
          {project.status !== "dropped" && <Button size="small" className="max-md:hidden" onClick={() => carryOn(project)}>Carry on</Button>}
          <Menu trigger={<IconButton label={`Options for ${project.name}`}><Ellipsis size={18} /></IconButton>}>
            {project.status !== "dropped" && <MenuItem onSelect={() => carryOn(project)}>Carry on</MenuItem>}
            {project.status === "active" && <MenuItem onSelect={() => dialog.set({ type: "pause", projectId: project.id })}>Pause</MenuItem>}
            {project.status !== "active" && <MenuItem onSelect={() => resume(project)}>Start again</MenuItem>}
            {project.status !== "dropped" && <MenuItem onSelect={() => drop(project)}>Drop</MenuItem>}
          </Menu>
        </span>
      </li>
    );
  };

  const active = projects.filter((project) => isActive(project, today));
  const paused = projects.filter((project) => project.status === "paused" && !isActive(project, today));
  const dropped = projects.filter((project) => project.status === "dropped");
  return (
    <Page title="Projects" aside={<Button look="strong" onClick={() => dialog.set({ type: "new-project" })}><Plus size={17} /> New project</Button>}>
      {projects.length === 0 && <Empty>No projects yet. A project holds its tasks, notes and history.</Empty>}
      <ul>{active.map(row)}</ul>
      {paused.length > 0 && <div className="mt-9"><Section title="Paused"><ul>{paused.map(row)}</ul></Section></div>}
      {dropped.length > 0 && (
        <details className="mt-9">
          <summary className="w-fit rounded-lg px-2 py-1 text-muted hover:bg-hover">{count(dropped.length, "dropped project")}</summary>
          <ul className="mt-1">{dropped.map(row)}</ul>
        </details>
      )}
    </Page>
  );
};
