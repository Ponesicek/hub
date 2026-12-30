import type { NoteVersion } from "@hub/contracts/model";
import { dayOf } from "@hub/domain/days";
import { noteVersions, plainMarkdown } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { newId } from "@hub/domain/ids";
import { useNavigate } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Modal } from "~/components/form.tsx";
import { IconButton } from "~/components/icon-button.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { finish, reopen } from "../actions.ts";
import { authorName, hub, useHubState, useToday } from "../hub.ts";
import { noTaskOpen } from "../ui/cursor.ts";
import { clockTime, relativeDay } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { QuietField } from "../ui/QuietField.tsx";
import { say, sayDone, sayProblem } from "../ui/toast.ts";
import { NoteEditor } from "./NoteEditor.tsx";
import { Empty, Page, PageTitle } from "./Page.tsx";
import { Crumbs } from "./ProjectView.tsx";
import { useOpenTask } from "./TaskRow.tsx";

const SAVE_AFTER_MS = 900;

/**
 * Keeps the text you type and saves it on top of the version you started from. If another device
 * saved in the meantime, both texts survive and the note shows them side by side.
 */
const useNoteText = (noteId: string) => {
  const state = useHubState();
  const [current] = noteVersions(state, noteId);
  const [text, setText] = useState(current?.body ?? "");
  const [base, setBase] = useState<ReadonlyArray<string>>(current === undefined ? [] : [current.id]);
  const [dirty, setDirty] = useState(false);

  // Nothing unsaved here, so follow what other devices write.
  if (!dirty && current !== undefined && !(base.length === 1 && base[0] === current.id)) {
    setBase([current.id]);
    setText(current.body);
  }

  const save = useCallback(() => {
    if (!dirty) return;
    const changes = Rules.saveNote(noteId, base, text, authorName(), Date.now());
    hub.act(changes);
    setBase(changes.map((change) => change.id));
    setDirty(false);
  }, [dirty, noteId, base, text]);

  const latest = useRef(save);
  useLayoutEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    if (!dirty) return undefined;
    const timer = setTimeout(save, SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [dirty, save]);
  useEffect(() => {
    const flush = () => latest.current();
    window.addEventListener("pagehide", flush);
    window.addEventListener("blur", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("blur", flush);
      flush();
    };
  }, []);

  return {
    text,
    save,
    edit: (next: string) => {
      setText(next);
      setDirty(true);
    },
  };
};

const Conflict = ({ noteId }: { readonly noteId: string }) => {
  const state = useHubState();
  const today = useToday();
  const versions = noteVersions(state, noteId);
  const choose = (body: string, label: string) => {
    hub.act(Rules.resolveNote(state, noteId, body, authorName(), Date.now()), "Chose a version");
    sayDone(label);
  };
  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-md font-semibold">This note was edited in two places</h2>
      <p className="mt-0.5 text-fg-3">Both texts are here. Keep one, or keep both and tidy up afterwards.</p>
      <div className="mt-4 grid gap-3 @2xl:grid-cols-2">
        {versions.map((version) => (
          <article key={version.id} className="flex flex-col rounded-md border bg-group p-3">
            <h3 className="font-medium">{version.author || "Unknown device"}</h3>
            <p className="text-xs text-fg-3">
              {relativeDay(dayOf(version.createdAt), today)}, {clockTime(version.createdAt)}
            </p>
            <pre className="my-3 max-h-96 flex-1 overflow-auto font-sans whitespace-pre-wrap wrap-anywhere">{plainMarkdown(state, version.body)}</pre>
            <Button variant="outline" onClick={() => choose(version.body, "Kept one text")}>Keep this one</Button>
          </article>
        ))}
      </div>
      <Button className="mt-3" variant="outline" onClick={() => choose(versions.map((version) => version.body).join("\n\n---\n\n"), "Kept both texts")}>
        Keep both
      </Button>
    </section>
  );
};

type OldVersion = NoteVersion & { readonly id: string };

const History = ({ noteId, onClose }: { readonly noteId: string; readonly onClose: () => void }) => {
  const state = useHubState();
  const today = useToday();
  const [versions, setVersions] = useState<ReadonlyArray<OldVersion> | null>(null);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    hub
      .call((rpc) => rpc.NoteHistory({ noteId }))
      .then(setVersions)
      .catch((error: unknown) => {
        sayProblem(error);
        onClose();
      });
  }, [noteId, onClose]);
  const version = versions?.[shown];
  return (
    <Modal onClose={onClose} title="Older versions" className="max-w-4xl">
      {versions === null ? (
        <p className="py-10 text-center text-fg-3">Loading</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-[13rem_1fr]">
          <ul className="max-h-40 overflow-y-auto md:max-h-[52vh]">
            {versions.map((item, index) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={index === shown}
                  onClick={() => setShown(index)}
                  className={`w-full rounded-md px-2.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring ${index === shown ? "bg-selected" : "text-fg-2"}`}
                >
                  {relativeDay(dayOf(item.createdAt), today)}, {clockTime(item.createdAt)}
                  <span className="block text-xs text-fg-3">{index === 0 ? "Now" : item.author}</span>
                </button>
              </li>
            ))}
          </ul>
          <div>
            <pre className="max-h-[46vh] overflow-auto rounded-md border p-4 text-base font-sans whitespace-pre-wrap wrap-anywhere">
              {version === undefined ? "" : plainMarkdown(state, version.body) || "Empty"}
            </pre>
            {version !== undefined && shown > 0 && (
              <Button
                className="mt-3"
                onClick={() => {
                  hub.act(Rules.resolveNote(state, noteId, version.body, authorName(), Date.now()), "Brought back an older version");
                  sayDone("Brought back");
                  onClose();
                }}
              >
                Bring this one back
              </Button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
};

export const NoteView = ({ projectId, noteId }: { readonly projectId: string; readonly noteId: string }) => {
  const state = useHubState();
  const navigate = useNavigate();
  const open = useOpenTask();
  const { text, edit, save } = useNoteText(noteId);
  const [showsHistory, setShowsHistory] = useState(false);
  useKeys([["edit", () => document.querySelector<HTMLElement>(".cm-content")?.focus(), noTaskOpen]]);
  const closeHistory = useCallback(() => setShowsHistory(false), []);
  const project = state.project.get(projectId);
  const note = state.note.get(noteId);
  if (note === undefined || note.deletedAt !== null || project === undefined) {
    return <Page title={<PageTitle>Note</PageTitle>}><Empty title="This note isn’t here any more">If you deleted it, look in the bin.</Empty></Page>;
  }

  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([plainMarkdown(state, text)], { type: "text/markdown" }));
    link.download = `${note.title || "Note"}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  return (
    <Page
      title={<Crumbs project={project}><PageTitle>{note.title}</PageTitle></Crumbs>}
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton label="Note options"><Ellipsis /></IconButton>} />
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => { save(); setShowsHistory(true); }}>Older versions</DropdownMenuItem>
            <DropdownMenuItem onSelect={download}>Download as Markdown</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                save();
                hub.act(Rules.removeNote(noteId, Date.now()), `Deleted ${note.title}`);
                sayDone("Moved to the bin");
                void navigate({ to: "/projects/$projectId", params: { projectId } });
              }}
            >
              Delete note
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      <div className="mx-auto max-w-180 px-8 pt-12 max-md:px-4 max-md:pt-6">
      <QuietField
        label="Note name"
        value={note.title}
        required
        onSave={(title) => hub.act(Rules.renameNote(noteId, title), "Renamed a note")}
        className="mb-4 text-title font-semibold tracking-[-0.018em]"
      />
      {noteVersions(state, noteId).length > 1 ? (
        <Conflict noteId={noteId} />
      ) : (
        <NoteEditor
          value={text}
          onChange={edit}
          onTask={(title) => {
            const id = newId();
            hub.act(Rules.createTask(hub.store.state, { title, projectId, noteId }, Date.now(), id));
            say("Added to Next");
            return id;
          }}
          onToggle={(id) => {
            const task = hub.store.state.task.get(id);
            if (task === undefined) return;
            if (task.place === "done") reopen(task);
            else finish(task);
          }}
          onOpen={(id) => open(id)}
        />
      )}
      </div>
      {showsHistory && <History noteId={noteId} onClose={closeHistory} />}
    </Page>
  );
};
