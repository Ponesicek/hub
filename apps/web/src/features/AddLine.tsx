import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { KeyHint } from "~/components/keys.tsx";

import { noTaskOpen } from "../ui/cursor.ts";
import { useKeys } from "../ui/keys.ts";

/** Set before going to a page: the line there takes the cursor when it appears. */
let takesCursor = false;
export const startAdding = (): void => void (takesCursor = true);

/** The last line of a list, where you type the next thing. */
export const AddLine = ({ label, placeholder, onAdd, inPanel = false }: { readonly label: string; readonly placeholder: string; readonly onAdd: (title: string) => void; /** Beside the page, so its key works while a task is open. */ readonly inPanel?: boolean }) => {
  const [title, setTitle] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useKeys([["newTask", () => input.current?.focus(), () => inPanel || noTaskOpen()]]);
  useEffect(() => {
    if (takesCursor) input.current?.focus();
    takesCursor = false;
  }, []);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "") return;
        onAdd(title.trim());
        setTitle("");
      }}
      className="group mx-2 h-9 rounded-md focus-within:bg-hover hover:bg-hover max-md:h-12"
    >
      {/* The whole line is the field, and the key sits right after its text. */}
      <label className="flex h-full cursor-text items-center gap-2.5 px-3 max-md:gap-3 max-md:px-2">
        <Plus size={14} className="shrink-0 text-fg-4" />
        <input
          ref={input}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-label={label}
          placeholder={placeholder}
          className="h-full flex-1 bg-transparent outline-none placeholder-shown:field-sizing-content placeholder-shown:flex-none pointer-coarse:text-base"
        />
        {title === "" && <span className="flex group-focus-within:hidden"><KeyHint of="newTask" /></span>}
      </label>
    </form>
  );
};
