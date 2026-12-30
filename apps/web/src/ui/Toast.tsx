import { X } from "lucide-react";
import { useEffect } from "react";

import { hub } from "../hub.ts";
import { Button, IconButton } from "./Button.tsx";
import { makeCell } from "./store.ts";

interface ToastValue {
  readonly id: number;
  readonly text: string;
  readonly kind: "info" | "problem";
  readonly action?: { readonly label: string; readonly run: () => void };
}

const current = makeCell<ToastValue | null>(null);
let nextId = 0;

export const say = (text: string, action?: ToastValue["action"]): void =>
  current.set({ id: (nextId += 1), text, kind: "info", ...(action === undefined ? {} : { action }) });

export const sayProblem = (error: unknown): void =>
  current.set({ id: (nextId += 1), text: error instanceof Error ? error.message : String(error), kind: "problem" });

export const undoLast = (): void => {
  const result = hub.undo();
  if (result.type === "undone") say(`Undone: ${result.label}`);
  else say(result.type === "nothing" ? "Nothing to undo" : "That thread has already started, so it can't be undone");
};

/** Says what just happened and offers to take it back. */
export const sayDone = (text: string): void => say(text, { label: "Undo", run: undoLast });

export const Toaster = () => {
  const toast = current.use();
  useEffect(() => {
    if (toast === null) return undefined;
    const timer = setTimeout(() => current.set(null), toast.kind === "problem" ? 9000 : 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <div
      role={toast?.kind === "problem" ? "alert" : "status"}
      className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6"
    >
      {toast !== null && (
        <div
          key={toast.id}
          className="pointer-events-auto flex max-w-lg animate-[rise_.18s_ease-out] items-center gap-2 rounded-xl bg-[#0d2f2b] py-2 pr-2 pl-4 text-[#f2fbf6] shadow-xl dark:bg-[#e8f4ee] dark:text-[#0d2f2b]"
        >
          <span className="py-1">{toast.text}</span>
          {toast.action !== undefined && (
            <Button
              look="quiet"
              size="small"
              className="text-[#4fd6a8] hover:bg-white/10 dark:text-[#0d6b52] dark:hover:bg-black/10"
              onClick={() => {
                current.set(null);
                toast.action?.run();
              }}
            >
              {toast.action.label}
            </Button>
          )}
          <IconButton
            label="Close"
            className="text-inherit hover:bg-white/10 hover:text-inherit dark:hover:bg-black/10"
            onClick={() => current.set(null)}
          >
            <X size={16} />
          </IconButton>
        </div>
      )}
    </div>
  );
};
