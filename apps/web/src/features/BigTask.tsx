/** What a big task has more than others. Its page and the panel beside a list both show these. */
import { planId } from "@hub/domain/notes";
import * as Rules from "@hub/domain/rules";
import { isCanceled } from "@hub/domain/state";
import { openSubTasks, progressOf, subTasks } from "@hub/domain/tasks";
import { taskAttachments, type TaskRec } from "@hub/domain/views";
import { ChevronRight } from "lucide-react";
import { useCallback, useState } from "react";

import { ProgressIcon } from "~/components/status-icon.tsx";

import { addSubTask } from "../actions.ts";
import { authorName, hub, useHubState } from "../hub.ts";
import { AddLine } from "./AddLine.tsx";
import { DocumentBody } from "./DocumentBody.tsx";
import { TaskList, useFinishQuestion } from "./TaskList.tsx";
import { TaskRow } from "./TaskRow.tsx";
import { useDocumentText } from "./useDocumentText.ts";

interface BigTaskProps {
  readonly task: TaskRec;
  readonly readOnly?: boolean;
  readonly inPanel?: boolean;
}

/** What it's about, written like any document. */
export const Plan = ({ task, readOnly = false }: BigTaskProps) => {
  const toChanges = useCallback(
    (parents: ReadonlyArray<string>, body: string) => Rules.savePlan(hub.store.state, task.id, parents, body, authorName(), Date.now()),
    [task.id],
  );
  const { text, edit } = useDocumentText(planId(task.id), toChanges, task.details);
  return <DocumentBody noteId={planId(task.id)} projectId={task.projectId} bigTaskId={task.id} text={text} onEdit={edit} label="Plan" placeholder="Write the plan, or type / for more" readOnly={readOnly} />;
};

/** The smaller tasks it takes: what's left first, and what's done or canceled folded away. */
export const SubTasks = ({ task, readOnly = false, inPanel = false }: BigTaskProps) => {
  const state = useHubState();
  const [showsOver, setShowsOver] = useState(false);
  const question = useFinishQuestion(task);
  const progress = progressOf(state, task.id);
  const open = openSubTasks(state, task.id);
  const over = subTasks(state, task.id).filter((sub) => sub.place === "done");
  const canceled = over.filter(isCanceled).length;
  const done = over.length - canceled;
  return (
    <section aria-label="Sub-tasks" className={inPanel ? "mt-6" : "mt-10"}>
      <h2 className="mb-1 flex items-center gap-2 text-xs font-medium text-fg-3">
        Sub-tasks {progress !== undefined && <span className="flex items-center gap-1.5 font-normal tabular-nums"><ProgressIcon {...progress} /> {progress.done} of {progress.all}</span>}
      </h2>
      {/* As wide as in a list, so that the marks line up with the text above. */}
      <div className="-mx-5 max-md:-mx-4">
        {question !== undefined && !readOnly && (
          <div className="mx-5 mb-2 flex flex-wrap items-center gap-2 rounded-lg border py-2 pr-2 pl-3 max-md:mx-4">
            <p className="mr-auto">{question.text}</p>
            {question.actions}
          </div>
        )}
        {readOnly ? open.map((sub) => <TaskRow key={sub.id} task={sub} actions={false} />) : <TaskList tasks={open} />}
        {over.length > 0 && (
          <button
            type="button"
            aria-expanded={showsOver}
            onClick={() => setShowsOver(!showsOver)}
            className="mx-2 flex h-9 w-[calc(100%-1rem)] items-center gap-2.5 rounded-md px-3 text-left text-fg-4 outline-none hover:bg-hover hover:text-fg-2 focus-visible:ring-2 focus-visible:ring-ring max-md:h-12 max-md:gap-3 max-md:px-2"
          >
            <ChevronRight size={14} className={showsOver ? "rotate-90" : ""} /> {[...(done > 0 ? [`${done} done`] : []), ...(canceled > 0 ? [`${canceled} canceled`] : [])].join(", ")}
          </button>
        )}
        {showsOver && over.map((sub) => <TaskRow key={sub.id} task={sub} pictures={taskAttachments(state, sub.id).length} />)}
        {!readOnly && <AddLine label="New sub-task" placeholder="Add a sub-task" inPanel={inPanel} onAdd={(title) => addSubTask(task, title)} />}
      </div>
    </section>
  );
};
