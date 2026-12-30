import type { ProjectColor } from "@hub/contracts/model";

export const colors: ReadonlyArray<ProjectColor> = ["coral", "gold", "mint", "sky", "pink", "violet"];
export const colorOf = (color: ProjectColor | undefined): string => (color === undefined ? "var(--line)" : `var(--${color})`);

/** A project's colour, always as the same upright band, so it means one thing everywhere. */
export const Ribbon = ({ color, className = "h-5 w-1.5" }: { readonly color: ProjectColor | undefined; readonly className?: string }) => (
  <span aria-hidden className={`inline-block shrink-0 rounded-full ${className}`} style={{ background: colorOf(color) }} />
);
