import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import * as Rules from "@hub/domain/rules";
import { mayBeFinished, openSubTasks, progressOf } from "@hub/domain/tasks";
import { taskAttachments, type TaskRec } from "@hub/domain/views";
import { ChevronRight, GripVertical } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { Button } from "~/components/ui/button.tsx";

import { finish } from "../actions.ts";
import { hub, useHubState } from "../hub.ts";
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
const folded = makeCell<ReadonlySet<string>>(new Set(savedFolds()));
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
      {!isFolded && open.map((sub) => <TaskRow key={sub.id} task={sub} pictures={picturesOf(sub.id)} actions={actions} inside />)}
      {question !== undefined && actions && <RowQuestion actions={question.actions}>{question.text}</RowQuestion>}
    </div>
  );
};

const SortableTask = ({ task }: { readonly task: TaskRec }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "relative z-20 mx-2 rounded-md bg-popover shadow-popover [&_[data-row]]:mx-0" : ""}
    >
      <TaskLine
        task={task}
        handle={
          <button
            type="button"
            {...attributes}
            {...listeners}
            tabIndex={-1}
            aria-label={`Move ${task.title}`}
            onClick={(event) => event.stopPropagation()}
            className="absolute -left-1.5 grid h-full w-4 cursor-grab touch-none place-items-center text-fg-4 opacity-0 group-hover:opacity-100 pointer-coarse:hidden"
          >
            <GripVertical size={13} />
          </button>
        }
      />
    </div>
  );
};

/** Tasks you can drag into another order. */
export const TaskList = ({ tasks }: { readonly tasks: ReadonlyArray<TaskRec> }) => {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const from = tasks.findIndex((task) => task.id === active.id);
    const to = tasks.findIndex((task) => task.id === over.id);
    if (from === -1 || to === -1) return;
    const [before, after] = from < to ? [tasks[to], tasks[to + 1]] : [tasks[to - 1], tasks[to]];
    hub.act(Rules.reorder(String(active.id), before?.order ?? null, after?.order ?? null), "Moved a task");
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={tasks.map((task) => task.id)} strategy={verticalListSortingStrategy}>
        {tasks.map((task) => <SortableTask key={task.id} task={task} />)}
      </SortableContext>
    </DndContext>
  );
};
