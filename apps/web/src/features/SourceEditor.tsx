import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Annotation, Compartment, EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { taskLine } from "@hub/domain/notes";
import { isCanceled } from "@hub/domain/state";
import type { TaskRec } from "@hub/domain/views";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "react";

import { placeNames } from "~/components/status-icon.tsx";

import { useHubState } from "../hub.ts";
import type { EditorProps } from "./editor/context.ts";


/** Marks a change that came from outside, so it isn't saved as if you typed it. */
const external = Annotation.define<boolean>();

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "600", fontSize: "1.267em", letterSpacing: "-0.014em" },
  { tag: tags.heading2, fontWeight: "600", fontSize: "1.133em", letterSpacing: "-0.012em" },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: "600" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--accent-text)" },
  { tag: tags.monospace, fontFamily: "ui-monospace, monospace", fontSize: "0.92em" },
  { tag: tags.quote, color: "var(--fg-3)" },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator, tags.angleBracket, tags.comment], color: "var(--fg-4)", fontWeight: "400" },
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
    box.checked = this.task?.place === "done" && !isCanceled(this.task);
    box.disabled = this.task === undefined;
    box.setAttribute("aria-label", `Done: ${this.task?.title ?? "deleted task"}`);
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
      "margin-left:.6em;padding:0 .45em;border-radius:4px;background:var(--selected);color:var(--fg-3);font-size:.75rem;line-height:1.25rem";
    button.addEventListener("click", this.open);
    return button;
  }
  override ignoreEvent() {
    return true;
  }
}

type Handlers = Pick<EditorProps, "onTask" | "onToggle" | "onOpen">;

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
          builder.add(line.from, line.from, Decoration.line({ attributes: { style: "color:var(--fg-3)" } }));
        }
        const box = line.from + bullet.length;
        builder.add(line.from + bullet.search(/\S/), box + 3, Decoration.replace({ widget: new CheckboxWidget(task, () => handlers.current.onToggle(id)) }));
        const mark = line.from + line.text.lastIndexOf(` ^${id}`);
        builder.add(
          mark,
          line.to,
          Decoration.replace({
            widget: new OpenWidget(task === undefined ? "Deleted" : placeNames[isCanceled(task) ? "canceled" : task.place], () => task !== undefined && handlers.current.onOpen(id)),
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

/** The document's Markdown as it is saved, for when you'd rather see it, or the page editor gets in your way. HTML is always written here. */
export const SourceEditor = ({ value, label, format, onChange, onTask, onToggle, onOpen }: EditorProps) => {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const tasksPart = useRef(new Compartment());
  const tasks = useHubState().task;
  const handlers = useRef<Handlers & Pick<EditorProps, "onChange">>({ onTask, onToggle, onOpen, onChange });
  const initial = useRef({ value, tasks, label, isHtml: format === "html" });

  useEffect(() => {
    handlers.current = { onTask, onToggle, onOpen, onChange };
  });

  useEffect(() => {
    if (parent.current === null) return undefined;
    const part = tasksPart.current;
    const { isHtml } = initial.current;
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: initial.current.value,
        extensions: [
          history(),
          keymap.of([
            ...(isHtml ? [] : [{ key: "Mod-Enter", run: lineToTask(handlers) }]),
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          isHtml ? html() : markdown({ base: markdownLanguage }),
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": initial.current.label, spellcheck: String(!isHtml) }),
          placeholder(isHtml ? "Paste or write a whole page, with its styles and scripts in it…" : "Write something. Ctrl Enter turns a line into a task…"),
          part.of(isHtml ? [] : taskLines(initial.current.tasks, handlers)),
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
    if (initial.current.isHtml) return;
    editor.current?.dispatch({ effects: tasksPart.current.reconfigure(taskLines(tasks, handlers)) });
  }, [tasks]);

  return <div ref={parent} className="min-h-[50vh]" />;
};
