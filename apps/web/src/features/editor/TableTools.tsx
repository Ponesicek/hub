import { Minus, Plus, Trash2 } from "lucide-react";
import { type ElementNode, nodesAbove, selectionGet } from "platejs";
import { useEditor, useEditorReadOnly, useEditorSelector } from "platejs/react";
import { tableInsertColumn, tableInsertRow, tableRemove, tableRemoveColumn, tableRemoveRow } from "platejs/table";

const button = "flex h-6 items-center gap-1 rounded-sm px-1.5 hover:bg-hover hover:text-foreground pointer-coarse:h-9 [&>svg]:size-3";

/** What you can do with the table the cursor is in. */
export const TableTools = ({ table }: { readonly table: ElementNode }) => {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const isInside = useEditorSelector((current) => {
    const at = selectionGet(current);
    return at !== null && nodesAbove(current, { at, match: (node: unknown) => node === table } as never) !== undefined;
  }, { dependsOn: ["document", "selection"] } as never);
  if (!isInside || readOnly) return null;
  const actions = [
    ["Row", <Plus key="i" />, "Add a row", () => tableInsertRow(editor)],
    ["Column", <Plus key="i" />, "Add a column", () => tableInsertColumn(editor)],
    ["Row", <Minus key="i" />, "Remove this row", () => tableRemoveRow(editor)],
    ["Column", <Minus key="i" />, "Remove this column", () => tableRemoveColumn(editor)],
    ["Table", <Trash2 key="i" />, "Remove the table", () => tableRemove(editor)],
  ] as const;
  return (
    <div contentEditable={false} role="toolbar" aria-label="Table" className="mt-1 flex flex-wrap gap-0.5 text-xs text-fg-3 select-none">
      {actions.map(([name, icon, label, run]) => (
        <button key={label} type="button" aria-label={label} title={label} className={button} onMouseDown={(event) => event.preventDefault()} onClick={() => run()}>{icon} {name}</button>
      ))}
    </div>
  );
};
