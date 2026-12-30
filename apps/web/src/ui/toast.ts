import { hub } from "../hub.ts";
import { toast } from "~/components/ui/toast.tsx";


interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

// One at a time: only what happened last can be undone, so older messages would mislead.
const ID = "hub";

export const say = (text: string, action?: ToastAction): void => {
  toast(text, { id: ID, duration: 5000, ...(action === undefined ? {} : { action: { label: action.label, onAction: action.run } }) });
};

export const sayProblem = (error: unknown): void => {
  toast.error(error instanceof Error ? error.message : String(error), { id: ID, duration: 9000 });
};

export const undoLast = (): void => {
  const result = hub.undo();
  if (result.type === "undone") say(`Undone: ${result.label}`);
  else say(result.type === "nothing" ? "Nothing to undo" : "That thread has already started, so it can't be undone");
};

/** Says what just happened and offers to take it back. */
export const sayDone = (text: string): void => say(text, { label: "Undo", run: undoLast });
