import { dayOf } from "@hub/domain/days";
import { titleOf, type DocumentNode } from "@hub/domain/notes";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, Ellipsis, FileCode, FileText, Files, Plus } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { dialog, newDocument, removeDocument, saveAsTemplate } from "../actions.ts";
import { useToday } from "../hub.ts";
import { dayLabel } from "../ui/format.ts";
import { makeCell } from "../ui/store.ts";

/** Documents whose pages you've folded away, until you reload. */
const folded = makeCell<ReadonlySet<string>>(new Set());

export const useOpenDocument = () => {
  const navigate = useNavigate();
  return (noteId: string) => void navigate({ to: "/documents/$noteId", params: { noteId } });
};

/** What you can do with a document, wherever it's shown. */
export const DocumentMenuItems = ({ node, onRemoved }: { readonly node: DocumentNode; readonly onRemoved?: () => void }) => {
  const open = useOpenDocument();
  return (
    <>
      <DropdownMenuItem onSelect={() => open(newDocument(node.note.projectId, node.note.id))}>New page inside</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => dialog.set({ type: "move-document", noteId: node.note.id })}>Move to…</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => saveAsTemplate(node.note)}>Save as a template</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        onSelect={() => {
          removeDocument(node.note);
          onRemoved?.();
        }}
      >
        {node.pages.length === 0 ? "Delete" : "Delete with its pages"}
      </DropdownMenuItem>
    </>
  );
};

interface RowProps {
  readonly id: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly depth?: number;
  /** Before the name: folds the pages inside away. */
  readonly fold?: ReactNode;
  readonly at?: number;
  readonly children?: ReactNode;
}

/** One line in a list of documents. The whole line opens it. */
export const DocumentRow = ({ id, title, icon, depth = 0, fold, at, children }: RowProps) => {
  const today = useToday();
  const open = useOpenDocument();
  return (
    <div role="listitem" className="group relative mx-2 flex h-9 items-center gap-2 rounded-md pr-2 pl-3 pointed:bg-hover max-md:h-12 max-md:pl-2" style={{ paddingLeft: `calc(0.75rem + ${depth * 1.375}rem)` }}>
      {icon}
      <button
        type="button"
        data-row={id}
        onClick={() => open(id)}
        className="min-w-0 scroll-my-9 truncate text-left font-medium outline-none after:absolute after:inset-0 after:rounded-md focus:after:bg-hover keyed:after:bg-selected keyed:after:inset-ring keyed:after:inset-ring-fg-4/50"
      >
        {title}
      </button>
      {fold}
      <span className="flex-1" />
      {at !== undefined && <span className="shrink-0 text-xs text-fg-3">{dayLabel(dayOf(at), today)}</span>}
      {children !== undefined && <span className="relative z-10 flex items-center">{children}</span>}
    </div>
  );
};

interface TreeProps {
  readonly nodes: ReadonlyArray<DocumentNode>;
  readonly depth?: number;
  readonly readOnly?: boolean;
}

/** Documents, with the pages inside each one under it. */
export const DocumentTree = ({ nodes, depth = 0, readOnly = false }: TreeProps) => {
  const closed = folded.use();
  const open = useOpenDocument();
  return nodes.map((node) => {
    const { note, pages, editedAt } = node;
    const title = titleOf(note);
    const Icon = pages.length > 0 ? Files : note.format === "html" ? FileCode : FileText;
    const isFolded = closed.has(note.id);
    const toggle = () => {
      const next = new Set(closed);
      if (!next.delete(note.id)) next.add(note.id);
      folded.set(next);
    };
    return (
      <div key={note.id} role="presentation">
        <DocumentRow
          id={note.id}
          title={title}
          depth={depth}
          at={editedAt}
          icon={<Icon size={14} strokeWidth={1.75} className="shrink-0 text-fg-3" />}
          fold={
            pages.length > 0 && (
              <IconButton label={isFolded ? `Show the pages in ${title}` : `Hide the pages in ${title}`} size="icon-sm" aria-expanded={!isFolded} className="relative z-10 text-fg-4 aria-expanded:bg-transparent aria-expanded:text-fg-4" onClick={toggle}>
                <ChevronRight className={isFolded ? "" : "rotate-90"} />
              </IconButton>
            )
          }
        >
          {!readOnly && (
            <>
              <IconButton label={`New page in ${title}`} size="icon-sm" className="hidden reveal:inline-flex pointer-coarse:hidden" onClick={() => open(newDocument(note.projectId, note.id))}><Plus /></IconButton>
              <DropdownMenu>
                <DropdownMenuTrigger render={<IconButton label={`Options for ${title}`} size="icon-sm"><Ellipsis /></IconButton>} />
                <DropdownMenuContent align="end"><DocumentMenuItems node={node} /></DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </DocumentRow>
        {!isFolded && pages.length > 0 && <DocumentTree nodes={pages} depth={depth + 1} readOnly={readOnly} />}
      </div>
    );
  });
};
