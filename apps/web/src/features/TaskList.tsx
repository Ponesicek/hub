import { closestCenter, DndContext, KeyboardSensor, MouseSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import * as Rules from "@hub/domain/rules";
import { mayBeFinished, openSubTasks, progressOf } from "@hub/domain/tasks";
import { taskAttachments, type TaskRec } from "@hub/domain/views";
import { ChevronRight, GripVertical } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { Button } from "~/components/ui/button.tsx";

import { finish } from "../actions.ts";
import { hub, useHubState } from "../hub.ts";
import { useArrangeable } from "../ui/arrange.ts";
import { makeCell } from "../ui/store.ts";
import { LabelChips } from "./Labels.tsx";
import { RowQuestion, TaskRow } from "./TaskRow.tsx";

const FOLDED = "hub.folded";
const savedFolds = (): ReadonlyArray<string> => {
  try {
    return JSON.parse(localStorage.getItem(FOLDED) ?? "[]") as ReadonlyArray<string>;
  } catch {
    return [];
  }
};
/** The big tasks whose sub-tasks you've folded away on this device. */
export const folded = makeCell<ReadonlySet<string>>(new Set(savedFolds()));
export const toggleFold = (id: string): void => {
  const next = new Set(folded.get());
  if (!next.delete(id)) next.add(id);
  // Those that were deleted since don't have to be remembered.
  localStorage.setItem(FOLDED, JSON.stringify([...next].filter((item) => hub.store.state.task.has(item))));
  folded.set(next);
};

/** Asked once every sub-task is done. The hub doesn't decide it, because there's often one more thing. */
export const useFinishQuestion = (task: TaskRec | undefined) => {
  const state = useHubState();
  return task !== undefined && mayBeFinished(state, task)
    ? {
        text: "Every sub-task is done. Is it finished?",
        actions: (
          <>
            <Button size="sm" variant="outline" onClick={() => finish(task)}>Finish it</Button>
            <Button size="sm" variant="ghost" onClick={() => hub.act(Rules.keep(task.id, Date.now()), `Kept ${task.title} open`)}>Not yet</Button>
          </>
        ),
      }
    : undefined;
};

const moveTo = (tasks: ReadonlyArray<TaskRec>, id: string, to: number): void => hub.act(Rules.reorder(tasks, id, to), "Moved a task");

interface TaskLineProps {
  readonly task: TaskRec;
  readonly handle?: ReactNode;
  readonly actions?: boolean;
}

/** A task in its project's list, with what's left of it under it when it's a big one. */
export const TaskLine = ({ task, handle, actions = true }: TaskLineProps) => {
  const state = useHubState();
  const isFolded = folded.use().has(task.id);
  const progress = progressOf(state, task.id);
  const question = useFinishQuestion(task);
  const picturesOf = (id: string) => taskAttachments(state, id).length;
  if (progress === undefined) return <TaskRow task={task} pictures={picturesOf(task.id)} handle={handle} actions={actions} labels={<LabelChips task={task} />} />;
  const open = openSubTasks(state, task.id);
  return (
    <div role="group" aria-label={task.title}>
      <TaskRow
        task={task}
        pictures={picturesOf(task.id)}
        handle={handle}
        actions={actions}
        progress={progress}
        labels={<LabelChips task={task} />}
        fold={
          open.length > 0 && (
            <IconButton
              label={isFolded ? "Show the sub-tasks" : "Hide the sub-tasks"}
              shortcut="fold"
              size="icon-sm"
              tabIndex={-1}
              aria-expanded={!isFolded}
              className="-mr-1.5 text-fg-4 aria-expanded:bg-transparent aria-expanded:text-fg-4"
              onClick={(event) => { event.stopPropagation(); toggleFold(task.id); }}
            >
              <ChevronRight className={isFolded ? "" : "rotate-90"} />
            </IconButton>
          )
        }
      />
      {!isFolded && (actions ? (
        <SortableTasks tasks={open} onMove={(id, to) => moveTo(open, id, to)}>
          {(sub, subHandle) => <TaskRow task={sub} pictures={picturesOf(sub.id)} handle={subHandle} inside />}
        </SortableTasks>
      ) : (
        open.map((sub) => <TaskRow key={sub.id} task={sub} pictures={picturesOf(sub.id)} actions={false} inside />)
      ))}
      {question !== undefined && actions && <RowQuestion actions={question.actions}>{question.text}</RowQuestion>}
    </div>
  );
};

type RenderTask = (task: TaskRec, handle?: ReactNode) => ReactNode;

const SortableTask = ({ task, children }: { readonly task: TaskRec; readonly children: RenderTask }) => {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // The row stays under the mouse, so a link you drag it by would open when you let go.
      className={`select-none ${isDragging ? "relative z-20 mx-2 rounded-md bg-popover shadow-popover [&_a]:pointer-events-none [&_[data-row]]:mx-0" : ""}`}
    >
      {children(
        task,
        // The mouse can hold the row anywhere. This shows that it can, and is where dnd-kit's own keys work.
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          tabIndex={-1}
          aria-label={`Move ${task.title}`}
          onClick={(event) => event.stopPropagation()}
          className="absolute -left-1.5 grid h-full w-4 cursor-grab place-items-center text-fg-4 opacity-0 group-hover:opacity-100 pointer-coarse:hidden"
        >
          <GripVertical size={13} />
        </button>,
      )}
    </div>
  );
};

interface SortableTasksProps {
  readonly tasks: ReadonlyArray<TaskRec>;
  /** Puts a task at a place in the list, counted without the task itself. */
  readonly onMove: (id: string, to: number) => void;
  /** Why you can't put them in another order right now. */
  readonly fixed?: string | undefined;
  readonly children: RenderTask;
}

/** Tasks you can put in another order, by dragging them or with the keys. */
export const SortableTasks = ({ tasks, onMove, fixed, children }: SortableTasksProps) => {
  const ids = tasks.map((task) => task.id);
  useArrangeable({ ids, move: onMove, fixed });
  const sensors = useSensors(
    // Only the mouse: on a phone you hold a task for its menu, and swipe to scroll.
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (fixed !== undefined) return tasks.map((task) => <Fragment key={task.id}>{children(task)}</Fragment>);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const to = ids.indexOf(String(over.id));
    if (to !== -1) onMove(String(active.id), to);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {tasks.map((task) => <SortableTask key={task.id} task={task}>{children}</SortableTask>)}
      </SortableContext>
    </DndContext>
  );
};

/** The tasks of a project or a big task, which you can put in another order. */
export const TaskList = ({ tasks, fixed }: { readonly tasks: ReadonlyArray<TaskRec>; readonly fixed?: string | undefined }) => (
  <SortableTasks tasks={tasks} fixed={fixed} onMove={(id, to) => moveTo(tasks, id, to)}>
    {(task, handle) => <TaskLine task={task} handle={handle} />}
  </SortableTasks>
);
