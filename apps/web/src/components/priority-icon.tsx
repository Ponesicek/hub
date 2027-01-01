import type { Priority } from "@hub/contracts/model";

export const priorityNames: Record<Priority, string> = { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };

const bars = { high: 3, medium: 2, low: 1 } as const;

/** How much a task matters, as wide as a status icon. Bars that fill up, and a mark of its own for what can't wait. */
export const PriorityIcon = ({ priority, className = "" }: { readonly priority: Priority | null; readonly className?: string }) => (
  <svg viewBox="0 0 14 14" aria-hidden className={`size-3.5 shrink-0 ${className}`}>
    {priority === "urgent" ? (
      <>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--amber)" />
        <path d="M7 4v3.4M7 9.9v.1" stroke="var(--background)" strokeWidth="1.75" strokeLinecap="round" />
      </>
    ) : priority === null ? (
      [1.5, 6, 10.5].map((x) => <rect key={x} x={x - 0.25} y="6.25" width="2.5" height="1.5" rx="0.75" fill="var(--fg-4)" />)
    ) : (
      [0, 1, 2].map((bar) => <rect key={bar} x={1 + bar * 4.5} y={8.5 - bar * 3.25} width="3" height={4 + bar * 3.25} rx="1" fill="var(--fg-2)" opacity={bar < bars[priority] ? 1 : 0.25} />)
    )}
  </svg>
);
