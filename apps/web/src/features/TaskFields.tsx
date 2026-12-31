import * as Rules from "@hub/domain/rules";
import type { TaskRec } from "@hub/domain/views";
import { ImagePlus, Link2, X } from "lucide-react";
import { useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Input } from "~/components/ui/input.tsx";

import { addPictures, picturesFrom } from "../actions.ts";
import { hub } from "../hub.ts";
import { QuietField } from "../ui/QuietField.tsx";
import { sayProblem } from "../ui/toast.ts";
import { Pictures } from "./Pictures.tsx";

/** Lets a whole area take pasted and dropped pictures for a task. */
export const pictureHandlers = (taskId: string) => ({
  onPaste: (event: ClipboardEvent) => {
    const pictures = picturesFrom(event.clipboardData);
    if (pictures.length === 0) return;
    event.preventDefault();
    void addPictures(taskId, pictures);
  },
  onDragOver: (event: DragEvent) => event.preventDefault(),
  onDrop: (event: DragEvent) => {
    event.preventDefault();
    void addPictures(taskId, picturesFrom(event.dataTransfer));
  },
});

const saveLinks = (task: TaskRec, links: ReadonlyArray<string>) => hub.act(Rules.editTask(task.id, { links }), "Changed links");

/** The web addresses kept with a task. */
export const TaskLinks = ({ task }: { readonly task: TaskRec }) =>
  task.links.length > 0 && (
    <ul className="mt-3">
      {task.links.map((link) => (
        <li key={link} className="group -mx-2 flex h-8 items-center gap-2 rounded-md px-2 hover:bg-hover pointer-coarse:h-11">
          <Link2 size={15} className="shrink-0 text-fg-3" />
          <a href={link} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-fg-2 hover:text-foreground hover:underline">
            {link.replace(/^https?:\/\/(www\.)?/, "")}
          </a>
          <IconButton label="Remove link" size="icon-sm" className="hidden reveal:inline-flex" onClick={() => saveLinks(task, task.links.filter((item) => item !== link))}>
            <X />
          </IconButton>
        </li>
      ))}
    </ul>
  );

/** A task's own content: its name, details, links and pictures, all edited in place. */
export const TaskFields = ({ task, plan }: { readonly task: TaskRec; /** Instead of the details, for a big task. */ readonly plan?: ReactNode }) => {
  const [addsLink, setAddsLink] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  return (
    <>
      <QuietField
        key={`${task.id}-title`}
        label="Task name"
        value={task.title}
        required
        onSave={(title) => hub.act(Rules.editTask(task.id, { title }), "Renamed a task")}
        className="text-title font-semibold tracking-[-0.018em]"
      />
      {plan ?? <QuietField
        key={`${task.id}-details`}
        label="Details"
        value={task.details}
        multiline
        placeholder="Add details…"
        onSave={(details) => hub.act(Rules.editTask(task.id, { details }), "Changed details")}
        className="mt-2 min-h-12 text-base text-fg-2"
      />}
      <Pictures taskId={task.id} />
      <TaskLinks task={task} />
      {addsLink && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const text = String(new FormData(event.currentTarget).get("link") ?? "").trim();
            const link = /^https?:\/\//i.test(text) ? text : `https://${text}`;
            if (text !== "" && !URL.canParse(link)) return sayProblem("That isn't a web address.");
            if (text !== "") saveLinks(task, [...new Set([...task.links, link])]);
            setAddsLink(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setAddsLink(false);
          }}
        >
          {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- The field appears because you asked for it. */}
          <Input name="link" autoFocus aria-label="Web address" placeholder="Paste a web address" />
          <Button type="submit" variant="outline" className="h-8">Add</Button>
        </form>
      )}
      <div className="mt-2 -ml-1.5 flex gap-0.5">
        <IconButton label="Add a link" onClick={() => setAddsLink(true)}><Link2 /></IconButton>
        <IconButton label="Add a picture" onClick={() => files.current?.click()}><ImagePlus /></IconButton>
        <input
          ref={files}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          multiple
          hidden
          onChange={(event) => {
            void addPictures(task.id, [...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </div>
    </>
  );
};
