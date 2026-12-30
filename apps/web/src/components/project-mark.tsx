import type { ProjectColor } from "@hub/contracts/model";
import { cn } from "cn";

export const colors: ReadonlyArray<ProjectColor> = ["coral", "gold", "mint", "sky", "pink", "violet"];
export const colorOf = (color: ProjectColor | undefined): string => (color === undefined ? "var(--fg-4)" : `var(--${color})`);

/** A project's colour, as the same small square everywhere. As wide as a status icon, so text after either lines up. */
export const ProjectMark = ({ color, className = "" }: { readonly color: ProjectColor | undefined; readonly className?: string }) => (
  <span className={cn("grid size-3.5 shrink-0 place-items-center", className)} aria-hidden>
    <span className="size-2.25 rounded-[3px]" style={{ background: colorOf(color) }} />
  </span>
);
