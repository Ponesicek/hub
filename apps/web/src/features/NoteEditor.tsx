import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Annotation, Compartment, EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { taskLine } from "@hub/domain/notes";
import type { TaskRec } from "@hub/domain/views";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "react";

import { useHubState } from "../hub.ts";

export interface NoteEditorProps {
  readonly value: string;
  readonly onChange: (text: string) => void;
  /** Creates a task from a line and returns its id. */
  readonly onTask: (title: string) => string;
  readonly onToggle: (taskId: string) => void;
  readonly onOpen: (taskId: string) => void;
}

/** Marks a change that came from outside, so it isn't saved as if you typed it. */
const external = Annotation.define<boolean>();

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontFamily: "var(--font-display)", fontWeight: "700", fontSize: "1.5em" },
  { tag: tags.heading2, fontFamily: "var(--font-display)", fontWeight: "700", fontSize: "1.25em" },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontFamily: "var(--font-display)", fontWeight: "700", fontSize: "1.1em" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--focus)", textDecoration: "underline" },
  { tag: tags.monospace, fontFamily: "ui-monospace, monospace", fontSize: "0.92em" },
  { tag: tags.quote, color: "var(--muted)" },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], color: "var(--muted)" },
]);

class CheckboxWidget extends WidgetType {
  readonly task: TaskRec | undefined;
  readonly toggle: () => void;
  constructor(task: TaskRec | undefined, toggle: () => void) {
    super();
    this.task = task;
    this.toggle = toggle;
  }
  override eq(other: CheckboxWidget) {
    return other.task === this.task;
  }
  toDOM() {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.task?.place === "done";
    box.disabled = this.task === undefined;
    box.setAttribute("aria-label", `Done: ${this.task?.title ?? "deleted task"}`);
    box.style.cssText = "width:1.05em;height:1.05em;margin:0 .15em 0 0;vertical-align:-.15em;accent-color:var(--strong);cursor:pointer";
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      this.toggle();
    });
    return box;
  }
  override ignoreEvent() {
    return true;
  }
}

class OpenWidget extends WidgetType {
  readonly label: string;
  readonly open: () => void;
  constructor(label: string, open: () => void) {
    super();
    this.label = label;
    this.open = open;
  }
  override eq(other: OpenWidget) {
    return other.label === this.label;
  }
  toDOM() {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = this.label;
    button.style.cssText =
      "margin-left:.6em;padding:0 .5em;border-radius:.4em;background:var(--hover);color:var(--muted);font-size:.8125rem;line-height:1.5rem";
    button.addEventListener("click", this.open);
    return button;
  }
  override ignoreEvent() {
    return true;
  }
}

const places = { inbox: "Inbox", next: "Next", today: "Today", t3: "In T3 Code", done: "Done" } as const;

type Handlers = Pick<NoteEditorProps, "onTask" | "onToggle" | "onOpen">;

/** Draws a line that became a task as a real checkbox. The text itself never changes when it's done. */
const taskLines = (tasks: ReadonlyMap<string, TaskRec>, handlers: { readonly current: Handlers }): Extension => {
  const build = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const { from, to } of view.visibleRanges) {
      for (let at = from; at <= to; ) {
        const line = view.state.doc.lineAt(at);
        at = line.to + 1;
        const match = taskLine.exec(line.text);
        if (match === null) continue;
        const [, bullet = "", , id = ""] = match;
        const found = tasks.get(id);
        const task = found?.deletedAt === null ? found : undefined;
        if (task?.place === "done") {
          builder.add(line.from, line.from, Decoration.line({ attributes: { style: "color:var(--muted);text-decoration:line-through" } }));
        }
        const box = line.from + bullet.length;
        builder.add(line.from + bullet.search(/\S/), box + 3, Decoration.replace({ widget: new CheckboxWidget(task, () => handlers.current.onToggle(id)) }));
        const mark = line.from + line.text.lastIndexOf(` ^${id}`);
        builder.add(
          mark,
          line.to,
          Decoration.replace({
            widget: new OpenWidget(task === undefined ? "Deleted" : places[task.place], () => task !== undefined && handlers.current.onOpen(id)),
          }),
        );
      }
    }
    return builder.finish();
  };
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = build(update.view);
      }
    },
    {
      decorations: (value) => value.decorations,
      // The hidden id moves and deletes as one piece, so it can't be damaged by accident.
      provide: (self) => EditorView.atomicRanges.of((view) => view.plugin(self)?.decorations ?? Decoration.none),
    },
  );
  return plugin;
};

const lineToTask = (handlers: { readonly current: Handlers }) => (view: EditorView) => {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  if (taskLine.test(line.text)) return true;
  const [, indent = "", text = ""] = /^(\s*)(?:[-*+] (?:\[[ xX]\] )?|\d+[.)] |#{1,6} )?(.*)$/.exec(line.text) ?? [];
  const title = text.trim();
  if (title === "") return true;
  const id = handlers.current.onTask(title);
  const insert = `${indent}- [ ] ${title} ^${id}`;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert },
    selection: { anchor: line.from + insert.length },
  });
  return true;
};

/** A plain Markdown editor. The text stays yours: it's exactly what gets exported. */
export const NoteEditor = ({ value, onChange, onTask, onToggle, onOpen }: NoteEditorProps) => {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const tasksPart = useRef(new Compartment());
  const tasks = useHubState().task;
  const handlers = useRef<Handlers & Pick<NoteEditorProps, "onChange">>({ onTask, onToggle, onOpen, onChange });
  const initial = useRef({ value, tasks });

  useEffect(() => {
    handlers.current = { onTask, onToggle, onOpen, onChange };
  });

  useEffect(() => {
    if (parent.current === null) return undefined;
    const part = tasksPart.current;
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: initial.current.value,
        extensions: [
          history(),
          keymap.of([
            { key: "Mod-Enter", run: lineToTask(handlers) },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Note", spellcheck: "true" }),
          placeholder("Write here. Ctrl Enter turns a line into a task."),
          part.of(taskLines(initial.current.tasks, handlers)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((item) => item.annotation(external) === true)) {
              handlers.current.onChange(update.state.doc.toString());
            }
          }),
        ],
      }),
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, []);

  // Text from another device replaces ours only when the parent says so, by changing `value`.
  useEffect(() => {
    const view = editor.current;
    if (view === null || view.state.doc.toString() === value) return;
    const head = Math.min(view.state.selection.main.head, value.length);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: { anchor: head },
      annotations: external.of(true),
    });
  }, [value]);

  useEffect(() => {
    editor.current?.dispatch({ effects: tasksPart.current.reconfigure(taskLines(tasks, handlers)) });
  }, [tasks]);

  return <div ref={parent} className="min-h-[50vh]" />;
};
