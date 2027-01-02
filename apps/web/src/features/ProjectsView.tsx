import { dayOf } from "@hub/domain/days";
import { isActive } from "@hub/domain/rules";
import { activityOf, visibleProjects, weeklyWork, type ProjectRec } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Ellipsis, Plus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { carryOn, dialog, drop, moveProject, resume } from "../actions.ts";
import { useToday } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { count, dayLabel } from "../ui/format.ts";
import { Empty, Group, Page, PageTitle } from "./Page.tsx";
import { PageProfile, useEmptyProfile } from "./Profiles.tsx";
import { SortableList } from "./SortableList.tsx";

const columns = "grid grid-cols-[minmax(0,1fr)_4rem_5rem_7rem_7.5rem_8rem] items-center gap-x-4 mx-2 px-3 max-lg:grid-cols-[minmax(0,1fr)_4rem_7rem_7.5rem_5rem] max-md:flex max-md:px-2";

const Weeks = ({ weeks, most }: { readonly weeks: ReadonlyArray<number>; readonly most: number }) => (
  <span role="img" aria-label={`Last 12 weeks, oldest first: ${weeks.join(", ")}`} title="Work in each of the last 12 weeks" className="flex h-5 items-end gap-[3px]">
    {weeks.map((amount, index) => (
      <span
        // oxlint-disable-next-line react/no-array-index-key -- A week's place is its identity.
        key={index}
        className={`w-1.5 rounded-[1.5px] ${amount === 0 ? "bg-border" : "bg-fg-4 group-hover:bg-fg-3"}`}
        style={{ height: amount === 0 ? 2 : `${Math.max(18, Math.sqrt(amount / most) * 100)}%` }}
      />
    ))}
  </span>
);

export const ProjectsView = () => {
  const state = useShownState();
  const emptyProfile = useEmptyProfile();
  const today = useToday();
  const navigate = useNavigate();
  const [showsDropped, setShowsDropped] = useState(false);
  const activity = useMemo(() => activityOf(state), [state]);
  const projects = useMemo(() => visibleProjects(state), [state]);
  const weeks = useMemo(() => new Map(projects.map((item) => [item.id, weeklyWork(activity.get(item.id)?.moments ?? [], today)])), [projects, activity, today]);
  const most = Math.max(1, ...[...weeks.values()].flat());

  const row = (project: ProjectRec, list: ReadonlyArray<ProjectRec>, handle: ReactNode) => {
    const at = list.indexOf(project);
    const facts = activity.get(project.id);
    const go = () => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    return (
      <div role="listitem" className={`${columns} group relative h-11 rounded-md pointed:bg-hover max-md:h-14`}>
        {handle}
        <div className="flex min-w-0 items-center gap-2 max-md:flex-1">
          <ProjectMark color={project.color} />
          <button
            type="button"
            data-row={project.id}
            onClick={go}
            className="shrink-0 scroll-my-9 truncate font-medium outline-none after:absolute after:inset-0 after:rounded-md focus:after:bg-hover keyed:after:bg-selected keyed:after:inset-ring keyed:after:inset-ring-fg-4/50 max-md:shrink max-md:text-md"
          >
            {project.name}
          </button>
          <span className="truncate text-fg-3 max-md:hidden">{project.goal}</span>
        </div>
        <span className="text-fg-2 tabular-nums max-md:hidden">{facts?.open ?? 0}</span>
        <span className="flex items-center gap-1.5 text-fg-2 tabular-nums max-lg:hidden">
          {(facts?.inT3 ?? 0) > 0 ? <><StatusIcon place="t3" className="size-3" /> {facts?.inT3}</> : <span className="text-fg-4">–</span>}
        </span>
        <span className="text-fg-3">{facts === undefined ? "" : dayLabel(dayOf(facts.lastWorkedAt), today)}</span>
        <span className="max-md:hidden"><Weeks weeks={weeks.get(project.id) ?? []} most={most} /></span>
        <span className="relative z-10 flex items-center justify-end gap-1">
          {project.status !== "dropped" && (
            <Button size="sm" variant="outline" className="hidden bg-background reveal:inline-flex max-lg:hidden!" onClick={() => carryOn(project)}>Carry on</Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<IconButton label={`Options for ${project.name}`} size="icon-sm"><Ellipsis /></IconButton>} />
            <DropdownMenuContent align="end">
              {project.status !== "dropped" && <DropdownMenuItem onSelect={() => carryOn(project)}>Carry on</DropdownMenuItem>}
              {project.status === "active" && <DropdownMenuItem onSelect={() => dialog.set({ type: "pause", projectId: project.id })}>Pause</DropdownMenuItem>}
              {project.status !== "active" && <DropdownMenuItem onSelect={() => resume(project)}>Start again</DropdownMenuItem>}
              {at > 0 && <DropdownMenuItem onSelect={() => moveProject(list, project.id, at - 1)}>Move up</DropdownMenuItem>}
              {at < list.length - 1 && <DropdownMenuItem onSelect={() => moveProject(list, project.id, at + 1)}>Move down</DropdownMenuItem>}
              {project.status !== "dropped" && <DropdownMenuItem onSelect={() => drop(project)}>Drop</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
    );
  };

  const listOf = (items: ReadonlyArray<ProjectRec>) => (
    <div role="list">
      <SortableList items={items} nameOf={(project) => project.name} dragged="mx-2 [&>[role=listitem]]:mx-0" onMove={(id, to) => moveProject(items, id, to)}>
        {(project, handle) => row(project, items, handle)}
      </SortableList>
    </div>
  );

  const active = projects.filter((project) => isActive(project, today));
  const paused = projects.filter((project) => project.status === "paused" && !isActive(project, today));
  const dropped = projects.filter((project) => project.status === "dropped");
  return (
    <Page
      title={<PageTitle>Projects</PageTitle>}
      actions={<><PageProfile /><Button size="sm" variant="outline" onClick={() => dialog.set({ type: "new-project" })}><Plus /> New project</Button></>}
    >
      {emptyProfile ?? (projects.length === 0 ? (
        <Empty title="No projects yet">
          <p>A project holds its tasks, documents and history.</p>
          <Button className="mt-4" onClick={() => dialog.set({ type: "new-project" })}>New project</Button>
        </Empty>
      ) : (
        <div className="pb-10">
          <div aria-hidden className={`${columns} mt-1 h-8 text-xs text-fg-3 max-md:hidden`}>
            <span>Name</span><span>Open</span><span className="max-lg:hidden">In progress</span><span>Worked on</span><span>12 weeks</span><span />
          </div>
          {listOf(active)}
          {paused.length > 0 && <Group title="Paused" count={paused.length}>{listOf(paused)}</Group>}
          {dropped.length > 0 && (
            <>
              <Button size="sm" variant="ghost" className="mx-3 mt-3 text-fg-3" aria-expanded={showsDropped} onClick={() => setShowsDropped(!showsDropped)}>
                {showsDropped ? "Hide" : "Show"} {count(dropped.length, "dropped project")}
              </Button>
              {showsDropped && <div className="mt-1">{listOf(dropped)}</div>}
            </>
          )}
        </div>
      ))}
    </Page>
  );
};
