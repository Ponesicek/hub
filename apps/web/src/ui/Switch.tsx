import { Switch as Base } from "@base-ui/react/switch";
import type { ReactNode } from "react";

interface SwitchProps {
  readonly checked: boolean;
  readonly onChange: (value: boolean) => void;
  readonly children: ReactNode;
  readonly hint?: ReactNode;
}

export const Switch = ({ checked, onChange, children, hint }: SwitchProps) => (
  <label className="flex min-h-11 cursor-pointer items-center justify-between gap-6 py-1">
    <span>
      <span className="font-semibold">{children}</span>
      {hint !== undefined && <span className="block text-sm text-muted">{hint}</span>}
    </span>
    <Base.Root
      checked={checked}
      onCheckedChange={onChange}
      className="relative h-6 w-10 shrink-0 rounded-full bg-muted/50 p-0.5 transition-colors data-checked:bg-strong"
    >
      <Base.Thumb className="block size-5 rounded-full bg-white shadow transition-transform data-checked:translate-x-4 dark:data-checked:bg-[#08201c]" />
    </Base.Root>
  </label>
);
