import { documentsOf, homeId, isHome, isPlan, planId, targetText, titleOf } from "@hub/domain/notes";
import { liveTasks } from "@hub/domain/rules";
import { bigOf, placeOf } from "@hub/domain/tasks";
import { search, type SearchResult } from "@hub/domain/views";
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

import { newDocument } from "../../actions.ts";
import { hub, useHubState } from "../../hub.ts";
import { useShownState } from "../../profile.ts";
import { say } from "../../ui/toast.ts";
import { TaskIcon } from "../TaskIcon.tsx";
import { useEditorActions } from "./context.ts";
import { lineToTask } from "./hub-task.tsx";
import { choosePictures } from "./pictures.ts";
import { Popup, type Choice } from "./Popup.tsx";

const select = { select: true } as const;

/** Where a page made from inside this document goes: inside it, or in the project if it's the page of a project or a task. */
const useNewPage = () => {
  const { noteId } = useEditorActions();
  return () => {
    const { note: notes, task } = hub.store.state;
    if (isHome(noteId)) return newDocument(noteId.slice(homeId("").length));
    if (isPlan(noteId)) return newDocument(task.get(noteId.slice(planId("").length))?.projectId ?? null);
    const note = notes.get(noteId);
    return newDocument(note?.projectId ?? null, note?.template === true ? null : noteId);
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
      { id: "link", title: "Link a task or document", words: "link to document task project mention page", icon: <Link2 />, hint: "[[", group: "Hub", pick: () => undefined, after: (editor) => void openComboboxTrigger(editor as never, "[[") },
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
  const own = isHome(noteId) || isPlan(noteId) ? noteId.slice(noteId.indexOf(":") + 1) : noteId;
  const here = isHome(noteId) ? own : isPlan(noteId) ? state.task.get(own)?.projectId : state.note.get(noteId)?.projectId;
  const shown = useShownState(here);
  const insert = (ref: string, alias: string) => (tx: Transaction) => {
    referenceInsert(tx, { ref, alias: alias.replace(/[[\]|\n]/g, " ").trim() || "Untitled" });
    textInsert(tx, " ");
  };
  const choices = (query: string): ReadonlyArray<Choice> => {
    const typed = query.trim();
    // Before you type: what you wrote last, and what there is to do in this project.
    const results: ReadonlyArray<SearchResult & { readonly group?: string }> =
      typed === ""
        ? [
            ...[...documentsOf(shown).byId.values()]
              .filter(({ note }) => note.id !== own)
              .sort((a, b) => b.editedAt - a.editedAt)
              .slice(0, 4)
              .map(({ note }) => ({ kind: "note" as const, id: note.id, title: titleOf(note), projectId: note.projectId, place: "note", group: "Documents" })),
            ...liveTasks(state)
              .filter((task) => task.id !== own && task.projectId !== null && task.projectId === here && placeOf(state, task) !== "done")
              .slice(0, 6)
              .map((task) => ({ kind: "task" as const, id: task.id, title: task.title, projectId: task.projectId, place: task.place, group: "Tasks" })),
          ]
        : search(shown, typed, 12).filter((item) => item.id !== own).slice(0, 8);
    const found = results.map((item): Choice => {
      const task = item.kind === "task" ? state.task.get(item.id) : undefined;
      const project = state.project.get(item.projectId ?? "");
      return {
        id: `${item.kind}:${item.id}`,
        title: item.title,
        ...(item.group === undefined ? {} : { group: item.group }),
        hint: item.kind === "project" ? "Project" : ((task === undefined ? undefined : bigOf(state, task)?.title) ?? project?.name),
        icon: item.kind === "note" ? <FileText /> : task === undefined ? <ProjectMark color={project?.color} /> : <TaskIcon task={task} />,
        pick: insert(targetText({ kind: item.kind, id: item.id }), item.title),
      };
    });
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
