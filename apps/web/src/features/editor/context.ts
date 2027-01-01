import type { NoteFormat } from "@hub/contracts/model";
import { createContext, useContext } from "react";

export interface EditorProps {
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly readOnly: boolean;
  readonly noteId: string;
  readonly format: NoteFormat;
  /** Creates a task from a line and returns its id. */
  readonly onTask: (title: string) => string;
  readonly onToggle: (taskId: string) => void;
  readonly onOpen: (taskId: string) => void;
  /** Saves a picture and returns its address. */
  readonly onPicture: (file: File) => Promise<string | undefined>;
}

/** What the parts inside the editor can ask the hub for. */
export type EditorActions = Omit<EditorProps, "value" | "onChange" | "label" | "placeholder" | "readOnly" | "format">;

export const EditorActionsContext = createContext<EditorActions | null>(null);

export const useEditorActions = (): EditorActions => {
  const actions = useContext(EditorActionsContext);
  if (actions === null) throw new Error("This belongs inside a document editor");
  return actions;
};
