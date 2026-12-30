import type { NoteVersion } from "@hub/contracts/model";
import { dayOf } from "@hub/domain/days";
import { noteVersions, plainMarkdown } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { newId } from "@hub/domain/ids";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, Ellipsis } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { finish, reopen } from "../actions.ts";
import { authorName, hub, useHubState, useToday } from "../hub.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { clockTime, relativeDay } from "../ui/format.ts";
import { Menu, MenuItem, MenuLine } from "../ui/Menu.tsx";
import { QuietField } from "../ui/QuietField.tsx";
import { say, sayDone, sayProblem } from "../ui/Toast.tsx";
import { NoteEditor } from "./NoteEditor.tsx";
import { Empty } from "./Page.tsx";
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
    <section className="rounded-2xl border border-line p-4 md:p-6">
      <h2 className="text-xl font-bold">This note was edited in two places</h2>
      <p className="mt-1 max-w-prose text-muted">Both texts are here. Keep one, or keep both and tidy up afterwards.</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {versions.map((version) => (
          <article key={version.id} className="flex flex-col rounded-xl bg-surface p-4">
            <h3 className="font-bold">{version.author || "Unknown device"}</h3>
            <p className="text-sm text-muted">
              {relativeDay(dayOf(version.createdAt), today)}, {clockTime(version.createdAt)}
            </p>
            <pre className="my-3 max-h-96 flex-1 overflow-auto font-sans whitespace-pre-wrap wrap-anywhere">{plainMarkdown(state, version.body)}</pre>
            <Button onClick={() => choose(version.body, "Kept one text")}>Keep this one</Button>
          </article>
        ))}
      </div>
      <Button className="mt-4" onClick={() => choose(versions.map((version) => version.body).join("\n\n---\n\n"), "Kept both texts")}>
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
    <Dialog open onClose={onClose} title="Older versions" wide>
      {versions === null ? (
        <p className="py-10 text-center text-muted">Loading</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
          <ul className="max-h-40 overflow-y-auto md:max-h-[52vh]">
            {versions.map((item, index) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={index === shown}
                  onClick={() => setShown(index)}
                  className={`w-full rounded-lg px-3 py-2 text-left hover:bg-hover ${index === shown ? "bg-hover font-semibold" : ""}`}
                >
                  {relativeDay(dayOf(item.createdAt), today)}, {clockTime(item.createdAt)}
                  <span className="block text-sm font-normal text-muted">{index === 0 ? "Now" : item.author}</span>
                </button>
              </li>
            ))}
          </ul>
          <div>
            <pre className="max-h-[46vh] overflow-auto rounded-xl bg-bg p-4 font-sans whitespace-pre-wrap wrap-anywhere">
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
    </Dialog>
  );
};

export const NoteView = ({ projectId, noteId }: { readonly projectId: string; readonly noteId: string }) => {
  const state = useHubState();
  const navigate = useNavigate();
  const open = useOpenTask();
  const { text, edit, save } = useNoteText(noteId);
  const [showsHistory, setShowsHistory] = useState(false);
  const closeHistory = useCallback(() => setShowsHistory(false), []);
  const project = state.project.get(projectId);
  const note = state.note.get(noteId);
  if (note === undefined || note.deletedAt !== null || project === undefined) {
    return <div className="mx-auto max-w-3xl px-4 pt-10"><Empty>This note isn't here any more. If you deleted it, look in the bin.</Empty></div>;
  }

  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([plainMarkdown(state, text)], { type: "text/markdown" }));
    link.download = `${note.title || "Note"}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-4 pb-24 md:px-8 md:pt-8">
      <div className="mb-4 flex items-center justify-between">
        <Link to="/projects/$projectId" params={{ projectId }} className="-ml-2 flex min-h-9 items-center gap-1 rounded-lg pr-3 pl-1 text-muted hover:bg-hover hover:text-ink">
          <ChevronLeft size={18} /> {project.name}
        </Link>
        <Menu trigger={<IconButton label="More"><Ellipsis size={19} /></IconButton>}>
          <MenuItem onSelect={() => { save(); setShowsHistory(true); }}>Older versions</MenuItem>
          <MenuItem onSelect={download}>Download as Markdown</MenuItem>
          <MenuLine />
          <MenuItem
            danger
            onSelect={() => {
              save();
              hub.act(Rules.removeNote(noteId, Date.now()), `Deleted ${note.title}`);
              sayDone("Moved to the bin");
              void navigate({ to: "/projects/$projectId", params: { projectId } });
            }}
          >
            Delete note
          </MenuItem>
        </Menu>
      </div>
      <QuietField
        label="Note name"
        value={note.title}
        required
        onSave={(title) => hub.act(Rules.renameNote(noteId, title), "Renamed a note")}
        className="mb-4 font-display text-3xl leading-tight font-bold tracking-tight"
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
      {showsHistory && <History noteId={noteId} onClose={closeHistory} />}
    </div>
  );
};
