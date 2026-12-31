import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface QuietFieldProps {
  readonly value: string;
  readonly onSave: (value: string) => void;
  readonly label: string;
  readonly placeholder?: string;
  readonly className?: string;
  /** Enter finishes a single line; in longer text it starts a new one. */
  readonly multiline?: boolean;
  /** Restores the old value instead of saving nothing. */
  readonly required?: boolean;
  readonly autoFocus?: boolean;
  /** After Enter, for example to go on in the text below. */
  readonly onEnter?: () => void;
}

/** Text you edit in place. Saves when you leave it, also with Esc. Undo brings the old text back. */
export const QuietField = ({
  value,
  onSave,
  label,
  placeholder = "",
  className = "",
  multiline = false,
  required = false,
  autoFocus = false,
  onEnter,
}: QuietFieldProps) => {
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  const element = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ draft, value, editing, onSave, required });
  useLayoutEffect(() => {
    latest.current = { draft, value, editing, onSave, required };
  });

  if (!editing && draft !== value) setDraft(value);

  useEffect(() => {
    if (autoFocus) element.current?.focus();
    // Leaving the page while typing must not lose the text.
    return () => {
      const last = latest.current;
      const text = last.draft.trim();
      if (last.editing && text !== last.value && !(last.required && text === "")) last.onSave(text);
    };
  }, [autoFocus]);

  return (
    <textarea
      ref={element}
      rows={1}
      aria-label={label}
      placeholder={placeholder}
      value={draft}
      className={`quiet-field block ${className}`}
      onFocus={() => setEditing(true)}
      onChange={(event) => setDraft(multiline ? event.target.value : event.target.value.replaceAll("\n", " "))}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && (!multiline || event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          event.currentTarget.blur();
          onEnter?.();
        }
      }}
      onBlur={() => {
        setEditing(false);
        const text = draft.trim();
        if (required && text === "") setDraft(value);
        else if (text !== value) onSave(text);
      }}
    />
  );
};
