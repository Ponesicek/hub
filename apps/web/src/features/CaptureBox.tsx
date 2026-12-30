import { openProjects, parseCapture, projectForTag } from "@hub/domain/capture";
import { ImagePlus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";

import { picturesFrom, saveCapture } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { sayProblem } from "../ui/toast.ts";

const DRAFT = "hub.capture-draft";

/** A project's name as you'd type it after `#`. */
const tagFor = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

interface CaptureBoxProps {
  /** Called after saving, with what to tell the user, or with nothing when closed. */
  readonly onDone: (message?: string) => void;
  readonly shared?: { readonly text: string; readonly pictures: ReadonlyArray<File> };
}

const showMarked = (element: HTMLElement | null): void => element?.scrollIntoView({ block: "nearest", inline: "nearest" });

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
  const matches = tag === undefined ? [] : openProjects(state).filter((item) => tagFor(item.name) !== "" && (tag === "" || item.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(tag.toLowerCase()))));
  const [marked, setMarked] = useState(0);
  const match = matches[Math.min(marked, matches.length - 1)];
  const write = (next: string) => {
    setText(next);
    setMarked(0);
  };
  const complete = (name: string) => {
    write(text.replace(/#[\p{L}\p{N}_-]*$/u, `#${tagFor(name)} `));
    input.current?.focus();
  };
  /** Pressing the project's name is the same as typing `#`, in place of the project that's there. */
  const chooseProject = () => {
    const rest = text.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (whole, _space, word: string) => (projectForTag(state, word) === undefined ? whole : "")).trimEnd();
    write(rest === "" ? "#" : `${rest} #`);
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
    >
      <div className="px-4 pt-4 pb-3">
        <textarea
          ref={input}
          rows={1}
          value={text}
          onChange={(event) => write(event.target.value.replaceAll("\n", " "))}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (match !== undefined && ((event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && (tag === "" || marked > 0)))) {
              event.preventDefault();
              complete(match.name);
            } else if (matches.length > 1 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              setMarked((Math.min(marked, matches.length - 1) + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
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
        {/* The padding leaves room for the focus ring, which this would cut off. */}
        <div className="no-scrollbar -m-1 flex min-w-0 flex-1 items-center overflow-x-auto p-1">
          {matches.length > 0 ? (
            matches.map((item) => (
              <Button key={item.id} variant="ghost" tabIndex={-1} aria-current={item === match || undefined} className="aria-current:bg-selected aria-current:text-foreground" ref={item === match ? showMarked : undefined} onClick={() => complete(item.name)}>
                <ProjectMark color={item.color} /> {item.name} {item === match && <Kbd>Tab</Kbd>}
              </Button>
            ))
          ) : (
            <Button variant="ghost" className="min-w-0 shrink" aria-label={`Project: ${project?.name ?? "none, goes to the Inbox"}`} onClick={chooseProject}>
              {project === undefined ? <StatusIcon place="inbox" /> : <ProjectMark color={project.color} />}
              <span className="truncate">{project?.name ?? "Inbox"}</span> <Kbd>#</Kbd>
            </Button>
          )}
        </div>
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
