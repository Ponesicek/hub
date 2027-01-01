import { progressOf, statusOf } from "@hub/domain/tasks";
import type { TaskRec } from "@hub/domain/views";

import { ProgressIcon, StatusIcon } from "~/components/status-icon.tsx";

import { useHubState } from "../hub.ts";

/** A task's mark: where it is, or how far along it is when it's a big one. */
export const TaskIcon = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const progress = progressOf(state, task.id);
  const place = statusOf(state, task);
  return progress === undefined || place === "done" || place === "canceled" ? <StatusIcon place={place} /> : <ProgressIcon {...progress} />;
};
