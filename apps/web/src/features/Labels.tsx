/** Labels of a project: the ones on a row, the line above its tasks that shows one of them, and the dialogs. */
import { daysBetween } from "@hub/domain/days";
import { newId } from "@hub/domain/ids";
import { labelProgress, labelsIn, labelsOf } from "@hub/domain/labels";
import * as Rules from "@hub/domain/rules";
import type { Rec } from "@hub/domain/state";
import { bigOf } from "@hub/domain/tasks";
import { freeColor, type TaskRec } from "@hub/domain/views";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { Field, Modal } from "~/components/form.tsx";
import { IconButton } from "~/components/icon-button.tsx";
import { chip, LabelDot, LabelProgressIcon } from "~/components/label-chip.tsx";
import { colorOf } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";

import { dialog, setLabels } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { isTyping, noTaskOpen } from "../ui/cursor.ts";
import { count, goalDay, longDay } from "../ui/format.ts";
import { useKeys } from "../ui/keys.ts";
import { makeCell } from "../ui/store.ts";
import { sayDone } from "../ui/toast.ts";
import { PickDialog } from "./DocumentDialogs.tsx";
import { ColorPicker } from "./ProjectSettings.tsx";
import { Property, value } from "./TaskFacts.tsx";

type LabelRec = Rec<"label">;

/** The label whose tasks you're looking at. It stays while you go somewhere else and come back. */
const shown = makeCell<string | null>(null);

/** The label a project's tasks are limited to, if you chose one. */
export const useShownLabel = (projectId: string): LabelRec | undefined => {
  const label = useHubState().label.get(shown.use() ?? "");
  return label?.projectId === projectId && label.deletedAt === null ? label : undefined;
};

/** How far away a day is, for something you work towards. */
const daysLeft = (day: string, today: string): string => {
  const days = daysBetween(today, day);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : days > 1 ? `${days} days left` : `${count(-days, "day")} ago`;
};

/** The labels on a task's row. Pressing one shows everything that has it. */
export const LabelChips = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const now = shown.use();
  // The page already says which label you're looking at.
  const labels = labelsOf(state, task).filter((label) => label.id !== now);
  if (labels.length === 0) return null;
  if (labels.length > 2) {
    return (
      <span className={chip} title={labels.map((label) => label.name).join(", ")}>
        <span className="flex">{labels.slice(0, 4).map((label) => <LabelDot key={label.id} color={label.color} className="-mr-1 w-2" />)}</span>
        <span className="pl-1 max-md:hidden">{count(labels.length, "label")}</span>
      </span>
    );
  }
  return (
    <span className="flex shrink-0 gap-1.5">
      {labels.map((label) => (
        <button
          key={label.id}
          type="button"
          tabIndex={-1}
          aria-label={`Show only ${label.name}`}
          title={label.name}
          onClick={(event) => { event.stopPropagation(); shown.set(label.id); }}
          className={`${chip} max-w-40 outline-none hover:bg-selected hover:text-foreground max-md:pointer-events-none max-md:border-0 max-md:px-0`}
        >
          <LabelDot color={label.color} className="w-2" /> <span className="truncate max-md:hidden">{label.name}</span>
        </button>
      ))}
    </span>
  );
};

const LabelButton = ({ label, on }: { readonly label: LabelRec; readonly on: boolean }) => {
  const progress = labelProgress(useHubState(), label.id);
  const today = useToday();
  const isLate = label.date !== null && label.date < today && !progress.finished;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => shown.set(on ? null : label.id)}
      className="flex h-7 max-w-72 shrink-0 items-center gap-2 rounded-full border border-border-strong pr-3 pl-2 text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-transparent aria-pressed:bg-selected aria-pressed:font-medium aria-pressed:text-foreground pointer-coarse:h-9"
    >
      <LabelProgressIcon color={label.color} {...progress} />
      <span className="truncate">{label.name}</span>
      {label.date !== null && <span className={`shrink-0 text-xs font-normal ${isLate ? "text-amber" : "text-fg-3"}`}>{goalDay(label.date, today)}</span>}
    </button>
  );
};

/** The labels of a project, above its tasks. Choosing one shows only its tasks, and how far along they are. */
export const LabelBar = ({ projectId, readOnly }: { readonly projectId: string; readonly readOnly: boolean }) => {
  const state = useHubState();
  const today = useToday();
  const label = useShownLabel(projectId);
  const [showsFinished, setShowsFinished] = useState(false);
  const { open, finished } = useMemo(() => {
    const all = labelsIn(state, projectId);
    const isFinished = new Set(all.filter((item) => labelProgress(state, item.id).finished));
    return { open: all.filter((item) => !isFinished.has(item)), finished: [...isFinished] };
  }, [state, projectId]);
  const visible = [...open, ...finished.filter((item) => showsFinished || item.id === label?.id)];
  useKeys([
    ["nextLabel", () => shown.set(visible[visible.findIndex((item) => item.id === label?.id) + 1]?.id ?? null), () => noTaskOpen() && visible.length > 0],
    ["close", () => shown.set(null), () => label !== undefined && noTaskOpen() && !isTyping()],
  ]);
  if (open.length + finished.length === 0) return null;
  const progress = label === undefined ? undefined : labelProgress(state, label.id);
  return (
    <div className="shrink-0 px-5 pt-3 pb-1 max-md:px-4">
      <div role="group" aria-label="Show only one label" className="flex flex-wrap items-center gap-1.5">
        {visible.map((item) => <LabelButton key={item.id} label={item} on={item.id === label?.id} />)}
        {finished.length > 0 && (
          <Button variant="ghost" aria-expanded={showsFinished} className="rounded-full font-normal text-fg-4 aria-expanded:bg-transparent aria-expanded:text-fg-3" onClick={() => setShowsFinished(!showsFinished)}>
            {finished.length} finished
          </Button>
        )}
        {!readOnly && <IconButton label="New label" size="icon-sm" className="text-fg-4" onClick={() => dialog.set({ type: "label", projectId })}><Plus /></IconButton>}
      </div>
      {label !== undefined && progress !== undefined && (
        <div className="mt-2.5 flex min-h-7 items-center gap-3 text-fg-3 tabular-nums">
          <span className="h-1 w-32 shrink-0 overflow-hidden rounded-full bg-selected max-md:w-20" aria-hidden>
            <span className="block h-full rounded-full" style={{ background: colorOf(label.color), width: `${progress.all === 0 ? 0 : (100 * progress.done) / progress.all}%` }} />
          </span>
          <span className="shrink-0">{progress.all === 0 ? (progress.finished ? "Everything canceled" : "No tasks yet") : `${progress.done} of ${progress.all} done`}</span>
          {label.date !== null && (
            <span className="min-w-0 truncate">
              <span className="max-md:hidden">{longDay(label.date)}, </span>
              <span className={label.date < today && !progress.finished ? "text-amber" : ""}>{daysLeft(label.date, today)}</span>
            </span>
          )}
          {!readOnly && <Button size="sm" variant="ghost" className="-mr-2 ml-auto text-fg-3" onClick={() => dialog.set({ type: "label", projectId, labelId: label.id })}>Edit label</Button>}
        </div>
      )}
    </div>
  );
};

/** A task's labels as one of its facts. A sub-task has those of its big task, so it doesn't show them again. */
export const TaskLabels = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const today = useToday();
  if (task.projectId === null || bigOf(state, task) !== undefined) return null;
  const labels = labelsOf(state, task);
  return (
    <Property label="Labels">
      <Button variant="ghost" aria-label={labels.length === 0 ? "Add a label" : `Labels: ${labels.map((label) => label.name).join(", ")}`} className={`${value} h-auto min-h-7 flex-wrap gap-x-3.5 gap-y-1 py-1 pointer-coarse:h-auto pointer-coarse:min-h-10`} onClick={() => dialog.set({ type: "labels", taskId: task.id })}>
        {labels.map((label) => (
          <span key={label.id} className="flex min-w-0 items-center gap-1.5">
            <LabelDot color={label.color} /> <span className="truncate">{label.name}</span>
            {label.date !== null && <span className="text-fg-3">{goalDay(label.date, today)}</span>}
          </span>
        ))}
        {labels.length === 0 && <><LabelDot color={undefined} /> <span className="text-fg-4">Add a label</span></>}
      </Button>
    </Property>
  );
};

/** Chooses the labels of a task. For a sub-task these are the labels of the whole. */
export const LabelsDialog = ({ taskId, onClose }: { readonly taskId: string; readonly onClose: () => void }) => {
  const state = useHubState();
  const today = useToday();
  const picked = state.task.get(taskId);
  if (picked === undefined || picked.projectId === null) return null;
  const { projectId } = picked;
  const task = bigOf(state, picked) ?? picked;
  const on = new Set(labelsOf(state, task).map((label) => label.id));
  return (
    <PickDialog
      title="Labels"
      placeholder={`Label “${task.title}”…`}
      picks={labelsIn(state, projectId).map((label) => ({
        id: label.id,
        title: label.name,
        icon: <LabelDot color={label.color} />,
        hint: label.date === null ? undefined : goalDay(label.date, today),
        on: on.has(label.id),
        run: () => setLabels(task, on.has(label.id) ? [...on].filter((id) => id !== label.id) : [...on, label.id]),
      }))}
      create={{ title: "New label", run: (name) => dialog.set({ type: "label", projectId, taskId: task.id, name }) }}
      onClose={onClose}
    />
  );
};

interface LabelDialogProps {
  readonly projectId: string;
  /** The label to change. Without it this makes a new one, for this task if there is one. */
  readonly labelId?: string;
  readonly taskId?: string;
  readonly name?: string;
  readonly onClose: () => void;
}

export const LabelDialog = ({ projectId, labelId, taskId, name = "", onClose }: LabelDialogProps) => {
  const state = useHubState();
  const label = labelId === undefined ? undefined : state.label.get(labelId);
  const [color, setColor] = useState(() => label?.color ?? freeColor(labelsIn(state, projectId)));
  const save = (form: FormData) => {
    const fields = { name: String(form.get("name") ?? "").trim(), color, date: String(form.get("date") ?? "") || null };
    if (fields.name === "") return;
    if (label !== undefined) hub.act(Rules.editLabel(label.id, fields), `Changed ${label.name}`);
    else {
      const id = newId();
      const task = state.task.get(taskId ?? "");
      hub.act([...Rules.createLabel(projectId, fields, Date.now(), id), ...(task === undefined ? [] : Rules.editTask(task.id, { labelIds: [...labelsOf(state, task).map((item) => item.id), id] }))], `Added ${fields.name}`);
      // Without a task it's still empty, so the list is ready for its first one.
      if (task === undefined) shown.set(id);
    }
    onClose();
  };
  return (
    <Modal onClose={onClose} title={label === undefined ? "New label" : "Edit label"}>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); save(new FormData(event.currentTarget)); }}>
        <Field label="Name" name="name" required maxLength={100} defaultValue={label?.name ?? name} placeholder="Demo for friends" />
        <Field label="Date" name="date" type="date" defaultValue={label?.date ?? ""} hint="Only if it has to be finished by a day." />
        <ColorPicker value={color} onChange={setColor} round />
        <div className="flex justify-end gap-2">
          {label !== undefined && (
            <Button
              variant="ghost"
              className="mr-auto -ml-2.5 text-destructive hover:text-destructive"
              onClick={() => {
                hub.act(Rules.editLabel(label.id, { deletedAt: Date.now() }), `Deleted ${label.name}`);
                sayDone("Deleted. Its tasks are still here");
                onClose();
              }}
            >
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit">{label === undefined ? "Create" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
};
