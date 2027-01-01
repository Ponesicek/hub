import { parseCapture } from "@hub/domain/capture";
import { ImagePlus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog.tsx";

import { picturesFrom, saveCapture } from "../actions.ts";
import { useShownState } from "../profile.ts";
import { sayProblem } from "../ui/toast.ts";
import { ProjectTagsBar, useProjectTags } from "./ProjectTags.tsx";

const DRAFT = "hub.capture-draft";

interface CaptureBoxProps {
  /** Called after saving, with what to tell the user, or with nothing when closed. */
  readonly onDone: (message?: string) => void;
  readonly shared?: { readonly text: string; readonly pictures: ReadonlyArray<File> };
}

/** One line in, one task out. Closing halfway keeps the text for next time. */
export const CaptureBox = ({ onDone, shared }: CaptureBoxProps) => {
  const state = useShownState();
  const [text, setText] = useState(() => shared?.text ?? localStorage.getItem(DRAFT) ?? "");
  const [pictures, setPictures] = useState<ReadonlyArray<File>>(shared?.pictures ?? []);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const parsed = useMemo(() => parseCapture(state, text), [state, text]);
  const project = parsed.projectId === null ? undefined : state.project.get(parsed.projectId);
  const thumbnails = useMemo(() => pictures.map((picture) => URL.createObjectURL(picture)), [pictures]);

  useEffect(() => () => thumbnails.forEach((url) => URL.revokeObjectURL(url)), [thumbnails]);
  useEffect(() => {
    const focus = () => input.current?.focus();
    focus();
    // The desktop app keeps this window around and only shows it again.
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);
  useEffect(() => localStorage.setItem(DRAFT, text), [text]);

  const tags = useProjectTags(text, setText, input);

  const save = async () => {
    if (saving || (text.trim() === "" && pictures.length === 0)) return;
    setSaving(true);
    try {
      const message = await saveCapture(text, pictures);
      setText("");
      setPictures([]);
      localStorage.removeItem(DRAFT);
      onDone(message);
    } catch (error) {
      sayProblem(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onPaste={(event) => {
        const pasted = picturesFrom(event.clipboardData);
        if (pasted.length === 0) return;
        event.preventDefault();
        setPictures([...pictures, ...pasted]);
      }}
    >
      <div className="px-4 pt-4 pb-3">
        <textarea
          ref={input}
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value.replaceAll("\n", " "))}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || tags.onKeyDown(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              void save();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onDone();
            }
          }}
          aria-label="What do you want to remember?"
          placeholder="What do you want to remember?"
          className="block field-sizing-content max-h-40 min-h-7 w-full resize-none bg-transparent text-[1.0625rem] leading-7 font-medium tracking-[-0.014em] outline-none placeholder:font-normal"
        />
        {pictures.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2">
            {thumbnails.map((url, index) => (
              <li key={url} className="relative">
                <img src={url} alt={`Attached ${index + 1}`} className="h-14 rounded-md border" />
                <button
                  type="button"
                  aria-label="Remove picture"
                  onClick={() => setPictures(pictures.filter((_, item) => item !== index))}
                  className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-border-strong bg-popover text-fg-2 hover:text-foreground"
                >
                  <X size={11} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex h-11 items-center gap-1.5 border-t pr-3 pl-2 pointer-coarse:h-14">
        <ProjectTagsBar tags={tags} project={project} none="Inbox" noneMeans="none, goes to the Inbox" />
        <input ref={files} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(event) => { setPictures([...pictures, ...(event.target.files ?? [])]); event.target.value = ""; }} />
        <IconButton label="Add a picture" onClick={() => files.current?.click()}><ImagePlus /></IconButton>
        <Button type="submit" disabled={saving}>Add task</Button>
      </div>
    </form>
  );
};

/** The same box over the page, for when the hub's window is already open. */
export const CaptureDialog = ({ open, onDone, ...props }: CaptureBoxProps & { readonly open: boolean }) => (
  <Dialog open={open} onOpenChange={(value) => !value && onDone()}>
    <DialogContent showCloseButton={false} className="block max-w-150 overflow-hidden p-0 max-md:p-0">
      <DialogTitle className="sr-only">Add something</DialogTitle>
      <CaptureBox onDone={onDone} {...props} />
    </DialogContent>
  </Dialog>
);
