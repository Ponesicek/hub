import { titleOf, type Backlinks as Found } from "@hub/domain/notes";
import { Link } from "@tanstack/react-router";
import { FileText } from "lucide-react";

import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";

import { useOpenTask } from "./TaskRow.tsx";

const line = "-mx-2 flex h-7.5 w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11";

/** Everything that links to what you're looking at. */
export const Backlinks = ({ links: { documents, projects, tasks } }: { readonly links: Found }) => {
  const openTask = useOpenTask();
  if (documents.length + projects.length + tasks.length === 0) return null;
  return (
    <section aria-label="Linked from" className="mt-10 border-t pt-4">
      <h2 className="mb-1 text-xs font-medium text-fg-3">Linked from</h2>
      {projects.map((project) => (
        <Link key={project.id} to="/projects/$projectId" params={{ projectId: project.id }} className={line}>
          <ProjectMark color={project.color} /> <span className="truncate">{project.name}</span>
        </Link>
      ))}
      {documents.map((note) => (
        <Link key={note.id} to="/documents/$noteId" params={{ noteId: note.id }} className={line}>
          <FileText size={14} className="shrink-0 text-fg-3" /> <span className="truncate">{titleOf(note)}</span>
        </Link>
      ))}
      {tasks.map((task) => (
        <button key={task.id} type="button" onClick={() => openTask(task.id)} className={line}>
          <StatusIcon place={task.place} /> <span className="truncate">{task.title}</span>
        </button>
      ))}
    </section>
  );
};
