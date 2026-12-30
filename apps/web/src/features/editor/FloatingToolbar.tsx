import { cn } from "cn";
import { Bold, CircleDot, Code, Italic, Link2, Strikethrough, Unlink } from "lucide-react";
import { type Editor, focusEditor, isBasicMarkActive, linkUnwrap, linkUpsert, nodesSome, selectionGet, selectionIsExpanded, selectionSet, toggleBasicMark } from "platejs";
import { type EditableSiblingProps, useEditor, useEditorReadOnly, useEditorSelector } from "platejs/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { asUrl } from "../ProjectSettings.tsx";
import { sayProblem } from "../../ui/toast.ts";
import { useEditorActions } from "./context.ts";
import { lineToTask } from "./hub-task.tsx";

const button = "grid size-7 place-items-center rounded-md text-fg-2 outline-none hover:bg-hover hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground pointer-coarse:size-11 [&>svg]:size-3.5 pointer-coarse:[&>svg]:size-4.5";

const marks = [
  ["bold", "Bold", <Bold key="i" />],
  ["italic", "Italic", <Italic key="i" />],
  ["strikethrough", "Strikethrough", <Strikethrough key="i" />],
  ["code", "Code", <Code key="i" />],
] as const;

/** Shows over selected text. On a touch screen it sits at the bottom, clear of the phone's own menu. */
export const FloatingToolbar = ({ editableRef }: EditableSiblingProps) => {
  const editor = useEditor() as unknown as Editor;
  const readOnly = useEditorReadOnly();
  const { onTask } = useEditorActions();
  const bar = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number }>();
  const [linking, setLinking] = useState<unknown>(null);
  const [pressing, setPressing] = useState(false);
  const [hasText, setHasText] = useState(false);
  const isExpanded = useEditorSelector((current) => selectionGet(current) !== null && selectionIsExpanded(current as never), { dependsOn: ["selection", "document"] } as never) as boolean;
  const active = useEditorSelector(
    (current) => [...marks.map(([mark]) => isBasicMarkActive(current as never, mark)), selectionGet(current) !== null && nodesSome(current as never, { type: "link" } as never)].map(Number).join(""),
    { dependsOn: ["document", "selection", "marks"] } as never,
  ) as string;
  const [isFocused, setIsFocused] = useState(false);

  // While you drag over text the bar would be in the way.
  useEffect(() => {
    const editable = editableRef.current;
    if (editable === null) return undefined;
    const down = () => setPressing(true);
    const up = () => setPressing(false);
    const focus = () => setIsFocused(true);
    const blur = ({ relatedTarget }: FocusEvent) => setIsFocused(relatedTarget instanceof Node && bar.current?.contains(relatedTarget) === true);
    editable.addEventListener("pointerdown", down);
    editable.addEventListener("focus", focus);
    editable.addEventListener("blur", blur);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      editable.removeEventListener("pointerdown", down);
      editable.removeEventListener("focus", focus);
      editable.removeEventListener("blur", blur);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [editableRef]);

  const isShown = !readOnly && (linking !== null || (isExpanded && isFocused && !pressing));
  useLayoutEffect(() => {
    if (!isShown || linking !== null) return undefined;
    const update = () => {
      const selection = window.getSelection();
      // A double click beside the text selects only the end of the line.
      setHasText(selection !== null && selection.toString().trim() !== "");
      if (selection === null || selection.rangeCount === 0) return;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const width = bar.current?.offsetWidth ?? 220;
      setPlace({ left: Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8)), top: rect.top > 52 ? rect.top - 42 : rect.bottom + 8 });
    };
    update();
    window.addEventListener("scroll", update, true);
    document.addEventListener("selectionchange", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      document.removeEventListener("selectionchange", update);
    };
  }, [isShown, linking]);

  if (!isShown) return null;
  const closeLink = () => {
    const at = linking;
    setLinking(null);
    if (at !== null) editor.update({ history: "skip" }, (tx) => selectionSet(tx, at as never));
    focusEditor(editor);
  };
  return createPortal(
    <div
      ref={bar}
      role="toolbar"
      aria-label="Format"
      style={place}
      hidden={!hasText && linking === null}
      className="fixed z-40 flex [&[hidden]]:hidden items-center gap-0.5 rounded-lg border border-border-strong bg-popover p-1 shadow-popover pointer-coarse:inset-x-0! pointer-coarse:top-auto! pointer-coarse:bottom-0 pointer-coarse:justify-center pointer-coarse:rounded-none pointer-coarse:border-x-0 pointer-coarse:border-b-0"
    >
      {linking === null ? (
        <>
          {marks.map(([mark, label, icon], index) => (
            <button key={mark} type="button" aria-label={label} title={label} aria-pressed={active[index] === "1"} className={button} onMouseDown={(event) => event.preventDefault()} onClick={() => toggleBasicMark(editor, mark)}>{icon}</button>
          ))}
          <span className="mx-0.5 h-4 w-px bg-border" />
          {active.at(-1) === "1" ? (
            <button type="button" aria-label="Remove link" title="Remove link" className={button} onMouseDown={(event) => event.preventDefault()} onClick={() => linkUnwrap(editor)}><Unlink /></button>
          ) : (
            <button type="button" aria-label="Link" title="Link" className={button} onMouseDown={(event) => event.preventDefault()} onClick={() => setLinking(selectionGet(editor))}><Link2 /></button>
          )}
          <button type="button" aria-label="Make this line a task" title="Make this line a task" className={button} onMouseDown={(event) => event.preventDefault()} onClick={() => lineToTask(editor, onTask)}><CircleDot /></button>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const text = String(new FormData(event.currentTarget).get("url") ?? "").trim();
            const url = asUrl(text);
            if (text !== "" && (!URL.canParse(url) || /\s/.test(url))) return sayProblem("That isn't a web address.");
            const at = linking;
            closeLink();
            if (text !== "") linkUpsert(editor, { url, at: at as never });
          }}
        >
          {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- The field appears because you asked for it. */}
          <input autoFocus name="url" aria-label="Web address" placeholder="Paste a web address, then Enter" onBlur={() => setLinking(null)} onKeyDown={(event) => { if (event.key !== "Escape") return; event.stopPropagation(); closeLink(); }} className={cn("h-7 w-64 bg-transparent px-2 outline-none pointer-coarse:h-11 pointer-coarse:text-base")} />
        </form>
      )}
    </div>,
    document.body,
  );
};
