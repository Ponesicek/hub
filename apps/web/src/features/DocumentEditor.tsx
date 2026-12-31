import type { Editor } from "platejs";
import { useMarkdownSpanSession } from "platejs/markdown/react";
import { EditorRoot, PlateView } from "platejs/react";
import { useMemo, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";

import { picturesFrom } from "../actions.ts";
import { EditorActionsContext, type EditorProps } from "./editor/context.ts";
import { lineToTask } from "./editor/hub-task.tsx";
import { documentKit } from "./editor/kit.ts";
import { insertPictures } from "./editor/pictures.ts";

export type { EditorProps } from "./editor/context.ts";

/**
 * Empty lines stay out of the Markdown. By default they'd be saved as invisible characters. `allow`
 * is Plate's own default, repeated because these options replace it: refusing would mean not saving.
 */
const plain = { serializeOptions: { lossPolicy: "allow", preserveEmptyParagraphs: false } } as const;

/**
 * Edits a document as a page. Markdown stays what is saved: blocks you don't touch are written back
 * exactly as they were.
 */
export const DocumentEditor = ({ value, onChange, label, placeholder, readOnly, noteId, onTask, onToggle, onOpen, onPicture }: EditorProps) => {
  const { editor } = useMarkdownSpanSession({ value, onChange, plugins: documentKit as never, ...plain });
  const actions = useMemo(() => ({ noteId, onTask, onToggle, onOpen, onPicture }), [noteId, onTask, onToggle, onOpen, onPicture]);
  const take = (event: ClipboardEvent | DragEvent, data: DataTransfer) => {
    const pictures = picturesFrom(data);
    // Text copied from a program often comes with a picture of itself.
    if (readOnly || pictures.length === 0 || data.getData("text/plain") !== "") return;
    event.preventDefault();
    event.stopPropagation();
    void insertPictures(editor as unknown as Editor, pictures, onPicture);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (readOnly || event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    lineToTask(editor as unknown as Editor, onTask);
  };
  return (
    <EditorActionsContext value={actions}>
      <div onKeyDownCapture={onKeyDown} onPasteCapture={(event) => take(event, event.clipboardData)} onDropCapture={(event) => take(event, event.dataTransfer)}>
        <EditorRoot editor={editor} readOnly={readOnly}>
          <PlateView
            aria-label={label}
            placeholder={placeholder}
            disableDefaultStyles
            spellCheck={!readOnly}
            className="relative min-h-14 text-base wrap-break-word whitespace-pre-wrap outline-none **:data-editor-placeholder:text-fg-4 **:data-editor-placeholder:opacity-100!"
          />
        </EditorRoot>
      </div>
    </EditorActionsContext>
  );
};
