import { parseCapture, projectForTag, openProjects } from "@hub/domain/capture";
import { ImagePlus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { picturesFrom, saveCapture } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { Button, IconButton, Key } from "../ui/Button.tsx";
import { Ribbon } from "../ui/Ribbon.tsx";
import { sayProblem } from "../ui/Toast.tsx";

const DRAFT = "hub.capture-draft";

interface CaptureBoxProps {
  /** Called after saving, with what to tell the user, or with nothing when closed. */
  readonly onDone: (message?: string) => void;
  readonly shared?: { readonly text: string; readonly pictures: ReadonlyArray<File> };
}

/** One line in, one task out. Closing halfway keeps the text for next time. */
export const CaptureBox = ({ onDone, shared }: CaptureBoxProps) => {
  const state = useHubState();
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

  // While you type `#ca`, show which projects that could be.
  const tag = /(?:^|\s)#([\p{L}\p{N}_-]*)$/u.exec(text)?.[1];
  const matches =
    tag === undefined
      ? []
      : openProjects(state)
          .filter((item) => tag === "" || item.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(tag.toLowerCase())))
          .slice(0, 5);
  const complete = (name: string) => {
    const word = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
    setText(text.replace(/#[\p{L}\p{N}_-]*$/u, `#${word} `));
    input.current?.focus();
  };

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
      className="flex flex-col"
    >
      <textarea
        ref={input}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value.replaceAll("\n", " "))}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Tab" && matches[0] !== undefined && projectForTag(state, tag ?? "") !== undefined) {
            event.preventDefault();
            complete(matches[0].name);
          } else if (event.key === "Enter") {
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
        className="field-sizing-content max-h-40 w-full resize-none bg-transparent font-display text-xl leading-snug font-semibold outline-none placeholder:font-medium"
      />
      {pictures.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2">
          {thumbnails.map((url, index) => (
            <li key={url} className="relative">
              <img src={url} alt={`Attached ${index + 1}`} className="h-16 rounded-lg border border-line" />
              <button
                type="button"
                aria-label="Remove picture"
                onClick={() => setPictures(pictures.filter((_, item) => item !== index))}
                className="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full bg-ink text-bg"
              >
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex min-h-9 items-center gap-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-sm">
          {matches.length > 0 ? (
            matches.map((item, index) => (
              <button key={item.id} type="button" onClick={() => complete(item.name)} className="flex min-h-8 items-center gap-2 rounded-lg px-2 hover:bg-hover">
                <Ribbon color={item.color} className="h-4 w-1.5" /> {item.name} {index === 0 && <Key>Tab</Key>}
              </button>
            ))
          ) : (
            <span className="flex items-center gap-2 text-muted">
              <Ribbon color={project?.color} className="h-4 w-1.5" />
              {project === undefined ? "Goes to the Inbox. Add #project to file it." : `Goes to ${project.name}`}
            </span>
          )}
        </div>
        <input ref={files} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(event) => { setPictures([...pictures, ...(event.target.files ?? [])]); event.target.value = ""; }} />
        <IconButton label="Add a picture" onClick={() => files.current?.click()}><ImagePlus size={18} /></IconButton>
        <Button type="submit" look="strong" size="small" disabled={saving}>Add</Button>
      </div>
    </form>
  );
};
