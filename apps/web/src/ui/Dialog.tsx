import { Dialog as Base } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "./Button.tsx";

interface DialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly children: ReactNode;
  readonly wide?: boolean;
}

export const Dialog = ({ open, onClose, title, children, wide = false }: DialogProps) => (
  <Base.Root open={open} onOpenChange={(value) => !value && onClose()}>
    <Base.Portal>
      <Base.Backdrop className="fixed inset-0 z-40 bg-black/35 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <Base.Popup
        className={`fixed inset-x-0 bottom-0 z-40 max-h-[92dvh] overflow-y-auto rounded-t-2xl bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl transition duration-150 data-ending-style:translate-y-2 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0 md:inset-x-auto md:top-[14vh] md:bottom-auto md:left-1/2 md:max-h-[76vh] md:w-full md:-translate-x-1/2 md:rounded-2xl ${wide ? "md:max-w-4xl" : "md:max-w-lg"}`}
      >
        <div className="mb-3 flex items-start justify-between gap-4">
          <Base.Title className="text-xl font-bold">{title}</Base.Title>
          <Base.Close render={<IconButton label="Close" className="-mt-1 -mr-1"><X size={18} /></IconButton>} />
        </div>
        {children}
      </Base.Popup>
    </Base.Portal>
  </Base.Root>
);
