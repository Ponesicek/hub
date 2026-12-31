/** How each kind of block looks. Plate keeps the document; these draw it in the hub's style. */
import { linkName, parseTarget } from "@hub/domain/notes";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRight, FileText, FileX } from "lucide-react";
import { type Editor, type ElementNode, DetailsPlugin, detailsSetOpen, listMarker, nodesSet } from "platejs";
import { type EditorElementProps, EditorElement, useEditor, useElementSelected, useViewStore } from "platejs/react";
import { useId, type ReactNode } from "react";

import { ProjectMark } from "~/components/project-mark.tsx";

import { hub, useHubState } from "../../hub.ts";
import { TaskIcon } from "../TaskIcon.tsx";
import { useEditorActions } from "./context.ts";
import { CheckMark, useIsDone } from "./hub-task.tsx";
import { TableTools } from "./TableTools.tsx";

const headings: Readonly<Record<number, string>> = {
  1: "mt-7 mb-1 text-[1.25rem] leading-7 font-semibold tracking-[-0.014em]",
  2: "mt-6 mb-1 text-[1.0625rem] leading-6.5 font-semibold tracking-[-0.012em]",
  3: "mt-5 mb-0.5 text-base font-semibold",
};
export const paragraphSpec = { tag: "div", className: "py-1" };
export const headingSpec = ({ level = 1 }: { readonly level?: number }) => ({ tag: `h${level}`, className: headings[level] ?? "mt-4 mb-0.5 text-base font-medium text-fg-2" });
export const quoteSpec = { tag: "blockquote", className: "my-2 border-l-2 border-border-strong pl-4 text-fg-2" };
export const ruleSpec = { tag: "div", className: "my-4 py-1 [&_hr]:border-t" };
export const codeSpec = { tag: "code", className: "rounded-sm bg-selected px-1 py-0.5 font-mono text-[0.88em]" };

// ---- Lists --------------------------------------------------------------------------------------

interface ListItemProps {
  readonly editor: Editor;
  readonly element: ElementNode & { readonly listType?: string; readonly checked?: boolean };
  readonly children: ReactNode;
}

const CheckLine = ({ editor, element, children }: ListItemProps) => {
  const isDone = useIsDone(element);
  return (
    <div className={cn("relative", isDone && "text-fg-3")}>
      <CheckMark block={element} checked={element.checked === true} onCheck={() => editor.update({ history: "new-batch" }, (tx) => nodesSet(tx, { checked: element.checked !== true }, { at: element as never }))} />
      {children}
    </div>
  );
};

const bullets = ["•", "◦", "▪"];

const MarkedLine = ({ editor, element, children }: ListItemProps) => {
  const depth = Math.max(1, Number((element as { indent?: unknown }).indent ?? 1));
  const label = element.listType === "numbered" ? (listMarker(editor, element)?.label ?? "1.") : bullets[(depth - 1) % bullets.length];
  return (
    <div className="relative">
      <span contentEditable={false} aria-hidden className={cn("absolute right-full h-[1lh] pr-2 whitespace-nowrap text-fg-3 tabular-nums select-none", element.listType === "bulleted" && "pr-2.5")}>{label}</span>
      {children}
    </div>
  );
};

/** Puts the bullet, number or box before a line of a list. */
export const ListLine = ({ element }: ListItemProps) => {
  if (element.listType === undefined) return undefined;
  return element.listType === "task" ? CheckLine : MarkedLine;
};

// ---- Links --------------------------------------------------------------------------------------

export const WebLink = (props: EditorElementProps) => {
  const { url } = props.element as { url?: string };
  const safe = url !== undefined && /^(https?:|mailto:)/i.test(url) ? url : undefined;
  return (
    <EditorElement
      {...props}
      as="a"
      attributes={{ ...props.attributes, href: safe, target: "_blank", rel: "noreferrer" } as never}
      className="cursor-pointer text-accent-text underline decoration-accent-text/35 underline-offset-2 hover:decoration-accent-text"
      onClick={(event: { preventDefault: () => void }) => {
        event.preventDefault();
        if (safe !== undefined && window.getSelection()?.isCollapsed !== false) window.open(safe, "_blank", "noopener,noreferrer");
      }}
    />
  );
};

const LinkedTask = ({ id }: { readonly id: string }) => {
  const task = useHubState().task.get(id);
  return task === undefined ? null : <TaskIcon task={task} />;
};

/** A link to a document, a task or a project, always with its name of today. */
export const HubLink = (props: EditorElementProps) => {
  const { ref, alias } = props.element as { ref?: string; alias?: string };
  const state = useHubState();
  const navigate = useNavigate();
  const isSelected = useElementSelected();
  const { onOpen } = useEditorActions();
  const target = parseTarget(ref ?? "");
  const name = target === undefined ? undefined : linkName(state, target);
  // Someone may write double brackets without meaning a link of ours.
  const isOurs = target !== undefined && (name !== undefined || alias !== undefined);
  const go = () => {
    if (target === undefined || name === undefined) return;
    if (target.kind === "task") onOpen(target.id);
    else if (target.kind === "project") void navigate({ to: "/projects/$projectId", params: { projectId: target.id } });
    else void navigate({ to: "/documents/$noteId", params: { noteId: target.id } });
  };
  return (
    <EditorElement {...props} as="span">
      {isOurs ? (
        <span
          role="link"
          tabIndex={-1}
          contentEditable={false}
          title={name === undefined ? "This isn’t there any more" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={go}
          className={cn(
            "inline-flex max-w-full items-baseline gap-1 rounded-sm px-0.5 font-medium [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:self-center",
            name === undefined ? "text-fg-4 line-through" : "cursor-pointer underline decoration-border-strong underline-offset-3 hover:bg-hover",
            isSelected && "bg-selected",
          )}
        >
          {name === undefined ? (
            <FileX className="text-fg-4" />
          ) : target.kind === "task" ? (
            <LinkedTask id={target.id} />
          ) : target.kind === "project" ? (
            <span className="self-center"><ProjectMark color={state.project.get(target.id)?.color} /></span>
          ) : (
            <FileText className="text-fg-3" />
          )}
          <span>{name ?? alias}</span>
        </span>
      ) : (
        <span contentEditable={false}>{`[[${ref ?? ""}${alias === undefined ? "" : `|${alias}`}]]`}</span>
      )}
      {props.children}
    </EditorElement>
  );
};

// ---- Pictures, code, tables and sections --------------------------------------------------------

export const Picture = (props: EditorElementProps) => {
  const { url = "", alt = "" } = props.element as { url?: string; alt?: string };
  const isSelected = useElementSelected();
  const hash = /^\/api\/files\/([0-9a-f]{64})$/.exec(url)?.[1];
  // Pictures from elsewhere aren't loaded: the hub's pages only show its own.
  const source = hash === undefined ? undefined : hub.pictureUrl(hash);
  return (
    <EditorElement {...props} as="figure" className="my-3">
      <div contentEditable={false} className="select-none">
        {source === undefined ? (
          <a href={/^https?:/i.test(url) ? url : undefined} target="_blank" rel="noreferrer" className="text-accent-text underline">{alt || url || "Picture"}</a>
        ) : (
          <img src={source} alt={alt || "Picture"} loading="lazy" className={cn("max-h-[32rem] max-w-full rounded-md border", isSelected && "ring-2 ring-ring")} />
        )}
      </div>
      {props.children}
    </EditorElement>
  );
};

export const CodeBlock = (props: EditorElementProps) => (
  <EditorElement {...props} as="pre" className="my-2 overflow-x-auto rounded-md border bg-group px-3.5 py-2.5 font-mono text-sm leading-5.5 [tab-size:2]" spellCheck={false}>
    <code>{props.children}</code>
  </EditorElement>
);

export const Table = (props: EditorElementProps) => (
  <EditorElement {...props} as="div" className="my-3">
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full border-collapse text-sm"><tbody>{props.children}</tbody></table>
    </div>
    <TableTools table={props.element} />
  </EditorElement>
);
export const TableRow = (props: EditorElementProps) => <EditorElement {...props} as="tr" className="border-b last:border-b-0" />;
export const TableCell = (props: EditorElementProps) => {
  const isHeader = Boolean((props.element as { header?: unknown }).header);
  return <EditorElement {...props} as={isHeader ? "th" : "td"} className={cn("min-w-20 border-r px-2.5 py-1 text-left align-top font-normal last:border-r-0", isHeader && "bg-group font-medium")} />;
};

/** A section you can fold away. It starts folded, on every device. */
export const Section = (props: EditorElementProps) => {
  const { element } = props;
  const { slots } = props as unknown as { slots: { children: (range: { from: number; to: number }) => ReactNode; contentBoundary: (options: Record<string, unknown>) => ReactNode } };
  const editor = useEditor();
  const key = editor.key(element as never);
  const isOpen = useViewStore(DetailsPlugin as never, ((state: { openKeys: ReadonlySet<unknown> }) => key !== undefined && state.openKeys.has(key)) as never) as unknown as boolean;
  const bodyId = useId();
  const setOpen = (value: boolean) => key !== undefined && detailsSetOpen(editor as never, key as never, value);
  return (
    <EditorElement {...props} className="relative my-1 pl-6">
      <button
        type="button"
        contentEditable={false}
        tabIndex={-1}
        aria-controls={bodyId}
        aria-expanded={isOpen}
        aria-label={isOpen ? "Fold this section" : "Open this section"}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(!isOpen)}
        className="absolute top-1 left-0 grid h-6 w-5 place-items-center rounded-sm text-fg-3 outline-none select-none hover:bg-hover hover:text-foreground"
      >
        <ChevronRight size={14} className={cn("transition-transform", isOpen && "rotate-90")} />
      </button>
      {slots.children({ from: 0, to: 0 })}
      <div hidden={!isOpen} id={bodyId}>
        {element.children.length > 1 &&
          slots.contentBoundary({
            copyPolicy: "model",
            mounted: isOpen,
            onMaterialize: () => setOpen(true),
            reason: "app-collapse",
            renderPlaceholder: () => null,
            scope: { from: 1, to: element.children.length - 1, type: "children" },
            selectionPolicy: "skip",
          })}
      </div>
    </EditorElement>
  );
};
export const SectionTitle = (props: EditorElementProps) => <EditorElement {...props} as="div" className="py-1 font-medium" />;
