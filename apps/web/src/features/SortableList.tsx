/** Lists you can put in another order, by dragging or with the keys. */
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, useSensor, useSensors, type DragEndEvent, type Modifier } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { useArrangeable } from "../ui/arrange.ts";

interface Item {
  readonly id: string;
}

type RenderItem<A> = (item: A, handle?: ReactNode) => ReactNode;

interface ItemProps<A> {
  readonly item: A;
  readonly nameOf: (item: A) => string;
  /** How it looks while you drag it. */
  readonly dragged: string;
  readonly children: RenderItem<A>;
}

const SortableItem = <A extends Item>({ item, nameOf, dragged, children }: ItemProps<A>) => {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // The row stays under the mouse, so a link you drag it by would open when you let go.
      className={`select-none ${isDragging ? `relative z-20 rounded-md bg-popover shadow-popover [&_a]:pointer-events-none ${dragged}` : ""}`}
    >
      {children(
        item,
        // The mouse can hold the row anywhere. This shows that it can, and is where dnd-kit's own keys work.
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          tabIndex={-1}
          aria-label={`Move ${nameOf(item)}`}
          onClick={(event) => event.stopPropagation()}
          className="absolute -left-1.5 z-10 grid h-full w-4 cursor-grab place-items-center text-fg-4 opacity-0 group-hover:opacity-100 pointer-coarse:hidden"
        >
          <GripVertical size={13} />
        </button>,
      )}
    </div>
  );
};

const onDragEndIn = (items: ReadonlyArray<Item>, onMove: (id: string, to: number) => void) => ({ active, over }: DragEndEvent) => {
  if (over === null || active.id === over.id) return;
  const to = items.findIndex((item) => item.id === over.id);
  if (to !== -1) onMove(String(active.id), to);
};

interface SortableListProps<A> {
  readonly items: ReadonlyArray<A>;
  readonly nameOf: (item: A) => string;
  /** Puts an item at a place in the list, counted without the item itself. */
  readonly onMove: (id: string, to: number) => void;
  /** Why you can't put them in another order right now. */
  readonly fixed?: string | undefined;
  readonly dragged?: string;
  readonly children: RenderItem<A>;
}

// Only the mouse: on a phone you hold a task for its menu, and swipe to scroll.
const mouse = { activationConstraint: { distance: 4 } };

export const SortableList = <A extends Item>({ items, nameOf, onMove, fixed, dragged = "", children }: SortableListProps<A>) => {
  useArrangeable({ ids: items.map((item) => item.id), move: onMove, fixed });
  const sensors = useSensors(useSensor(MouseSensor, mouse), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  if (fixed !== undefined) return items.map((item) => <Fragment key={item.id}>{children(item)}</Fragment>);
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEndIn(items, onMove)}>
      <SortableContext items={items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
        {items.map((item) => <SortableItem key={item.id} item={item} nameOf={nameOf} dragged={dragged}>{children}</SortableItem>)}
      </SortableContext>
    </DndContext>
  );
};

const SortableLink = ({ id, children }: { readonly id: string; readonly children: ReactNode }) => {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "relative z-20 rounded-md bg-popover shadow-popover [&_a]:pointer-events-none" : ""}
    >
      {children}
    </div>
  );
};

/** The sidebar is narrow and scrolls, so what you drag doesn't leave it sideways. */
const upAndDown: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/** The same for links in the sidebar. They have no handle and no keys of their own: `Enter` and `Space` belong to the link. */
export const SortableLinks = <A extends Item>({ items, onMove, children }: Pick<SortableListProps<A>, "items" | "onMove"> & { readonly children: (item: A) => ReactNode }) => (
  <DndContext sensors={useSensors(useSensor(MouseSensor, mouse))} collisionDetection={closestCenter} modifiers={[upAndDown]} onDragEnd={onDragEndIn(items, onMove)}>
    <SortableContext items={items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
      {items.map((item) => <SortableLink key={item.id} id={item.id}>{children(item)}</SortableLink>)}
    </SortableContext>
  </DndContext>
);
