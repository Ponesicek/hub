import { documentsOf, templatesOf, titleOf } from "@hub/domain/notes";
import { visibleProjects } from "@hub/domain/views";
import { Link } from "@tanstack/react-router";
import { FileText, LayoutTemplate, Plus, Trash2 } from "lucide-react";
import { useMemo } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";

import { newDocument, removeDocument } from "../actions.ts";
import { useShownState } from "../profile.ts";
import { noTaskOpen } from "../ui/cursor.ts";
import { useKeys } from "../ui/keys.ts";
import { DocumentRow, DocumentTree, useOpenDocument } from "./DocumentList.tsx";
import { Empty, Group, Page, PageTitle } from "./Page.tsx";

/** Every document in the hub: first those outside a project, then project by project. */
export const DocumentsView = () => {
  const state = useShownState();
  const open = useOpenDocument();
  const { byProject, byId } = useMemo(() => documentsOf(state), [state]);
  const templates = useMemo(() => templatesOf(state), [state]);
  const add = (projectId: string | null) => open(newDocument(projectId));
  useKeys([["newDocument", () => add(null), noTaskOpen]]);

  const loose = byProject.get(null) ?? [];
  const projects = visibleProjects(state)
    .map((project) => ({ project, nodes: byProject.get(project.id) ?? [] }))
    .filter(({ nodes }) => nodes.length > 0)
    .sort((a, b) => Number(a.project.status === "dropped") - Number(b.project.status === "dropped"));

  return (
    <Page title={<PageTitle>Documents</PageTitle>} actions={<Button size="sm" variant="outline" onClick={() => add(null)}><Plus /> New document <KeyHint of="newDocument" /></Button>}>
      {byId.size === 0 && templates.length === 0 ? (
        <Empty title="No documents yet">
          <p>Plans, decisions, research, or anything else you want to find again. A document can belong to a project and have pages inside it.</p>
          <Button className="mt-4" onClick={() => add(null)}>New document</Button>
        </Empty>
      ) : (
        <div className="pb-10">
          {loose.length > 0 && (
            <Group icon={<FileText size={14} className="text-fg-3" />} title="No project" count={loose.length}>
              <div role="list"><DocumentTree nodes={loose} /></div>
            </Group>
          )}
          {projects.map(({ project, nodes }) => (
            <Group
              key={project.id}
              icon={<ProjectMark color={project.color} />}
              title={project.name}
              count={nodes.length}
              aside={
                <>
                  <Link to="/projects/$projectId" params={{ projectId: project.id }} className="rounded-md px-1.5 py-1 text-xs text-fg-3 hover:bg-hover hover:text-foreground">Open project</Link>
                  {project.status !== "dropped" && <IconButton label={`New document in ${project.name}`} size="icon-sm" onClick={() => add(project.id)}><Plus /></IconButton>}
                </>
              }
            >
              <div role="list"><DocumentTree nodes={nodes} readOnly={project.status === "dropped"} /></div>
            </Group>
          ))}
          {templates.length > 0 && (
            <Group icon={<LayoutTemplate size={14} className="text-fg-3" />} title="Templates" count={templates.length}>
              <div role="list">
                {templates.map((note) => (
                  <DocumentRow key={note.id} id={note.id} title={titleOf(note)} icon={<LayoutTemplate size={14} strokeWidth={1.75} className="shrink-0 text-fg-3" />}>
                    <IconButton label={`Delete the template ${titleOf(note)}`} size="icon-sm" className="hidden reveal:inline-flex" onClick={() => removeDocument(note)}><Trash2 /></IconButton>
                  </DocumentRow>
                ))}
              </div>
            </Group>
          )}
        </div>
      )}
    </Page>
  );
};
