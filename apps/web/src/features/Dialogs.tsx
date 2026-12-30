import { addDays } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import { newId } from "@hub/domain/ids";
import { visibleProjects } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { chooseProject, dialog, freeColor, handOver, setDate, swapToday, type AfterProject, type DialogState } from "../actions.ts";
import { hub, useHubState, useServer, useToday } from "../hub.ts";
import { Button, Key } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { nextMondayAfter, relativeDay } from "../ui/format.ts";
import { Ribbon } from "../ui/Ribbon.tsx";
import { Switch } from "../ui/Switch.tsx";
import { say, sayDone, sayProblem } from "../ui/Toast.tsx";
import { CaptureBox } from "./CaptureBox.tsx";
import { ColorPicker, FolderField, saveFolder } from "./ProjectSettings.tsx";

const close = () => dialog.set(null);
const choice = "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left hover:bg-hover";

const SwapDialog = ({ taskId, projectId }: Extract<DialogState, { type: "swap" }>) => {
  const state = useHubState();
  return (
    <Dialog open onClose={close} title="Today is full">
      <p className="mb-2 text-muted">Which one goes back to Next to make room for “{state.task.get(taskId)?.title}”?</p>
      {Rules.todayTasks(state).map((task) => (
        <button key={task.id} type="button" className={choice} onClick={() => { close(); swapToday(taskId, task.id, projectId); }}>
          <Ribbon color={state.project.get(task.projectId ?? "")?.color} /> <span className="min-w-0 wrap-anywhere">{task.title}</span>
        </button>
      ))}
    </Dialog>
  );
};

const titles: Record<AfterProject, string> = {
  next: "Which project?",
  today: "Which project is it for?",
  t3: "Which project should T3 Code work in?",
  note: "Which project should the note go in?",
};

const ProjectDialog = ({ taskId, after }: Extract<DialogState, { type: "project" }>) => {
  const state = useHubState();
  const projects = visibleProjects(state).filter((project) => project.status !== "dropped");
  const pick = (projectId: string | undefined) => {
    const task = state.task.get(taskId);
    if (projectId === undefined || task === undefined) return;
    close();
    chooseProject(task, projectId, after);
  };
  return (
    <Dialog open onClose={close} title={titles[after]}>
      <div onKeyDown={(event) => /^[1-9]$/.test(event.key) && pick(projects[Number(event.key) - 1]?.id)}>
        {projects.map((project, index) => (
          <button key={project.id} type="button" className={choice} onClick={() => pick(project.id)}>
            <Ribbon color={project.color} /> <span className="flex-1">{project.name}</span> {index < 9 && <Key>{index + 1}</Key>}
          </button>
        ))}
        <button type="button" className={`${choice} text-muted`} onClick={() => dialog.set({ type: "new-project", taskId, after })}>
          <Ribbon color={undefined} /> New project
        </button>
      </div>
    </Dialog>
  );
};

const NewProjectDialog = ({ taskId, after }: Extract<DialogState, { type: "new-project" }>) => {
  const state = useHubState();
  const server = useServer();
  const navigate = useNavigate();
  const [color, setColor] = useState(() => freeColor(visibleProjects(state)));
  const [asks, setAsks] = useState(false);
  const [folder, setFolder] = useState("");
  const submit = async (form: FormData) => {
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const name = text("name");
    if (name === "") return;
    const id = newId();
    // Check the folder first, so a typo doesn't leave half a project behind.
    if (folder.trim() !== "" && !(await hub.call((rpc) => rpc.CheckFolder({ path: folder.trim() }))).exists) {
      return sayProblem(`There's no folder at ${folder.trim()}.`);
    }
    hub.act(
      Rules.createProject(state, { name, color, goal: text("goal"), finishedWhen: text("finishedWhen"), asksForPullRequest: asks }, Date.now(), id),
      `Added ${name}`,
    );
    if (server?.deviceId != null && folder.trim() !== "") await saveFolder(id, server.deviceId, folder.trim());
    close();
    const task = taskId === undefined ? undefined : hub.store.state.task.get(taskId);
    if (task !== undefined && after !== undefined) chooseProject(task, id, after);
    else void navigate({ to: "/projects/$projectId", params: { projectId: id } });
  };
  return (
    <Dialog open onClose={close} title="New project">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit(new FormData(event.currentTarget)).catch(sayProblem);
        }}
      >
        <label className="font-semibold">Name<input name="name" required maxLength={200} className="field mt-1 font-normal" /></label>
        <label className="font-semibold">Goal<input name="goal" placeholder="One small game that friends finish" className="field mt-1 font-normal" /></label>
        <label className="font-semibold">Finished when<input name="finishedWhen" placeholder="Three caves, one ending, a download page" className="field mt-1 font-normal" /></label>
        <ColorPicker value={color} onChange={setColor} />
        {server?.kind === "device" && <FolderField value={folder} onChange={setFolder} />}
        <Switch checked={asks} onChange={setAsks} hint="Adds “open a pull request” to the first message.">Ask T3 Code for a pull request</Switch>
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={close}>Cancel</Button>
          <Button type="submit" look="strong">Create</Button>
        </div>
      </form>
    </Dialog>
  );
};

const FolderDialog = ({ projectId, handOver: taskId }: Extract<DialogState, { type: "folder" }>) => {
  const state = useHubState();
  const server = useServer();
  const [folder, setFolder] = useState("");
  const project = state.project.get(projectId);
  const submit = async () => {
    if (server?.deviceId == null || folder.trim() === "" || !(await saveFolder(projectId, server.deviceId, folder.trim()))) return;
    close();
    const task = taskId === undefined ? undefined : hub.store.state.task.get(taskId);
    if (task !== undefined) handOver(task, projectId);
    else await hub.call((rpc) => rpc.OpenProject({ projectId }));
  };
  return (
    <Dialog open onClose={close} title={`Where is ${project?.name ?? "the project"}'s code?`}>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); submit().catch(sayProblem); }}>
        <FolderField value={folder} onChange={setFolder} />
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={close}>Cancel</Button>
          <Button type="submit" look="strong">{taskId === undefined ? "Save and open" : "Save and give to T3 Code"}</Button>
        </div>
      </form>
    </Dialog>
  );
};

const SplitDialog = ({ taskId }: Extract<DialogState, { type: "split" }>) => {
  const state = useHubState();
  const [text, setText] = useState("");
  return (
    <Dialog open onClose={close} title="Split it up">
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const changes = Rules.splitTask(state, taskId, text.split("\n"), Date.now());
          if (changes.length === 0) return;
          hub.act(changes, "Split a task");
          close();
          sayDone("The parts are at the top of Next");
        }}
      >
        <p className="text-muted">Write the smaller steps of “{state.task.get(taskId)?.title}”, one on each line. They replace it.</p>
        <textarea aria-label="Smaller steps" value={text} onChange={(event) => setText(event.target.value)} rows={5} className="field resize-y" />
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={close}>Cancel</Button>
          <Button type="submit" look="strong">Split</Button>
        </div>
      </form>
    </Dialog>
  );
};

const DayChoices = ({ onPick, more }: { readonly onPick: (day: string | null) => void; readonly more?: { readonly label: string; readonly day: string | null } | undefined }) => {
  const today = useToday();
  const options = [
    { label: "Tomorrow", day: addDays(today, 1) },
    { label: "Next Monday", day: addDays(today, nextMondayAfter(today)) },
    { label: "In a month", day: addDays(today, 30) },
  ];
  return (
    <>
      {options.map(({ label, day }) => (
        <button key={label} type="button" className={choice} onClick={() => onPick(day)}>
          <span className="flex-1">{label}</span> <span className="text-sm text-muted">{relativeDay(day, today)}</span>
        </button>
      ))}
      <form
        className="mt-2 flex gap-2 px-3"
        onSubmit={(event) => {
          event.preventDefault();
          const day = String(new FormData(event.currentTarget).get("day") ?? "");
          if (/^\d{4}-\d{2}-\d{2}$/.test(day)) onPick(day);
        }}
      >
        <input type="date" name="day" aria-label="Another day" min={addDays(today, 1)} required className="field" />
        <Button type="submit">Choose</Button>
      </form>
      {more !== undefined && <button type="button" className={`${choice} mt-2`} onClick={() => onPick(more.day)}>{more.label}</button>}
    </>
  );
};

const DateDialog = ({ taskId }: Extract<DialogState, { type: "date" }>) => {
  const task = useHubState().task.get(taskId);
  if (task === undefined) return null;
  return (
    <Dialog open onClose={close} title={task.place === "inbox" ? "Hide it until when?" : "Remind you when?"}>
      <DayChoices
        onPick={(day) => {
          close();
          setDate(task, day);
        }}
        more={task.date === null ? undefined : { label: "Remove the date", day: null }}
      />
    </Dialog>
  );
};

const PauseDialog = ({ projectId }: Extract<DialogState, { type: "pause" }>) => {
  const project = useHubState().project.get(projectId);
  return (
    <Dialog open onClose={close} title={`Pause ${project?.name ?? "project"} until when?`}>
      <DayChoices
        onPick={(day) => {
          close();
          hub.act(Rules.pauseProject(projectId, day, Date.now()), `Paused ${project?.name ?? "a project"}`);
          sayDone("Paused");
        }}
        more={{ label: "Until I start it again", day: null }}
      />
    </Dialog>
  );
};

export const Dialogs = () => {
  const current = dialog.use();
  switch (current?.type) {
    case "capture":
      return (
        <Dialog open onClose={close} title="Add something">
          <CaptureBox onDone={(message) => { close(); if (message !== undefined) say(message); }} />
        </Dialog>
      );
    case "swap":
      return <SwapDialog {...current} />;
    case "project":
      return <ProjectDialog {...current} />;
    case "new-project":
      return <NewProjectDialog {...current} />;
    case "folder":
      return <FolderDialog {...current} />;
    case "split":
      return <SplitDialog {...current} />;
    case "date":
      return <DateDialog {...current} />;
    case "pause":
      return <PauseDialog {...current} />;
    case undefined:
      return null;
  }
};
