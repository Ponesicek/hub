import * as Rules from "@hub/domain/rules";
import { bigOf, isBig, placeOf } from "@hub/domain/tasks";
import { CornerLeftUp } from "lucide-react";

import { putInto } from "../actions.ts";
import { useHubState } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { PickDialog } from "./DocumentDialogs.tsx";
import { TaskIcon } from "./TaskIcon.tsx";

/** Chooses the bigger task that a task is part of. The big ones of its own project come first. */
export const IntoDialog = ({ taskId, onClose }: { readonly taskId: string; readonly onClose: () => void }) => {
  const projectId = useHubState().task.get(taskId)?.projectId;
  const state = useShownState(projectId);
  const task = state.task.get(taskId);
  if (task === undefined) return null;
  const now = bigOf(state, task);
  const rank = (big: typeof task) => (big.projectId === task.projectId ? 0 : 2) + (isBig(state, big.id) ? 0 : 1);
  const picks = Rules.liveTasks(state)
    .filter((big) => big.id !== now?.id && Rules.fitsInto(state, task, big) && placeOf(state, big) !== "done" && !Rules.isDropped(state, big.projectId))
    .sort((a, b) => rank(a) - rank(b))
    .map((big) => ({ id: big.id, title: big.title, hint: state.project.get(big.projectId ?? "")?.name, icon: <TaskIcon task={big} />, run: () => putInto(task, big) }));
  return (
    <PickDialog
      title="Make part of a bigger task"
      placeholder={`Which task is “${task.title}” part of?`}
      picks={[...(now === undefined ? [] : [{ id: "none", title: "None, it stands on its own", icon: <CornerLeftUp />, run: () => putInto(task, undefined) }]), ...picks]}
      onClose={onClose}
    />
  );
};
