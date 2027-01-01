import type { ReactNode } from "react";

interface RowProps {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly children?: ReactNode;
  /** The id of the control this names. */
  readonly htmlFor?: string;
  /** The control needs the full width of a phone, so it goes under the label there. */
  readonly wide?: boolean;
}

/** What a setting is on the left, and its control on the right. */
export const Row = ({ label, hint, children, htmlFor, wide = false }: RowProps) => (
  <div className={`flex min-h-13 items-center justify-between gap-x-8 gap-y-2 px-4 py-2.5 ${wide ? "max-sm:flex-wrap" : ""}`}>
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="font-medium">{label}</label>
      {hint !== undefined && <div className="text-xs text-pretty text-fg-3">{hint}</div>}
    </div>
    <div className={`flex shrink-0 items-center gap-2 ${wide ? "max-sm:w-full" : ""}`}>{children}</div>
  </div>
);
