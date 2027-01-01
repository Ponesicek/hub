import { dayOf } from "@hub/domain/days";
import { newId } from "@hub/domain/ids";
import { noteVersions, plainMarkdown, plainText, titleOf } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { lazy, Suspense } from "react";

import { Button } from "~/components/ui/button.tsx";

import { addDocumentPicture, finish, reopen } from "../actions.ts";
import { authorName, hub, useHubState, useToday } from "../hub.ts";
import { clockTime, dayLabel } from "../ui/format.ts";
import { makeCell } from "../ui/store.ts";
import { say, sayDone } from "../ui/toast.ts";
import { HtmlPage } from "./HtmlPage.tsx";
import { useOpenTask } from "./TaskRow.tsx";

// Each editor is large, so it isn't part of what the hub starts with.
const loadEditor = () => import("./DocumentEditor.tsx");
const DocumentEditor = lazy(() => loadEditor().then((module) => ({ default: module.DocumentEditor })));
const SourceEditor = lazy(() => import("./SourceEditor.tsx").then((module) => ({ default: module.SourceEditor })));

/** Fetches the editor once the hub has nothing else to do, so that your first document opens at once, also offline. */
export const preloadEditor = (): void => {
  const load = () => void loadEditor().catch(() => undefined);
  if ("requestIdleCallback" in window) requestIdleCallback(load, { timeout: 5000 });
  else setTimeout(load, 2000);
};

/** Goes to the text. The first time, the editor may still be loading, so this waits for it. */
export const focusEditor = () => {
  const until = performance.now() + 5000;
  const look = () => {
    const editor = document.querySelector<HTMLElement>("#page [contenteditable='true']");
    if (editor !== null) editor.focus();
    // You may have gone somewhere else in the meantime.
    else if (performance.now() < until && document.activeElement === document.body) requestAnimationFrame(look);
  };
  look();
};

const SOURCE = "hub.source";
/** Whether this device edits documents as Markdown. */
export const editsSource = makeCell(localStorage.getItem(SOURCE) === "yes");
export const setEditsSource = (value: boolean): void => {
  localStorage.setItem(SOURCE, value ? "yes" : "no");
  editsSource.set(value);
};

const Conflict = ({ noteId }: { readonly noteId: string }) => {
  const state = useHubState();
  const today = useToday();
  const versions = noteVersions(state, noteId);
  const format = state.note.get(noteId)?.format ?? "markdown";
  const choose = (body: string, label: string) => {
    hub.act(Rules.resolveNote(state, noteId, body, authorName(), Date.now()), "Chose a version");
    sayDone(label);
  };
  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-md font-semibold">This was edited in two places</h2>
      <p className="mt-0.5 text-fg-3">{format === "html" ? "Both pages are here. Keep one; the other stays in the older versions." : "Both texts are here. Keep one, or keep both and tidy up afterwards."}</p>
      <div className="mt-4 grid gap-3 @2xl:grid-cols-2">
        {versions.map((version) => (
          <article key={version.id} className="flex flex-col rounded-md border bg-group p-3">
            <h3 className="font-medium">{version.author || "Unknown device"}</h3>
            <p className="text-xs text-fg-3">
              {dayLabel(dayOf(version.createdAt), today)}, {clockTime(version.createdAt)}
            </p>
            <pre className="my-3 max-h-96 flex-1 overflow-auto font-sans whitespace-pre-wrap wrap-anywhere">{plainText(state, { format }, version.body)}</pre>
            <Button variant="outline" onClick={() => choose(version.body, "Kept one text")}>Keep this one</Button>
          </article>
        ))}
      </div>
      {format !== "html" && (
        <Button className="mt-3" variant="outline" onClick={() => choose(versions.map((version) => version.body).join("\n\n---\n\n"), "Kept both texts")}>
          Keep both
        </Button>
      )}
    </section>
  );
};

interface DocumentBodyProps {
  readonly noteId: string;
  /** Where tasks written in it go. */
  readonly projectId: string | null;
  /** The big task whose plan it is. A line of it becomes a sub-task. */
  readonly bigTaskId?: string;
  readonly text: string;
  readonly onEdit: (text: string) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly readOnly?: boolean;
  /** Shows the code of an HTML document and not the page. */
  readonly showsCode?: boolean;
}

/** The text of a document or of a project's own page, in the editor this device uses. */
export const DocumentBody = ({ noteId, projectId, bigTaskId, text, onEdit, label, placeholder, readOnly = false, showsCode = false }: DocumentBodyProps) => {
  const state = useHubState();
  const open = useOpenTask();
  const source = editsSource.use();
  if (noteVersions(state, noteId).length > 1) return <Conflict noteId={noteId} />;
  const note = state.note.get(noteId);
  const isHtml = note?.format === "html";
  // A page that changed starts again from the beginning.
  if (isHtml && !showsCode) return <HtmlPage key={text} title={titleOf(note)} html={text} />;
  const Editor = (source || isHtml) && !readOnly ? SourceEditor : DocumentEditor;
  return (
    <Suspense fallback={<div aria-busy className="whitespace-pre-wrap text-base text-fg-3">{isHtml ? text : plainMarkdown(state, text)}</div>}>
      <Editor
        value={text}
        label={label}
        placeholder={placeholder}
        readOnly={readOnly}
        noteId={noteId}
        format={note?.format ?? "markdown"}
        onChange={onEdit}
        onTask={(title) => {
          const id = newId();
          hub.act(Rules.createTask(hub.store.state, { title, ...(bigTaskId === undefined ? { projectId, noteId } : { parentId: bigTaskId }) }, Date.now(), id));
          say(bigTaskId !== undefined ? "Added as a sub-task" : projectId === null ? "Added to the Inbox" : "Added to Next");
          return id;
        }}
        onToggle={(id) => {
          const task = hub.store.state.task.get(id);
          if (task === undefined) return;
          if (task.place === "done") reopen(task);
          else finish(task);
        }}
        onOpen={(id) => open(id)}
        onPicture={(file) => addDocumentPicture(noteId, file)}
      />
    </Suspense>
  );
};
