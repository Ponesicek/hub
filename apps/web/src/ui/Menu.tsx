import { Menu as Base } from "@base-ui/react/menu";
import type { ReactElement, ReactNode } from "react";

interface MenuProps {
  readonly trigger: ReactElement<Record<string, unknown>>;
  readonly children: ReactNode;
}

export const Menu = ({ trigger, children }: MenuProps) => (
  <Base.Root modal={false}>
    <Base.Trigger render={trigger} />
    <Base.Portal>
      <Base.Positioner sideOffset={6} align="end" className="z-50 outline-none">
        <Base.Popup className="max-h-[min(24rem,var(--available-height))] min-w-52 origin-(--transform-origin) overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl outline-none transition duration-100 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0">
          {children}
        </Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  </Base.Root>
);

interface MenuItemProps {
  readonly onSelect: () => void;
  readonly children: ReactNode;
  readonly danger?: boolean;
}

export const MenuItem = ({ onSelect, children, danger = false }: MenuItemProps) => (
  <Base.Item
    onClick={onSelect}
    className={`flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-3 outline-none data-highlighted:bg-hover pointer-coarse:min-h-11 ${danger ? "text-danger" : ""}`}
  >
    {children}
  </Base.Item>
);

export const MenuLine = () => <Base.Separator className="mx-2 my-1 h-px bg-line" />;
