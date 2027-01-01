import type { CustomColor, NamedColor, ProjectColor } from "@hub/contracts/model";
import { cn } from "cn";

export const colors: ReadonlyArray<NamedColor> = ["coral", "gold", "mint", "sky", "pink", "violet"];
export const isCustom = (color: ProjectColor): color is CustomColor => color.startsWith("#");
/** A custom colour gets a bit darker or lighter if it would disappear into the background. */
export const colorOf = (color: ProjectColor | undefined): string => {
  if (color === undefined) return "var(--fg-4)";
  return isCustom(color) ? `oklch(from ${color} clamp(var(--custom-darkest), l, var(--custom-lightest)) c h)` : `var(--${color})`;
};

/** A project's colour, as the same small square everywhere. As wide as a status icon, so text after either lines up. */
export const ProjectMark = ({ color, className = "" }: { readonly color: ProjectColor | undefined; readonly className?: string }) => (
  <span className={cn("grid size-3.5 shrink-0 place-items-center", className)} aria-hidden>
    <span className="size-2.25 rounded-[3px]" style={{ background: colorOf(color) }} />
  </span>
);
