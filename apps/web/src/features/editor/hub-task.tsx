/** A line that is a task of the hub: `- [ ] Text ^id` in Markdown, and a chip after the text here. */
import { isCanceled } from "@hub/domain/state";
import { statusOf } from "@hub/domain/tasks";
import {
  type Editor,
  type ElementNode,
  correctionFacet,
  isElementNode,
  listSet,
  markdownRule,
  nodesBlock,
  nodesInsert,
  nodesMove,
  nodesRemove,
  nodeText,
  property,
  provide,
  schemaContribution,
  selectionGet,
} from "platejs";
import { type EditorElementProps, definePlugin, EditorElement, nodeView, useEditorReadOnly } from "platejs/react";

import { placeNames } from "~/components/status-icon.tsx";

import { useHubState } from "../../hub.ts";
import { useEditorActions } from "./context.ts";

const KEY = "hubTask";

interface MarkdownNode {
  type: string;
  value?: string;
  taskId?: string;
  checked?: boolean | null;
  children?: Array<MarkdownNode>;
}

/** Teaches the Markdown reader and writer about the id at the end of a task's line. */
export function remarkHubTask(this: { data: () => unknown }) {
  // oxlint-disable-next-line oxc/no-this-in-exported-function -- That's how remark plugins get their processor.
  const data = this.data() as { toMarkdownExtensions?: Array<unknown> };
  (data.toMarkdownExtensions ??= []).push({ handlers: { [KEY]: (node: MarkdownNode) => ` ^${node.taskId ?? ""}` } });
  const visit = (node: MarkdownNode, parent?: MarkdownNode): void => {
    const last = node.children?.at(-1);
    if (node.type === "paragraph" && parent?.type === "listItem" && typeof parent.checked === "boolean" && last?.type === "text") {
      const match = / \^([0-9a-z]{16})\s*$/.exec(last.value ?? "");
      if (match?.[1] !== undefined) {
        last.value = (last.value ?? "").slice(0, match.index);
        node.children?.push({ type: KEY, taskId: match[1] });
      }
    }
    for (const child of node.children ?? []) visit(child, node);
  };
  return (tree: unknown) => visit(tree as MarkdownNode);
}

/** The id of the task a line is, if it is one. */
export const taskIdOf = (block: ElementNode): string | undefined => {
  const found = block.children.find((child) => isElementNode(child) && child.type === KEY);
  return found === undefined ? undefined : String((found as { taskId?: unknown }).taskId ?? "");
};

const TaskChip = (props: EditorElementProps) => {
  const id = String((props.element as { taskId?: unknown }).taskId ?? "");
  const state = useHubState();
  const found = state.task.get(id);
  const { onOpen } = useEditorActions();
  const task = found?.deletedAt === null ? found : undefined;
  return (
    <EditorElement {...props} as="span">
      <button
        type="button"
        contentEditable={false}
        tabIndex={-1}
        disabled={task === undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onOpen(id)}
        className="ml-2 rounded-sm bg-selected px-1.5 align-[0.08em] text-xs leading-5 text-fg-3 select-none enabled:hover:text-foreground"
      >
        {task === undefined ? "Deleted" : placeNames[statusOf(state, task)]}
      </button>
      {props.children}
    </EditorElement>
  );
};

/** Turns the line with the cursor into a task. Says whether there was a line for it. */
export const lineToTask = (editor: Editor, createTask: (title: string) => string): boolean => {
  if (selectionGet(editor) === null) return false;
  const entry = nodesBlock(editor);
  if (entry === undefined || entry === null) return false;
  const [block, path] = entry as readonly [ElementNode, ReadonlyArray<number>];
  const title = nodeText(block).replace(/\s+/g, " ").trim();
  if (taskIdOf(block) !== undefined || title === "") return true;
  const taskId = createTask(title);
  editor.update({ history: "new-batch" }, (tx) => {
    listSet(tx, { type: "task", checked: false, at: path });
    nodesInsert(tx, { type: KEY, taskId, children: [{ text: "" }] } as never, { at: [...path, block.children.length] });
  });
  return true;
};

const isEmptyText = (node: unknown): boolean => (node as { text?: unknown }).text === "";

export const HubTaskKit = [
  definePlugin({
    key: KEY,
    build: () => [
      schemaContribution({ element: { inline: true, void: "inline", properties: { taskId: property.string() } } } as never, KEY),
      markdownRule(KEY, {
        node: KEY,
        decode: ({ node }: { node: MarkdownNode }) => ({ type: KEY, taskId: node.taskId, children: [{ text: "" }] }),
        encode: ({ node, preserve }: { node: { taskId?: string }; preserve?: (...keys: Array<string>) => void }) => {
          preserve?.("taskId");
          return { type: KEY, taskId: node.taskId };
        },
      } as never),
      // The id has to stay at the end of a task's line, or the line stops being the task. Typing after it moves it.
      provide(correctionFacet, {
        pluginKey: KEY,
        correct: ({ node, path, tx }) => {
          if (!isElementNode(node)) return;
          const at = node.children.findIndex((child) => isElementNode(child) && child.type === KEY);
          if (at === -1) return;
          if ((node as { listType?: unknown }).listType !== "task") nodesRemove(tx, { at: [...path, at] });
          else if (node.children.slice(at + 1).some((child) => !isEmptyText(child))) nodesMove(tx, { at: [...path, at], to: [...path, node.children.length - 1] });
        },
      }),
    ],
  }),
  nodeView({ component: TaskChip as never, hydrate: "eager", type: KEY }),
];

const mark =
  "grid size-3.5 place-items-center border-[1.5px] border-fg-3 text-white outline-none enabled:hover:border-primary aria-checked:border-primary aria-checked:bg-primary focus-visible:ring-2 focus-visible:ring-ring";

/** The box before a line: round for a task of the hub, which it finishes, and square for a plain checkbox. */
export const CheckMark = ({ block, checked, onCheck }: { readonly block: ElementNode; readonly checked: boolean; readonly onCheck: () => void }) => {
  const taskId = taskIdOf(block);
  const task = useHubState().task.get(taskId ?? "");
  const { onToggle } = useEditorActions();
  const readOnly = useEditorReadOnly();
  const isDone = taskId === undefined ? checked : task?.place === "done";
  const wasCanceled = task !== undefined && isCanceled(task);
  const name = nodeText(block).trim();
  return (
    <span contentEditable={false} className="absolute -left-6 flex h-[1lh] items-center select-none">
      <button
        type="button"
        role="checkbox"
        aria-checked={isDone && !wasCanceled}
        aria-label={`${wasCanceled ? "Canceled" : "Done"}: ${name || "empty line"}`}
        tabIndex={-1}
        disabled={readOnly || (taskId !== undefined && (task === undefined || task.deletedAt !== null))}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (taskId === undefined ? onCheck() : onToggle(taskId))}
        className={`${mark} relative after:absolute after:-inset-2 ${taskId === undefined ? "rounded-[3px]" : "rounded-full"} ${wasCanceled ? "border-fg-4 bg-fg-4 text-background" : ""}`}
      >
        {isDone && (
          <svg viewBox="1.5 1.5 11 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="size-full" aria-hidden>
            <path d={wasCanceled ? "m4.9 4.9 4.2 4.2m0-4.2-4.2 4.2" : "m4.4 7.2 1.8 1.8 3.5-3.7"} />
          </svg>
        )}
      </button>
    </span>
  );
};

/** Whether a line shows as over, for its text. */
export const useIsDone = (block: ElementNode): boolean => {
  const taskId = taskIdOf(block);
  const task = useHubState().task.get(taskId ?? "");
  return taskId === undefined ? (block as { checked?: unknown }).checked === true : task?.place === "done";
};
