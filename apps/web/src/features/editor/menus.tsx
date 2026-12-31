import { targetText, titleOf } from "@hub/domain/notes";
import { search } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, CircleDot, Code, FilePlus, FileText, Heading1, Heading2, Heading3, ImagePlus, Link2, List, ListOrdered, Minus, SquareCheck, Table, TextQuote, Type } from "lucide-react";
import {
  type Transaction,
  blockquoteUpsert,
  blocksReset,
  codeBlockUpsert,
  detailsUpsert,
  headingUpsert,
  horizontalRuleUpsert,
  listUpsert,
  nodesBlock,
  nodeText,
  textInsert,
} from "platejs";
import { referenceInsert } from "platejs/labs/reference";
import type { EditableSiblingProps } from "platejs/react";
import { openComboboxTrigger } from "platejs/react";
import { tableUpsert } from "platejs/table";

import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";

import { newDocument } from "../../actions.ts";
import { hub, useHubState } from "../../hub.ts";
import { say } from "../../ui/toast.ts";
import { useEditorActions } from "./context.ts";
import { lineToTask } from "./hub-task.tsx";
import { choosePictures } from "./pictures.ts";
import { Popup, type Choice } from "./Popup.tsx";

const select = { select: true } as const;

/** Where a page made from inside this document goes: inside it, or in the project whose own page it is. */
const useNewPage = () => {
  const { noteId } = useEditorActions();
  return () => {
    const note = hub.store.state.note.get(noteId);
    const projectId = noteId.startsWith("home:") ? noteId.slice("home:".length) : (note?.projectId ?? null);
    return newDocument(projectId, noteId.startsWith("home:") || note?.template === true ? null : noteId);
  };
};

/** `/` at the start of a line or after a space. */
export const SlashMenu = (props: EditableSiblingProps) => {
  const actions = useEditorActions();
  const newPage = useNewPage();
  const navigate = useNavigate();
  const all = (): ReadonlyArray<Choice & { readonly words: string }> => {
    const block = (title: string, words: string, icon: Choice["icon"], pick: Choice["pick"], hint?: string) => ({ id: title, title, words, icon, pick, group: "Blocks", ...(hint === undefined ? {} : { hint }) });
    return [
      {
        id: "task",
        title: "Task",
        words: "task todo to-do hub",
        icon: <CircleDot />,
        hint: "In the hub",
        group: "Hub",
        pick: () => undefined,
        after: (editor) => {
          const [line] = nodesBlock(editor) ?? [];
          if (line !== undefined && nodeText(line).trim() !== "") return void lineToTask(editor, actions.onTask);
          // A task needs a name first.
          editor.update((tx) => void listUpsert(tx, { type: "task" }, select));
          say("Write what to do, then press Ctrl Enter");
        },
      },
      {
        id: "page",
        title: "New page",
        words: "page document subpage new",
        icon: <FilePlus />,
        hint: "Inside this one",
        group: "Hub",
        pick: (tx) => {
          created.id = newPage();
          referenceInsert(tx, { ref: created.id, alias: "Untitled" });
        },
        // After the link is saved here, so both arrive together.
        after: () => setTimeout(() => void navigate({ to: "/documents/$noteId", params: { noteId: created.id } }), 0),
      },
      { id: "link", title: "Link to…", words: "link document task project mention page", icon: <Link2 />, hint: "[[", group: "Hub", pick: () => undefined, after: (editor) => void openComboboxTrigger(editor as never, "[[") },
      block("Text", "text paragraph plain", <Type />, (tx) => void blocksReset(tx, { unset: ["listType", "listId", "checked", "indent", "listStart"] } as never)),
      block("Heading 1", "heading h1 title", <Heading1 />, (tx) => void headingUpsert(tx, { level: 1 }, select), "#"),
      block("Heading 2", "heading h2", <Heading2 />, (tx) => void headingUpsert(tx, { level: 2 }, select), "##"),
      block("Heading 3", "heading h3", <Heading3 />, (tx) => void headingUpsert(tx, { level: 3 }, select), "###"),
      block("Bulleted list", "bullet list unordered", <List />, (tx) => void listUpsert(tx, { type: "bulleted" }, select), "-"),
      block("Numbered list", "number list ordered", <ListOrdered />, (tx) => void listUpsert(tx, { type: "numbered" }, select), "1."),
      block("Checkbox", "checkbox check todo list", <SquareCheck />, (tx) => void listUpsert(tx, { type: "task" }, select), "[]"),
      block("Collapsible section", "collapsible section details toggle fold", <ChevronRight />, (tx) => void detailsUpsert(tx, {}, select)),
      block("Quote", "quote blockquote", <TextQuote />, (tx) => void blockquoteUpsert(tx, {}, select), ">"),
      block("Code", "code block", <Code />, (tx) => void codeBlockUpsert(tx, {}, select), "```"),
      block("Table", "table grid rows columns", <Table />, (tx) => void tableUpsert(tx, { header: true, rows: 3, columns: 3 } as never, select)),
      block("Divider", "divider rule line separator", <Minus />, (tx) => void horizontalRuleUpsert(tx, {}, select), "---"),
      { ...block("Picture", "picture image photo upload", <ImagePlus />, () => undefined), after: (editor) => choosePictures(editor, actions.onPicture) },
    ];
  };
  const created = { id: "" };
  return (
    <Popup
      {...props}
      trigger="/"
      label="Insert"
      choices={(query) => {
        const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "");
        return all().filter((item) => terms.every((term) => `${item.title.toLowerCase()} ${item.words}`.split(" ").some((word) => word.startsWith(term))));
      }}
    />
  );
};

/** `[[` or `@`: a link to a document, a task or a project. */
export const LinkMenu = (props: EditableSiblingProps) => {
  const state = useHubState();
  const newPage = useNewPage();
  const { noteId } = useEditorActions();
  const insert = (ref: string, alias: string) => (tx: Transaction) => {
    referenceInsert(tx, { ref, alias: alias.replace(/[[\]|\n]/g, " ").trim() || "Untitled" });
    textInsert(tx, " ");
  };
  const choices = (query: string): ReadonlyArray<Choice> => {
    const typed = query.trim();
    const results =
      typed === ""
        ? [...state.note.values()]
            .filter((note) => note.deletedAt === null && !note.template && !note.id.startsWith("home:"))
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((note) => ({ kind: "note" as const, id: note.id, title: titleOf(note), projectId: note.projectId, place: "note" }))
        : search(state, typed, 12);
    const found = results
      .filter((item) => item.id !== noteId)
      .slice(0, 8)
      .map((item): Choice => ({
        id: `${item.kind}:${item.id}`,
        title: item.title,
        hint: item.kind === "project" ? "Project" : state.project.get(item.projectId ?? "")?.name,
        icon: item.kind === "note" ? <FileText /> : item.kind === "project" ? <ProjectMark color={state.project.get(item.id)?.color} /> : <StatusIcon place={item.place as "next"} />,
        pick: insert(targetText({ kind: item.kind, id: item.id }), item.title),
      }));
    // `@` is also just a sign: after a space without a match, leave the text alone.
    if (typed === "" || (found.length === 0 && /\s$/.test(query))) return found;
    return [
      ...found,
      {
        id: "new",
        title: `New page “${typed}”`,
        icon: <FilePlus />,
        pick: (tx) => {
          const id = newPage();
          hub.act([{ kind: "note", id, fields: { title: typed } }]);
          insert(id, typed)(tx);
        },
      },
    ];
  };
  return <Popup {...props} trigger={["[[", "@"]} label="Link to" choices={choices} />;
};
