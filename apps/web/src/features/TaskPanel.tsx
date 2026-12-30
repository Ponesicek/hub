import * as Rules from "@hub/domain/rules";
import { visibleProjects, type TaskRec } from "@hub/domain/views";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Calendar, ChevronDown, ImagePlus, Link2, NotebookText, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { addPictures, dialog, finish, handOver, picturesFrom, putBack, remove, reopen, toProject, toToday } from "../actions.ts";
import { hub, useHubState, useToday } from "../hub.ts";
import { Button, buttonClass, IconButton } from "../ui/Button.tsx";
import { relativeDay } from "../ui/format.ts";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { QuietField } from "../ui/QuietField.tsx";
import { Ribbon } from "../ui/Ribbon.tsx";
import { sayProblem } from "../ui/Toast.tsx";
import { Pictures } from "./Pictures.tsx";
import { DoneBox, useOpenTask } from "./TaskRow.tsx";

const HandoffBox = ({ task }: { readonly task: TaskRec }) => {
  const state = useHubState();
  const { handoff, pullRequest } = task;
  if (handoff === null || (task.place !== "t3" && handoff.threadUrl === null)) return null;
  const device = state.device.get(handoff.deviceId)?.name ?? "your computer";
  return (
    <div className="mt-5 rounded-xl border border-line p-4">
      <h3 className="font-bold">T3 Code</h3>
      <p className={`mt-0.5 text-pretty ${handoff.status === "failed" ? "text-danger" : "text-muted"}`}>
        {handoff.status === "failed"
          ? (handoff.problem ?? "The thread didn't start.")
          : handoff.status === "queued"
            ? `Starts as soon as the hub on ${device} is online.`
            : handoff.status === "starting"
              ? `Starting a thread on ${device}.`
              : pullRequest === null
                ? `Working in a thread on ${device}. No pull request yet.`
                : `Pull request #${pullRequest.number} is ${pullRequest.state}.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {handoff.threadUrl !== null && (
          <a href={handoff.threadUrl} target="_blank" rel="noreferrer" className={buttonClass("normal", "small")}>
            Open thread <ArrowUpRight size={15} />
          </a>
        )}
        {pullRequest !== null && (
          <a href={pullRequest.url} target="_blank" rel="noreferrer" className={buttonClass("normal", "small")}>
            Open pull request <ArrowUpRight size={15} />
          </a>
        )}
        {handoff.status === "failed" && task.place === "t3" && <Button size="small" onClick={() => handOver(task)}>Try again</Button>}
      </div>
    </div>
  );
};

const Links = ({ task }: { readonly task: TaskRec }) => {
  const [adding, setAdding] = useState(false);
  const save = (links: ReadonlyArray<string>) => hub.act(Rules.editTask(task.id, { links }), "Changed links");
  return (
    <>
      {task.links.length > 0 && (
        <ul className="mt-3">
          {task.links.map((link) => (
            <li key={link} className="group flex min-h-9 items-center gap-2">
              <Link2 size={16} className="shrink-0 text-muted" />
              <a href={link} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate underline decoration-line underline-offset-4 hover:decoration-current">
                {link.replace(/^https?:\/\/(www\.)?/, "")}
              </a>
              <IconButton label="Remove link" className="hidden reveal:inline-grid" onClick={() => save(task.links.filter((item) => item !== link))}>
                <X size={15} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const text = String(new FormData(event.currentTarget).get("link") ?? "").trim();
            const link = /^https?:\/\//i.test(text) ? text : `https://${text}`;
            if (text !== "" && !URL.canParse(link)) return sayProblem("That isn't a web address.");
            if (text !== "") save([...new Set([...task.links, link])]);
            setAdding(false);
          }}
        >
          {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- The field appears because you asked for it. */}
          <input name="link" autoFocus aria-label="Web address" placeholder="Paste a web address" className="field" />
          <Button type="submit">Add</Button>
        </form>
      )}
      {!adding && (
        <Button look="quiet" size="small" onClick={() => setAdding(true)}>
          <Link2 size={16} /> Link
        </Button>
      )}
    </>
  );
};

export const TaskPanel = ({ taskId }: { readonly taskId: string }) => {
  const state = useHubState();
  const today = useToday();
  const open = useOpenTask();
  const panel = useRef<HTMLElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const task = state.task.get(taskId);
  const projects = useMemo(() => visibleProjects(state).filter((project) => project.status !== "dropped"), [state]);

  useEffect(() => {
    const returnTo = document.activeElement;
    panel.current?.focus();
    return () => {
      if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
    };
  }, []);

  if (task === undefined || task.deletedAt !== null) return null;
  const project = task.projectId === null ? undefined : state.project.get(task.projectId);
  const note = task.noteId === null ? undefined : state.note.get(task.noteId);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={`Task: ${task.title}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") open(undefined);
      }}
      onPaste={(event) => {
        const pictures = picturesFrom(event.clipboardData);
        if (pictures.length === 0) return;
        event.preventDefault();
        void addPictures(task.id, pictures);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        void addPictures(task.id, picturesFrom(event.dataTransfer));
      }}
      className="fixed inset-0 z-30 flex flex-col bg-surface outline-none lg:static lg:z-auto lg:w-[26rem] lg:shrink-0 lg:border-l lg:border-line"
    >
      <div className="flex min-h-14 items-center gap-1 px-3">
        <Menu
          trigger={
            <button type="button" className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-2 font-semibold hover:bg-hover">
              <Ribbon color={project?.color} className="h-4 w-1.5" />
              <span className="truncate">{project?.name ?? "Inbox"}</span>
              <ChevronDown size={15} className="shrink-0 text-muted" />
            </button>
          }
        >
          {projects.map((item) => (
            <MenuItem key={item.id} onSelect={() => item.id !== task.projectId && toProject(task, item.id)}>
              <Ribbon color={item.color} className="h-4 w-1.5" /> {item.name}
            </MenuItem>
          ))}
        </Menu>
        <span className="flex-1" />
        <IconButton label="Delete task" onClick={() => { open(undefined); remove(task); }}><Trash2 size={17} /></IconButton>
        <IconButton label="Close (Esc)" onClick={() => open(undefined)}><X size={19} /></IconButton>
      </div>

      <div className="flex-1 overflow-y-auto px-5 pb-6">
        <div className="flex items-start gap-3 pt-1">
          <div className="pt-1.5"><DoneBox task={task} /></div>
          <QuietField
            key={task.id}
            label="Task name"
            value={task.title}
            required
            onSave={(title) => hub.act(Rules.editTask(task.id, { title }), "Renamed a task")}
            className="font-display text-xl leading-snug font-semibold"
          />
        </div>
        <QuietField
          key={`${task.id}-details`}
          label="Details"
          value={task.details}
          multiline
          placeholder="Add details"
          onSave={(details) => hub.act(Rules.editTask(task.id, { details }), "Changed details")}
          className="mt-2 min-h-24"
        />
        <Pictures taskId={task.id} editable />
        <Links task={task} />
        <input
          ref={files}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          multiple
          hidden
          onChange={(event) => {
            void addPictures(task.id, [...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <Button look="quiet" size="small" onClick={() => files.current?.click()}><ImagePlus size={16} /> Picture</Button>
        <Button look="quiet" size="small" onClick={() => dialog.set({ type: "date", taskId: task.id })}>
          <Calendar size={16} /> {task.date === null ? "Date" : relativeDay(task.date, today)}
        </Button>

        <HandoffBox task={task} />

        {note !== undefined && note.deletedAt === null && (
          <Link
            to="/projects/$projectId/notes/$noteId"
            params={{ projectId: note.projectId, noteId: note.id }}
            className="mt-4 flex min-h-10 items-center gap-2 rounded-lg px-2 hover:bg-hover"
          >
            <NotebookText size={16} className="text-muted" /> From the note “{note.title}”
          </Link>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-line px-4 pt-3 safe-bottom lg:pb-4">
        {task.place === "done" ? (
          <Button onClick={() => reopen(task)}>Reopen</Button>
        ) : (
          <>
            {(task.place !== "t3" || task.handoff?.status === "failed") && (
              <Button look="strong" onClick={() => handOver(task)}>Give to T3 Code</Button>
            )}
            {task.place === "today" || task.place === "t3" ? (
              <Button onClick={() => putBack(task)}>Put back</Button>
            ) : (
              <Button onClick={() => toToday(task)}>Today</Button>
            )}
            <Button onClick={() => { open(undefined); finish(task); }}>Done</Button>
          </>
        )}
      </div>
    </aside>
  );
};
