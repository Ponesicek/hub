/** A task's priority: the mark on its row, one of its facts, and the dialog that chooses it. */
import type { Priority } from "@hub/contracts/model";
import { priorities } from "@hub/domain/sorts";
import type { TaskRec } from "@hub/domain/views";
import { Check } from "lucide-react";

import { PriorityIcon, priorityNames } from "~/components/priority-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu.tsx";

import { setPriority } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { PickDialog } from "./DocumentDialogs.tsx";
import { Property, value } from "./TaskFacts.tsx";

const choices: ReadonlyArray<Priority | null> = [...priorities, null];
const nameOf = (priority: Priority | null): string => (priority === null ? "No priority" : priorityNames[priority]);

export const TaskPriority = ({ task }: { readonly task: TaskRec }) => (
  <Property label="Priority">
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" aria-label={task.priority === null ? "Set a priority" : `Priority: ${nameOf(task.priority)}`} className={value} />}>
        <PriorityIcon priority={task.priority} /> {task.priority === null ? <span className="text-fg-4">Set a priority</span> : nameOf(task.priority)}
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {choices.map((priority) => (
          <DropdownMenuItem key={nameOf(priority)} onSelect={() => setPriority(task, priority)}>
            <PriorityIcon priority={priority} /> <span className="flex-1 pr-6">{nameOf(priority)}</span>
            {priority === task.priority && <Check className="text-fg-2" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  </Property>
);

export const PriorityDialog = ({ taskId, onClose }: { readonly taskId: string; readonly onClose: () => void }) => {
  const task = useHubState().task.get(taskId);
  if (task === undefined) return null;
  return (
    <PickDialog
      title="Priority"
      placeholder={`Priority of “${task.title}”…`}
      picks={choices.map((priority) => ({
        id: nameOf(priority),
        title: nameOf(priority),
        icon: <PriorityIcon priority={priority} className="size-3.5!" />,
        on: priority === task.priority,
        run: () => setPriority(task, priority),
      }))}
      onClose={onClose}
    />
  );
};
