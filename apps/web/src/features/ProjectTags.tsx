import { openProjects, projectForTag } from "@hub/domain/capture";
import type { ProjectRec } from "@hub/domain/views";
import { useState, type KeyboardEvent, type RefObject } from "react";

import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";

import { useShownState } from "../profile.ts";

/** A project's name as you'd type it after `#`. */
const tagFor = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

const showMarked = (element: HTMLElement | null): void => element?.scrollIntoView({ block: "nearest", inline: "nearest" });

interface ProjectTags {
  readonly matches: ReadonlyArray<ProjectRec>;
  readonly match: ProjectRec | undefined;
  readonly complete: (name: string) => void;
  /** Pressing the project's name is the same as typing `#`, in place of the project that's there. */
  readonly choose: () => void;
  /** Says whether the key was for the list of projects. */
  readonly onKeyDown: (event: KeyboardEvent) => boolean;
}

/** While you type `#ca`, knows which projects that could be. */
export const useProjectTags = (text: string, setText: (text: string) => void, input: RefObject<HTMLTextAreaElement | null>): ProjectTags => {
  const state = useShownState();
  const [marked, setMarked] = useState({ text, index: 0 });
  const tag = /(?:^|\s)#([\p{L}\p{N}_-]*)$/u.exec(text)?.[1];
  const matches = tag === undefined ? [] : openProjects(state).filter((item) => tagFor(item.name) !== "" && (tag === "" || item.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(tag.toLowerCase()))));
  // Typing on starts again at the first one.
  const index = marked.text === text ? Math.min(marked.index, matches.length - 1) : 0;
  const match = matches[index];
  const write = (next: string) => {
    setText(next);
    input.current?.focus();
  };
  const complete = (name: string) => write(text.replace(/#[\p{L}\p{N}_-]*$/u, `#${tagFor(name)} `));
  const choose = () => {
    const rest = text.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (whole, _space, word: string) => (projectForTag(state, word) === undefined ? whole : "")).trimEnd();
    write(rest === "" ? "#" : `${rest} #`);
  };
  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (match !== undefined && ((event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && (tag === "" || index > 0)))) complete(match.name);
    else if (matches.length > 1 && (event.key === "ArrowDown" || event.key === "ArrowUp")) setMarked({ text, index: (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length });
    else return false;
    event.preventDefault();
    return true;
  };
  return { matches, match, complete, choose, onKeyDown };
};

interface ProjectTagsBarProps {
  readonly tags: ProjectTags;
  readonly project: ProjectRec | undefined;
  /** What it says without a project, and what that means. */
  readonly none: string;
  readonly noneMeans: string;
}

/** The project that the text goes to, or those to choose from while you type one. */
export const ProjectTagsBar = ({ tags: { matches, match, complete, choose }, project, none, noneMeans }: ProjectTagsBarProps) => (
  // The padding leaves room for the focus ring, which this would cut off.
  <div className="no-scrollbar -m-1 flex min-w-0 flex-1 items-center overflow-x-auto p-1">
    {matches.length > 0 ? (
      matches.map((item) => (
        <Button key={item.id} variant="ghost" tabIndex={-1} aria-current={item === match || undefined} className="aria-current:bg-selected aria-current:text-foreground" ref={item === match ? showMarked : undefined} onClick={() => complete(item.name)}>
          <ProjectMark color={item.color} /> {item.name} {item === match && <Kbd>Tab</Kbd>}
        </Button>
      ))
    ) : (
      <Button variant="ghost" className="min-w-0 shrink" aria-label={`Project: ${project?.name ?? noneMeans}`} onClick={choose}>
        {project === undefined ? <StatusIcon place="inbox" /> : <ProjectMark color={project.color} />}
        <span className="truncate">{project?.name ?? none}</span> <Kbd>#</Kbd>
      </Button>
    )}
  </div>
);
