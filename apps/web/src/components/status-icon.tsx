import type { Status } from "@hub/domain/tasks";

export const placeNames: Record<Status, string> = {
  inbox: "Inbox",
  next: "Next",
  today: "Today",
  // T3 Code is who does it; this is what that means for the task.
  t3: "In progress",
  done: "Done",
  canceled: "Canceled",
};

const RING = 5.75;
const PIE = 2;

/** A pie slice: a thick dashed circle, which needs no arc maths. */
const Pie = ({ share }: { readonly share: number }) => {
  const length = 2 * Math.PI * PIE;
  return (
    <circle
      cx="7"
      cy="7"
      r={PIE}
      fill="none"
      strokeWidth={PIE * 2}
      strokeDasharray={`${length * share} ${length}`}
      transform="rotate(-90 7 7)"
    />
  );
};

/** How much of a big task is done, as a ring that fills up. No status looks like it. */
export const ProgressIcon = ({ done, all }: { readonly done: number; readonly all: number }) => {
  const length = 2 * Math.PI * 5.5;
  return (
    <svg viewBox="0 0 14 14" aria-hidden className="size-3.5 shrink-0" fill="none" strokeWidth="2.5">
      <circle cx="7" cy="7" r="5.5" stroke="var(--input)" />
      <circle cx="7" cy="7" r="5.5" stroke="var(--primary)" strokeDasharray={`${(length * done) / all} ${length}`} transform="rotate(-90 7 7)" />
    </svg>
  );
};

interface StatusIconProps {
  readonly place: Status;
  readonly failed?: boolean;
  readonly className?: string;
}

/** Where a task is, as one 14px mark. The shape alone tells them apart, without the colour. */
export const StatusIcon = ({ place, failed = false, className = "" }: StatusIconProps) => {
  const color = failed
    ? "var(--destructive)"
    : { inbox: "var(--fg-4)", next: "var(--fg-3)", today: "var(--amber)", t3: "var(--accent-text)", done: "var(--primary)", canceled: "var(--fg-4)" }[place];
  return (
    <svg viewBox="0 0 14 14" aria-hidden className={`size-3.5 shrink-0 ${className}`} stroke={color} fill="none" strokeWidth="1.5">
      {place === "done" || place === "canceled" ? (
        <>
          <circle cx="7" cy="7" r="6.5" fill={color} stroke="none" />
          <path d={place === "done" ? "m4.4 7.2 1.8 1.8 3.5-3.7" : "m4.9 4.9 4.2 4.2m0-4.2-4.2 4.2"} stroke={place === "done" ? "#fff" : "var(--background)"} strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="7" cy="7" r={RING} strokeDasharray={place === "inbox" ? "1.9 1.71" : undefined} />
          {place === "today" && <Pie share={0.5} />}
          {place === "t3" && (failed ? <path d="M7 4.3v3.2M7 9.6v.1" strokeLinecap="round" /> : <Pie share={0.75} />)}
        </>
      )}
    </svg>
  );
};
