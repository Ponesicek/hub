/** The list under the cursor for `/`, `[[` and `@`. */
import { cn } from "cn";
import type { Editor, Transaction } from "platejs";
import { type EditableSiblingProps, useCombobox, useEditor } from "platejs/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface Choice {
  readonly id: string;
  readonly title: string;
  readonly hint?: ReactNode;
  readonly icon: ReactNode;
  readonly group?: string;
  /** Runs while what you typed is replaced, as one step to undo. */
  readonly pick: (tx: Transaction, editor: Editor) => void;
  /** Afterwards, for what isn't an edit. */
  readonly after?: (editor: Editor) => void;
}

interface PopupProps extends EditableSiblingProps {
  readonly trigger: string | ReadonlyArray<string>;
  readonly label: string;
  readonly choices: (query: string) => ReadonlyArray<Choice>;
}

const GAP = 6;
const WIDTH = 288;

/** Where the cursor is on the screen. */
const caretRect = (): DOMRect | undefined => {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  const rect = range.getClientRects()[0] ?? (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.getBoundingClientRect();
  return rect === undefined ? undefined : DOMRect.fromRect(rect);
};

export const Popup = ({ editableRef, trigger, label, choices }: PopupProps) => {
  const editor = useEditor() as unknown as Editor;
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; height: number }>();
  const shown = useRef<{ found: ReadonlyArray<Choice>; index: number }>({ found: [], index: 0 });

  const choose = (choice: Choice | undefined): boolean => {
    if (choice === undefined || match === null) return false;
    if (complete(match, (tx) => choice.pick(tx, editor))) choice.after?.(editor);
    return true;
  };
  const { match, complete, dismiss, listboxId, syncPopup } = useCombobox({
    editableRef,
    trigger,
    label,
    maxQueryLength: 60,
    onKeyDown: (event) => {
      const { found, index } = shown.current;
      if (found.length === 0) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setActive((index + (event.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") return choose(found[index]);
      if (event.key === "Escape") {
        // Only the list closes. Escape would otherwise also leave the document.
        event.stopPropagation();
        dismiss();
        return true;
      }
      return false;
    },
  });

  const query = match?.query ?? null;
  const [last, setLast] = useState<string | null>(null);
  if (query !== last) {
    setLast(query);
    setActive(0);
  }
  const found = query === null || /^\s/.test(query) ? [] : choices(query);
  const index = Math.min(active, Math.max(0, found.length - 1));
  const isOpen = found.length > 0;

  useLayoutEffect(() => {
    shown.current = { found, index };
    syncPopup({ open: isOpen, hasOptions: isOpen, activeOptionId: isOpen ? `${listboxId}-${index}` : null });
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  });

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const update = () => {
      const rect = caretRect();
      if (rect === undefined) return;
      const { innerHeight, innerWidth } = window;
      const below = innerHeight - rect.bottom - GAP * 2;
      const above = rect.top - GAP * 2;
      const left = Math.max(GAP, Math.min(rect.left - 8, innerWidth - WIDTH - GAP));
      setPlace(
        below >= 220 || below >= above
          ? { left, top: rect.bottom + GAP, height: Math.min(below, 340) }
          : { left, bottom: innerHeight - rect.top + GAP, height: Math.min(above, 340) },
      );
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [isOpen]);

  if (!isOpen || place === undefined) return null;
  const { height, ...position } = place;
  return createPortal(
    <div
      ref={list}
      id={listboxId}
      role="listbox"
      aria-label={label}
      style={{ ...position, width: WIDTH, maxHeight: height }}
      onMouseDown={(event) => event.preventDefault()}
      className="fixed z-50 overflow-y-auto rounded-lg border border-border-strong bg-popover p-1 text-popover-foreground shadow-popover"
    >
      {found.map((choice, at) => (
        <div key={choice.id}>
          {choice.group !== undefined && choice.group !== found[at - 1]?.group && <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-fg-3">{choice.group}</p>}
          {/* The editor keeps the focus and handles the keys, as a combobox does. */}
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus */}
          <div
            id={`${listboxId}-${at}`}
            role="option"
            aria-selected={at === index}
            onPointerMove={() => at !== index && setActive(at)}
            onClick={() => choose(choice)}
            className={cn("flex min-h-7.5 cursor-default items-center gap-2.5 rounded-md px-2 py-1 text-sm select-none pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-3", at === index && "bg-selected")}
          >
            {choice.icon}
            <span className="min-w-0 flex-1 truncate">{choice.title}</span>
            {choice.hint !== undefined && <span className="max-w-28 shrink-0 truncate text-xs text-fg-4">{choice.hint}</span>}
          </div>
        </div>
      ))}
    </div>,
    document.body,
  );
};
