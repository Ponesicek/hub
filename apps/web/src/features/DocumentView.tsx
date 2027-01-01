import type { NoteFormat, NoteVersion } from "@hub/contracts/model";
import { dayOf } from "@hub/domain/days";
import { backlinksTo, documentsOf, noteBody, noteVersions, pathTo, plainText, templatesOf, titleOf } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, Code, Ellipsis, Eye, FileText, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { Modal } from "~/components/form.tsx";
import { IconButton } from "~/components/icon-button.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { newDocument, removeDocument } from "../actions.ts";
import { authorName, hub, useHubState, useToday } from "../hub.ts";
import { noTaskOpen } from "../ui/cursor.ts";
import { clockTime, dayLabel } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { QuietField } from "../ui/QuietField.tsx";
import { sayDone, sayProblem } from "../ui/toast.ts";
import { Backlinks } from "./Backlinks.tsx";
import { DocumentBody, editsSource, focusEditor, setEditsSource } from "./DocumentBody.tsx";
import { DocumentMenuItems, DocumentTree, useOpenDocument } from "./DocumentList.tsx";
import { Empty, Page, PageTitle } from "./Page.tsx";
import { ShareDialog } from "./ShareDialog.tsx";
import { templates } from "./templates.ts";
import { useDocumentText } from "./useDocumentText.ts";

type OldVersion = NoteVersion & { readonly id: string };

export const History = ({ noteId, onClose }: { readonly noteId: string; readonly onClose: () => void }) => {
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
                  {dayLabel(dayOf(item.createdAt), today)}, {clockTime(item.createdAt)}
                  <span className="block text-xs text-fg-3">{index === 0 ? "Now" : item.author}</span>
                </button>
              </li>
            ))}
          </ul>
          <div>
            <pre className="max-h-[46vh] overflow-auto rounded-md border p-4 text-base font-sans whitespace-pre-wrap wrap-anywhere">
              {version === undefined ? "" : plainText(state, state.note.get(noteId) ?? { format: "markdown" }, version.body) || "Empty"}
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

const Step = ({ children }: { readonly children: ReactNode }) => (
  <>
    {children}
    <ChevronRight size={14} className="shrink-0 text-fg-4 max-md:hidden" />
  </>
);
const crumb = "flex min-w-0 shrink items-center gap-1.5 text-fg-3 hover:text-foreground max-md:hidden";

/** An empty document offers something to start from. */
const StartFrom = ({ onPick }: { readonly onPick: (body: string, format: NoteFormat) => void }) => {
  const state = useHubState();
  const own = useMemo(() => templatesOf(state), [state]);
  const choices = [
    ...own.map((note) => ({ id: note.id, name: titleOf(note), body: noteBody(state, note.id), format: note.format })),
    ...templates.map((item) => ({ id: item.name, ...item, format: "markdown" as const })),
    { id: "html", name: "HTML", body: "", format: "html" as const },
  ];
  return (
    <div className="mt-6 flex flex-wrap items-center gap-1.5 text-fg-3">
      <span className="mr-1">Start from</span>
      {choices.map(({ id, name, body, format }) => <Button key={id} size="sm" variant="outline" onClick={() => onPick(body, format)}>{name}</Button>)}
    </div>
  );
};

export const DocumentView = ({ noteId }: { readonly noteId: string }) => {
  const state = useHubState();
  const navigate = useNavigate();
  const openDocument = useOpenDocument();
  const source = editsSource.use();
  const toChanges = useCallback((parents: ReadonlyArray<string>, body: string) => Rules.saveNote(noteId, parents, body, authorName(), Date.now()), [noteId]);
  const { text, edit, save } = useDocumentText(noteId, toChanges);
  const [showsHistory, setShowsHistory] = useState(false);
  const [shares, setShares] = useState(false);
  const closeHistory = useCallback(() => setShowsHistory(false), []);
  const note = state.note.get(noteId);
  const node = documentsOf(state).byId.get(noteId);
  const backlinks = useMemo(() => backlinksTo(state, { kind: "note", id: noteId }), [state, noteId]);
  // A new document starts at its name.
  const [isNew] = useState(note?.title === "" && text === "");
  const isHtml = note?.format === "html";
  const [showsCode, setShowsCode] = useState(isHtml && text === "");
  const readOnly = note?.projectId != null && state.project.get(note.projectId)?.status === "dropped";
  const write = () => {
    if (!isHtml) return focusEditor();
    if (readOnly) return;
    setShowsCode(true);
    requestAnimationFrame(focusEditor);
  };
  useKeys([
    ["edit", write, noTaskOpen],
    ["newDocument", () => note !== undefined && openDocument(newDocument(note.projectId, note.template ? null : note.id)), noTaskOpen],
  ]);

  if (note === undefined || note.deletedAt !== null || (node === undefined && !note.template)) {
    return <Page title={<PageTitle>Document</PageTitle>}><Empty title="This document isn’t here any more">If you deleted it, look in the bin.</Empty></Page>;
  }
  const project = note.projectId === null ? undefined : state.project.get(note.projectId);
  const path = pathTo(state, note);
  const around = path.at(-1);
  const leave = () => {
    if (around !== undefined) openDocument(around.id);
    else if (project !== undefined) void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    else void navigate({ to: "/documents" });
  };

  const startFrom = (body: string, format: NoteFormat) => {
    if (format === "html") {
      hub.act(Rules.setNoteFormat(noteId, format), "Made it an HTML page");
      setShowsCode(body === "");
    }
    if (body !== "") edit(body);
    // The editor for Markdown is still there until the next frame.
    else requestAnimationFrame(focusEditor);
  };
  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([plainText(state, note, text)], { type: isHtml ? "text/html" : "text/markdown" }));
    link.download = `${titleOf(note)}.${isHtml ? "html" : "md"}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  return (
    <Page
      title={
        <>
          <Step><Link to="/documents" className={crumb}>Documents</Link></Step>
          {project !== undefined && (
            <Step>
              <Link to="/projects/$projectId" params={{ projectId: project.id }} className={crumb}><ProjectMark color={project.color} /> <span className="truncate">{project.name}</span></Link>
            </Step>
          )}
          {note.template && <Step><span className="text-fg-3">Templates</span></Step>}
          {path.map((item) => <Step key={item.id}><Link to="/documents/$noteId" params={{ noteId: item.id }} className={crumb}><span className="truncate">{titleOf(item)}</span></Link></Step>)}
          <PageTitle>{titleOf(note)}</PageTitle>
        </>
      }
      actions={
        <>
          {isHtml && !readOnly && (
            <IconButton label={showsCode ? "Show the page" : "Edit the HTML"} onClick={() => setShowsCode(!showsCode)}>{showsCode ? <Eye /> : <Code />}</IconButton>
          )}
          {node !== undefined && !readOnly && <IconButton label="New page inside" shortcut="newDocument" onClick={() => openDocument(newDocument(note.projectId, noteId))}><Plus /></IconButton>}
          <DropdownMenu>
            <DropdownMenuTrigger render={<IconButton label="Document options"><Ellipsis /></IconButton>} />
            <DropdownMenuContent align="end">
              {!isHtml && <DropdownMenuItem onSelect={() => setEditsSource(!source)}>{source ? "Edit as a page" : "Edit as Markdown"}</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => { save(); setShowsHistory(true); }}>Older versions</DropdownMenuItem>
              <DropdownMenuItem onSelect={download}>Download as {isHtml ? "HTML" : "Markdown"}</DropdownMenuItem>
              {!note.template && <DropdownMenuItem onSelect={() => { save(); setShares(true); }}>Share</DropdownMenuItem>}
              <DropdownMenuSeparator />
              {node !== undefined ? (
                <DocumentMenuItems node={node} onRemoved={leave} />
              ) : (
                <DropdownMenuItem variant="destructive" onSelect={() => { removeDocument(note); leave(); }}>Delete template</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      <div className={`px-8 max-md:px-4 ${isHtml && !showsCode ? "flex min-h-full flex-col pt-6 pb-8 max-md:pt-4 max-md:pb-4" : "mx-auto max-w-190 pt-12 pb-[20vh] max-md:pt-6"}`}>
        <QuietField
          label="Document name"
          value={note.title}
          placeholder="Untitled"
          autoFocus={isNew}
          onEnter={write}
          onSave={(title) => hub.act(Rules.renameNote(noteId, title), "Renamed a document")}
          className="mb-4 text-title font-semibold tracking-[-0.018em]"
        />
        <DocumentBody noteId={noteId} projectId={note.projectId} text={text} onEdit={edit} label="Document" placeholder="Write something, or type / for more" readOnly={readOnly} showsCode={showsCode && !readOnly} />
        {text.trim() === "" && !readOnly && !note.template && !isHtml && noteVersions(state, noteId).length === 1 && <StartFrom onPick={startFrom} />}
        {node !== undefined && node.pages.length > 0 && (
          <section className="mt-10 border-t pt-4">
            <h2 className="mb-1 flex items-center gap-1.5 text-xs font-medium text-fg-3"><FileText size={13} /> Pages inside</h2>
            <div role="list" className="-mx-5"><DocumentTree nodes={node.pages} readOnly={readOnly} /></div>
          </section>
        )}
        <Backlinks links={backlinks} />
      </div>
      {shares && <ShareDialog noteId={noteId} onClose={() => setShares(false)} />}
      {showsHistory && <History noteId={noteId} onClose={closeHistory} />}
    </Page>
  );
};
