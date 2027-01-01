/** The days a task is planned for: one of its facts, and the dialog that chooses them. */
import { addDays, daysBetween } from "@hub/domain/days";
import { plannedOf } from "@hub/domain/tasks";
import type { TaskRec } from "@hub/domain/views";
import { ChartGantt } from "lucide-react";
import { useState } from "react";

import { Field, Modal } from "~/components/form.tsx";
import { Button } from "~/components/ui/button.tsx";

import { askForDays, planTask } from "../actions.ts";
import { useHubState, useToday } from "../hub.ts";
import { daysLabel } from "../ui/format.ts";
import { Property, value } from "./TaskFacts.tsx";

export const TaskPlanned = ({ task }: { readonly task: TaskRec }) => {
  const planned = plannedOf(useHubState(), task);
  const today = useToday();
  if (task.projectId === null) return null;
  return (
    <Property label="Planned">
      <Button variant="ghost" className={value} onClick={() => askForDays(task)}>
        <ChartGantt className="text-fg-3" /> {planned === undefined ? <span className="text-fg-4">Plan its days</span> : daysLabel(planned, today)}
      </Button>
    </Property>
  );
};

export const PlanDialog = ({ taskId, onClose }: { readonly taskId: string; readonly onClose: () => void }) => {
  const task = useHubState().task.get(taskId);
  const today = useToday();
  const [days, setDays] = useState(() => task?.planned ?? { from: today, until: today });
  if (task === undefined) return null;
  // Another first day moves all of it, as when you drag its bar.
  const start = (from: string) => setDays((before) => ({ from, until: from === "" || before.from === "" || before.until === "" ? before.until : addDays(from, daysBetween(before.from, before.until)) }));
  const save = (planned: TaskRec["planned"]) => {
    onClose();
    planTask(task, planned);
  };
  return (
    <Modal onClose={onClose} title={`Plan “${task.title}”`}>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); save(days); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First day" type="date" required value={days.from} onChange={(event) => start(event.target.value)} />
          <Field label="Last day" type="date" required min={days.from} value={days.until} onChange={(event) => setDays({ ...days, until: event.target.value })} />
        </div>
        <div className="flex justify-end gap-2">
          {task.planned !== null && <Button variant="ghost" className="mr-auto -ml-2.5" onClick={() => save(null)}>Remove the days</Button>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </Modal>
  );
};
