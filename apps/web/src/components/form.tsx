import type { ComponentProps, ReactNode } from "react";

import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog.tsx";
import { Input } from "~/components/ui/input.tsx";
import { Switch } from "~/components/ui/switch.tsx";

interface ModalProps {
  readonly onClose: () => void;
  readonly title: string;
  readonly children: ReactNode;
  readonly className?: string;
}

/** A dialog that exists only while it's open. */
export const Modal = ({ onClose, title, children, className = "" }: ModalProps) => (
  <Dialog open onOpenChange={(open) => !open && onClose()}>
    <DialogContent className={className}>
      <DialogTitle className="pr-8 text-balance">{title}</DialogTitle>
      {children}
    </DialogContent>
  </Dialog>
);

interface FieldProps extends ComponentProps<typeof Input> {
  readonly label: string;
  readonly hint?: string;
}

export const Field = ({ label, hint, ...props }: FieldProps) => (
  <label className="block">
    <span className="font-medium">{label}</span>
    <Input className="mt-1.5" {...props} />
    {hint !== undefined && <span className="mt-1 block text-xs text-pretty text-fg-3">{hint}</span>}
  </label>
);

/** The system's own list of choices. */
export const Select = ({ className = "", ...props }: ComponentProps<"select">) => (
  <select className={`h-8 rounded-md border border-input bg-background px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`} {...props} />
);

interface ToggleProps {
  readonly checked: boolean;
  readonly onChange: (value: boolean) => void;
  readonly label: string;
  readonly hint?: string;
}

export const Toggle = ({ checked, onChange, label, hint }: ToggleProps) => (
  <label className="flex items-center justify-between gap-6">
    <span>
      <span className="font-medium">{label}</span>
      {hint !== undefined && <span className="block text-xs text-pretty text-fg-3">{hint}</span>}
    </span>
    <Switch checked={checked} onCheckedChange={(value: boolean) => onChange(value)} aria-label={label} />
  </label>
);
