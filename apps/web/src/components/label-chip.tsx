import type { Label } from "@hub/contracts/model";
import { cn } from "cn";

import { colorOf } from "./project-mark.tsx";

/** A label's colour, as a dot. Projects have a square, so you can tell them apart. As wide as a status icon. */
export const LabelDot = ({ color, className = "" }: { readonly color: Label["color"] | undefined; readonly className?: string }) => (
  <span className={cn("grid size-3.5 shrink-0 place-items-center", className)} aria-hidden>
    <span className="size-2 rounded-full" style={{ background: colorOf(color) }} />
  </span>
);

/** The same dot, with a ring around it that closes as the work gets done. */
export const LabelProgressIcon = ({ color, done, all }: { readonly color: Label["color"]; readonly done: number; readonly all: number }) => {
  const length = 2 * Math.PI * 6;
  return (
    <svg viewBox="0 0 14 14" aria-hidden className="size-3.5 shrink-0" fill="none" strokeWidth="1.5" style={{ color: colorOf(color) }}>
      <circle cx="7" cy="7" r="3" fill="currentColor" />
      <circle cx="7" cy="7" r="6" stroke="currentColor" opacity="0.25" />
      {done > 0 && <circle cx="7" cy="7" r="6" stroke="currentColor" strokeLinecap={done < all ? "round" : "butt"} strokeDasharray={`${(length * done) / all} ${length}`} transform="rotate(-90 7 7)" />}
    </svg>
  );
};

/** What every label looks like next to a task. */
export const chip = "flex h-5.5 min-w-0 shrink-0 items-center gap-1.5 rounded-full border border-border-strong pr-2 pl-1.75 text-xs text-fg-2";
