/** A project's tasks as a board, with a column for each place a task can be. */
import { DndContext, DragOverlay, MouseSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from "@dnd-kit/core";
import { columns, type Column } from "@hub/domain/board";
import { dayOf } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import { progressOf } from "@hub/domain/tasks";
import { taskAttachments, type TaskRec } from "@hub/domain/views";
import { Link, useSearch } from "@tanstack/react-router";
import { Paperclip } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { placeNames, ProgressIcon, StatusIcon } from "~/components/status-icon.tsx";

import { moveToColumn } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { useArrangeable } from "../ui/arrange.ts";
import { isOnRow, keepCursor, moveAcross, noTaskOpen } from "../ui/cursor.ts";
import { dayLabel } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { say } from "../ui/toast.ts";
import { LabelChips } from "./Labels.tsx";
import { useFinishQuestion } from "./TaskList.tsx";
import { TaskMenuArea } from "./TaskMenu.tsx";
import { HandoffNote, PriorityMark, PullRequestLink, ShortId, StatusButton, TaskDate, useOpenTask } from "./TaskRow.tsx";

/** The rest of what's done is in the project's history. */
const DONE_SHOWN = 20;

/** What's in these is in no order that you could change. */
const isOverIn = (column: Column): boolean => column === "done" || column === "canceled";

/** Where a card lands: before another one, or without that at the end. */
interface Spot {
  readonly column: Column;
  readonly before?: string;
}

const spotOf = (data: Record<string, unknown> | undefined): Spot | undefined => data?.["spot"] as Spot | undefined;

/** The column under the mouse, and in it the first card whose middle is below the mouse. */
const findSpot: CollisionDetection = (args) => {
  const { droppableContainers, droppableRects, pointerCoordinates, active } = args;
  const spot = (id: unknown) => spotOf(droppableContainers.find((item) => item.id === id)?.data.current);
  const [under] = pointerWithin({ ...args, droppableContainers: droppableContainers.filter((item) => spotOf(item.data.current)?.before === undefined) });
  if (under === undefined || pointerCoordinates === null) return [];
  const middle = (id: string | number) => {
    const rect = droppableRects.get(id);
    return rect === undefined ? 0 : rect.top + rect.height / 2;
  };
  const [below] = droppableContainers
    .filter((item) => !item.disabled && item.id !== active.id && spotOf(item.data.current)?.before !== undefined && spot(item.id)?.column === spot(under.id)?.column && middle(item.id) > pointerCoordinates.y)
    .sort((a, b) => middle(a.id) - middle(b.id));
  return [below === undefined ? under : { id: below.id }];
};

/** What a card says about its task. */
const CardContent = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const today = useToday();
  const progress = progressOf(state, task.id);
  const isDone = task.place === "done";
  return (
    <>
      <span className="flex items-start gap-2">
        <span className="grid h-5 place-items-center">{progress === undefined || isDone ? <StatusButton task={task} /> : <ProgressIcon {...progress} />}</span>
        <span className={`line-clamp-4 min-w-0 flex-1 font-medium wrap-anywhere ${isDone ? "text-fg-3" : ""}`}>{task.title}</span>
        <ShortId task={task} className="leading-5" />
      </span>
      <span className="mt-1.5 flex min-h-5.5 flex-wrap items-center gap-x-2 gap-y-1 pl-5.5 empty:hidden">
        {!isDone && <PriorityMark task={task} />}
        <LabelChips task={task} />
        {task.pullRequest !== null && <span className="-mx-1.5"><PullRequestLink pullRequest={task.pullRequest} /></span>}
        {task.place === "t3" && task.handoff !== null && <HandoffNote task={task} />}
        {taskAttachments(state, task.id).length > 0 && <Paperclip size={13} className="shrink-0 text-fg-4" aria-label="Has pictures" />}
        {!isDone && <TaskDate task={task} />}
        {progress !== undefined && <span className="text-xs text-fg-3 tabular-nums">{progress.done} of {progress.all}</span>}
        {isDone && task.doneAt !== null && <span className="text-xs text-fg-4">{dayLabel(dayOf(task.doneAt), today)}</span>}
      </span>
    </>
  );
};

const card = "rounded-md border bg-popover";
const inCard = "px-2.5 py-2";

interface CardProps {
  readonly task: TaskRec;
  readonly column: Column;
  readonly readOnly: boolean;
  /** Whether another card can go before this one. */
  readonly arranges: boolean;
}

const Card = ({ task, column, readOnly, arranges }: CardProps) => {
  const open = useOpenTask();
  const isOpen = useSearch({ strict: false, select: (search) => search.task }) === task.id;
  const question = useFinishQuestion(task);
  const place = useRef<HTMLDivElement>(null);
  // The open task takes some of the board's width, which may be where its card was.
  useEffect(() => {
    if (isOpen) place.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [isOpen]);
  const { setNodeRef: setDragged, listeners, isDragging } = useDraggable({ id: task.id, disabled: readOnly });
  const spot: Spot = { column, before: task.id };
  const { setNodeRef: setSpot, isOver } = useDroppable({ id: `before ${task.id}`, data: { spot }, disabled: readOnly || !arranges || isDragging });
  return (
    <div ref={(element) => { place.current = element; setSpot(element); }} className="relative scroll-mx-5">
      {isOver && <span aria-hidden className="absolute inset-x-0 -top-1.25 h-0.5 rounded-full bg-primary" />}
      <div ref={setDragged} {...listeners} className={`${card} ${isDragging ? "opacity-40" : ""}`}>
        <TaskMenuArea
          taskId={task.id}
          role="button"
          tabIndex={0}
          data-row={task.id}
          aria-current={isOpen || undefined}
          aria-label={task.title}
          onClick={() => open(task.id)}
          className={`${inCard} scroll-my-3 cursor-default rounded-md outline-none select-none pointed:bg-hover focus:bg-hover aria-current:bg-selected keyed:bg-selected keyed:inset-ring keyed:inset-ring-fg-4/50`}
        >
          <CardContent task={task} />
        </TaskMenuArea>
        {question !== undefined && !readOnly && (
          <div className="grid gap-1.5 border-t px-2.5 py-2 text-fg-3">
            <p>{question.text}</p>
            <div className="flex flex-wrap gap-1.5">{question.actions}</div>
          </div>
        )}
      </div>
    </div>
  );
};

interface BoardColumnProps {
  readonly column: Column;
  readonly tasks: ReadonlyArray<TaskRec>;
  readonly readOnly: boolean;
  /** Why its tasks are in an order that isn't yours. */
  readonly fixed: string | undefined;
  readonly aside: ReactNode;
  /** What comes after the cards. */
  readonly children: ReactNode;
}

const BoardColumn = ({ column, tasks, readOnly, fixed, aside, children }: BoardColumnProps) => {
  const arranges = fixed === undefined && !isOverIn(column);
  const spot: Spot = { column };
  const { setNodeRef, isOver } = useDroppable({ id: column, data: { spot }, disabled: readOnly });
  // The keys don't look for an order there either.
  useArrangeable({ ids: isOverIn(column) || readOnly ? [] : tasks.map((task) => task.id), move: (id, to) => hub.act(Rules.reorder(tasks, id, to), "Moved a task"), fixed });
  const shown = column === "done" ? tasks.slice(0, DONE_SHOWN) : tasks;
  return (
    <section
      ref={setNodeRef}
      data-column={column}
      aria-label={placeNames[column]}
      className={`flex min-h-0 max-w-96 min-w-58 flex-1 flex-col rounded-lg bg-group max-md:min-w-[82%] max-md:snap-center ${isOver && !arranges ? "inset-ring-2 inset-ring-primary/60" : ""}`}
    >
      <div className="flex h-9 shrink-0 items-center gap-2.5 pr-3 pl-4.5">
        <StatusIcon place={column} />
        <h2 className="text-sm font-medium">{placeNames[column]}</h2>
        <span className="flex-1 text-fg-3 tabular-nums">{tasks.length}</span>
        {aside}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-1 pb-3">
        {shown.map((task) => <Card key={task.id} task={task} column={column} readOnly={readOnly} arranges={arranges} />)}
        {/* Where the card goes when it lands after all others. */}
        {isOver && arranges && <span aria-hidden className="-my-1.25 h-0.5 shrink-0 rounded-full bg-primary" />}
        {children}
        {shown.length < tasks.length && (
          <Link to="/projects/$projectId/history" params={{ projectId: tasks[0]?.projectId ?? "" }} className="px-2.5 py-1 text-fg-3 hover:text-foreground">
            {tasks.length - shown.length} more in History
          </Link>
        )}
      </div>
    </section>
  );
};

interface BoardProps {
  readonly tasks: Readonly<Record<Column, ReadonlyArray<TaskRec>>>;
  readonly readOnly: boolean;
  /** Why what's next is in an order that isn't yours. */
  readonly fixed: string | undefined;
  readonly sortMenu: ReactNode;
  readonly addLine: ReactNode;
}

export const Board = ({ tasks, readOnly, fixed, sortMenu, addLine }: BoardProps) => {
  const [dragged, setDragged] = useState<string | undefined>();
  const draggedTask = useHubState().task.get(dragged ?? "");
  // Only the mouse: on a phone you hold a card for its menu, and swipe to see the other columns.
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 4 } }));
  useKeys([
    ["left", () => moveAcross(-1), () => noTaskOpen() && isOnRow()],
    ["right", () => moveAcross(1), noTaskOpen],
  ]);

  // Most projects have nothing in the last one, and then the others need its room.
  const shown = columns.filter((column) => column !== "canceled" || tasks.canceled.length > 0);

  const drop = ({ active, over }: DragEndEvent) => {
    setDragged(undefined);
    const spot = spotOf(over?.data.current);
    const from = columns.find((column) => tasks[column].some((task) => task.id === active.id));
    const task = from === undefined ? undefined : tasks[from].find((item) => item.id === active.id);
    if (spot === undefined || task === undefined) return;
    const list = tasks[spot.column];
    const others = list.filter((item) => item.id !== task.id);
    const to = spot.before === undefined ? others.length : others.findIndex((item) => item.id === spot.before);
    const isFixed = isOverIn(spot.column) || (spot.column === "next" && fixed !== undefined);
    const order = isFixed || to === -1 ? [] : Rules.reorder(list, task.id, to);
    if (spot.column !== from) return keepCursor(() => moveToColumn(task, spot.column, order));
    if (spot.column === "next" && fixed !== undefined) return say(fixed);
    if (order.length > 0 && to !== list.indexOf(task)) keepCursor(() => hub.act(order, "Moved a task"));
  };

  return (
    <DndContext sensors={sensors} collisionDetection={findSpot} onDragStart={({ active }) => setDragged(String(active.id))} onDragCancel={() => setDragged(undefined)} onDragEnd={drop}>
      <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto px-3 py-3 max-md:snap-x max-md:snap-mandatory">
        {shown.map((column) => (
          <BoardColumn key={column} column={column} tasks={tasks[column]} readOnly={readOnly} fixed={column === "next" ? fixed : undefined} aside={column === "next" && sortMenu}>
            {/* In line with what's in the cards. */}
            {column === "next" && <div className="-mx-2.25 shrink-0">{addLine}</div>}
          </BoardColumn>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {draggedTask !== undefined && <div className={`${card} ${inCard} cursor-grabbing shadow-popover`}><CardContent task={draggedTask} /></div>}
      </DragOverlay>
    </DndContext>
  );
};
