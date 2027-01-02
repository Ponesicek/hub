import { addDays, parseDay } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import { newId } from "@hub/domain/ids";
import { profilesOf } from "@hub/domain/profiles";
import { bigOf } from "@hub/domain/tasks";
import { freeColor, visibleProjects } from "@hub/domain/views";
import { useNavigate } from "@tanstack/react-router";
import { Check, Computer, FileText, Layers } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Field, Modal, Toggle } from "~/components/form.tsx";
import { KeyHint, KeyList } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { StatusIcon } from "~/components/status-icon.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Input } from "~/components/ui/input.tsx";
import { Kbd } from "~/components/ui/kbd.tsx";

import { chooseProject, dialog, handOver, linkPullRequest, setDate, swapToday, type AfterProject, type DialogState } from "../actions.ts";
import { hub, useHubState, useServer, useToday } from "../hub.ts";
import { isOn, useMachines } from "../machines.ts";
import { currentProfileIds, useProfile, useShownState } from "../profile.ts";
import { settleCursor } from "../ui/cursor.ts";
import { exactDay, nextMondayAfter } from "../ui/format.ts";
import { useKeys, useNumbers } from "../ui/keys.ts";
import { say, sayDone, sayProblem } from "../ui/toast.ts";
import { CaptureDialog } from "./CaptureBox.tsx";
import { AddDocumentDialog, LinkDialog, MoveDocumentDialog } from "./DocumentDialogs.tsx";
import { IntoDialog } from "./IntoDialog.tsx";
import { LabelDialog, LabelsDialog } from "./Labels.tsx";
import { PlanDialog } from "./Planned.tsx";
import { PriorityDialog } from "./Priority.tsx";
import { ProfileDialog, ProfilePicks, useShowProfile } from "./Profiles.tsx";
import { PromptDialog } from "./PromptDialog.tsx";
import { ColorPicker, FolderField, saveFolder } from "./ProjectSettings.tsx";

const close = () => {
  dialog.set(null);
  settleCursor();
};
const choice =
  "flex min-h-8.5 w-full items-center gap-2.5 rounded-md px-2 text-left text-fg-2 outline-none hover:bg-hover hover:text-foreground focus-visible:bg-selected focus-visible:text-foreground pointer-coarse:min-h-11";

interface Choice {
  readonly id: string;
  readonly content: ReactNode;
  readonly pick: () => void;
}

/** A question with a list of answers. Move with the usual keys, or press an answer's number. */
const Choices = ({ choices }: { readonly choices: ReadonlyArray<Choice> }) => {
  const list = useRef<HTMLDivElement>(null);
  const move = (step: 1 | -1) => () => {
    const buttons = [...(list.current?.querySelectorAll("button") ?? [])];
    const index = buttons.findIndex((button) => button === document.activeElement);
    buttons[Math.min(buttons.length - 1, Math.max(0, index + step))]?.focus();
  };
  useKeys([["down", move(1)], ["up", move(-1)]]);
  useNumbers(choices.map(({ pick }) => pick));
  return (
    <div ref={list} className="-mx-2">
      {choices.map(({ id, content, pick }, index) => (
        <button key={id} type="button" className={choice} onClick={pick}>
          {content} {index < 9 && <Kbd>{index + 1}</Kbd>}
        </button>
      ))}
    </div>
  );
};

const SwapDialog = ({ taskId, projectId, order }: Extract<DialogState, { type: "swap" }>) => {
  const all = useHubState();
  const state = useShownState(projectId ?? all.task.get(taskId)?.projectId);
  return (
    <Modal onClose={close} title="Today is full">
      <p className="text-pretty text-fg-3">Which one goes back to Next to make room for “{all.task.get(taskId)?.title}”?</p>
      <Choices
        choices={Rules.todayTasks(state).map((task) => ({
          id: task.id,
          content: <><StatusIcon place="today" /> <span className="min-w-0 flex-1 wrap-anywhere">{task.title}</span></>,
          pick: () => { close(); swapToday(taskId, task.id, projectId, order); },
        }))}
      />
    </Modal>
  );
};

const titles: Record<AfterProject, string> = {
  next: "Which project?",
  today: "Which project is it for?",
  start: "Which project is it for?",
  t3: "Which project should T3 Code work in?",
  machine: "Which project should T3 Code work in?",
  note: "Which project should the document go in?",
};

const ProjectDialog = ({ taskId, after, wishes }: Extract<DialogState, { type: "project" }>) => {
  const state = useHubState();
  const current = state.task.get(taskId)?.projectId;
  const projects = visibleProjects(useShownState(current)).filter((project) => project.status !== "dropped");
  const pick = (projectId: string | null) => {
    const task = state.task.get(taskId);
    if (task === undefined) return;
    close();
    chooseProject(task, projectId, after, wishes);
  };
  return (
    <Modal onClose={close} title={titles[after]}>
      <Choices
        choices={[
          ...projects.map((project) => ({
            id: project.id,
            content: <><ProjectMark color={project.color} /> <span className="flex-1">{project.name}</span> {project.id === current && <Check aria-label="Now" className="size-3.5 text-fg-2" />}</>,
            pick: () => pick(project.id),
          })),
          ...(after === "note" ? [{ id: "none", content: <><FileText className="size-3.5 text-fg-3" /> <span className="flex-1">No project</span></>, pick: () => pick(null) }] : []),
          { id: "new", content: <><ProjectMark color={undefined} /> <span className="flex-1 text-fg-3">New project</span></>, pick: () => dialog.set({ type: "new-project", taskId, after, wishes }) },
        ]}
      />
    </Modal>
  );
};

const NewProjectDialog = ({ taskId, after, wishes }: Extract<DialogState, { type: "new-project" }>) => {
  const state = useHubState();
  const server = useServer();
  const navigate = useNavigate();
  const [color, setColor] = useState(() => freeColor(visibleProjects(state)));
  const [asks, setAsks] = useState(false);
  const [profileIds, setProfileIds] = useState(currentProfileIds);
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
      Rules.createProject(state, { name, color, goal: text("goal"), finishedWhen: text("finishedWhen"), asksForPullRequest: asks, profileIds }, Date.now(), id),
      `Added ${name}`,
    );
    if (server?.deviceId != null && folder.trim() !== "") await saveFolder(id, server.deviceId, folder.trim());
    close();
    const task = taskId === undefined ? undefined : hub.store.state.task.get(taskId);
    if (task !== undefined && after !== undefined) chooseProject(task, id, after, wishes);
    else void navigate({ to: "/projects/$projectId", params: { projectId: id } });
  };
  return (
    <Modal onClose={close} title="New project">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit(new FormData(event.currentTarget)).catch(sayProblem);
        }}
      >
        <Field label="Name" name="name" required maxLength={200} />
        <Field label="Goal" name="goal" placeholder="One small game that friends finish" />
        <Field label="Finished when" name="finishedWhen" placeholder="Three caves, one ending, a download page" />
        <ColorPicker value={color} onChange={setColor} />
        <ProfilePicks value={profileIds} onChange={setProfileIds} />
        {server?.kind === "device" && <FolderField value={folder} onChange={setFolder} />}
        <Toggle checked={asks} onChange={setAsks} label="Ask T3 Code for a pull request" hint="Adds “open a pull request” to the first message." />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit">Create</Button>
        </div>
      </form>
    </Modal>
  );
};

/** Which machine gets a task. One that doesn't have the project yet asks for its folder first. */
const MachineDialog = ({ taskId, projectId }: Extract<DialogState, { type: "machine" }>) => {
  const state = useHubState();
  const server = useServer();
  const machines = useMachines();
  const task = state.task.get(taskId);
  const ready = Rules.devicesFor(state, projectId);
  const first = Rules.deviceFor(state, projectId, server?.deviceId ?? null, isOn);
  const devices = Rules.shownDevices(state);
  const inOrder = [...devices.filter(({ id }) => ready.includes(id)), ...devices.filter(({ id }) => !ready.includes(id))];
  const about = (id: string): string =>
    [
      ...(ready.includes(id) ? [] : ["no folder yet"]),
      ...(id !== server?.deviceId && machines?.get(id)?.isOn === false ? ["off"] : []),
      ...(machines?.get(id)?.t3 === false ? ["no T3 Code"] : []),
    ].join(", ");
  return (
    <Modal onClose={close} title="Which machine should T3 Code work on?">
      <Choices
        choices={inOrder.map(({ id, name }) => ({
          id,
          content: (
            <>
              <Computer className="size-3.5 text-fg-3" /> <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="text-xs text-fg-3">{about(id)}</span>
              {id === first && <Check aria-label="The usual one" className="size-3.5 text-fg-2" />}
            </>
          ),
          pick: () => {
            if (!ready.includes(id)) return dialog.set({ type: "folder", projectId, deviceId: id, handOver: taskId });
            close();
            if (task !== undefined) handOver(task, {}, projectId, id);
          },
        }))}
      />
    </Modal>
  );
};

const FolderDialog = ({ projectId, deviceId: other, handOver: taskId, wishes, prompt }: Extract<DialogState, { type: "folder" }>) => {
  const state = useHubState();
  const server = useServer();
  const [folder, setFolder] = useState("");
  const project = state.project.get(projectId);
  const deviceId = other ?? server?.deviceId ?? null;
  const machine = other === undefined || other === server?.deviceId ? undefined : state.device.get(other)?.name;
  const submit = async () => {
    if (deviceId === null || folder.trim() === "" || !(await saveFolder(projectId, deviceId, folder.trim()))) return;
    close();
    const task = taskId === undefined ? undefined : hub.store.state.task.get(taskId);
    if (prompt === true) dialog.set({ type: "prompt", projectId });
    else if (task !== undefined) handOver(task, wishes, projectId, other);
    else await hub.call((rpc) => rpc.OpenProject({ projectId }));
  };
  return (
    <Modal onClose={close} title={`Where is ${project?.name ?? "the project"}'s code?`}>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); submit().catch(sayProblem); }}>
        <FolderField value={folder} onChange={setFolder} machine={machine} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit">{prompt === true ? "Save" : taskId === undefined ? "Save and open" : "Save and give to T3 Code"}</Button>
        </div>
      </form>
    </Modal>
  );
};

const SplitDialog = ({ taskId }: Extract<DialogState, { type: "split" }>) => {
  const state = useHubState();
  const [text, setText] = useState("");
  const task = state.task.get(taskId);
  const big = task === undefined ? undefined : bigOf(state, task);
  return (
    <Modal onClose={close} title="Split it up">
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
        <p className="text-fg-3">Write the smaller steps of “{task?.title}”, one on each line. {big === undefined ? "They become its sub-tasks." : `They replace it in “${big.title}”.`}</p>
        <textarea aria-label="Smaller steps" value={text} onChange={(event) => setText(event.target.value)} rows={5} className="w-full resize-y rounded-md border border-input bg-control px-2.5 py-2 outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:text-base" />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit">Split</Button>
        </div>
      </form>
    </Modal>
  );
};

const PullRequestDialog = ({ taskId }: Extract<DialogState, { type: "pull-request" }>) => {
  const task = useHubState().task.get(taskId);
  if (task === undefined) return null;
  return (
    <Modal onClose={close} title="Link a pull request">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (linkPullRequest(task, String(new FormData(event.currentTarget).get("url") ?? ""))) close();
        }}
      >
        <Field label="Address on GitHub" name="url" required inputMode="url" placeholder="https://github.com/you/project/pull/1" hint="While the task is in progress, merging finishes it." />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit">Link</Button>
        </div>
      </form>
    </Modal>
  );
};

const DayChoices = ({ onPick, more }: { readonly onPick: (day: string | null) => void; readonly more?: { readonly label: string; readonly day: string | null } | undefined }) => {
  const today = useToday();
  const [text, setText] = useState("");
  const typed = parseDay(text, today);
  const field = useRef<HTMLInputElement>(null);
  useKeys([["edit", () => field.current?.focus()]]);
  const options = [
    { label: "Tomorrow", day: addDays(today, 1) },
    { label: "Next Monday", day: addDays(today, nextMondayAfter(today)) },
    { label: "In a month", day: addDays(today, 30) },
  ];
  return (
    <div>
      <Choices
        choices={[...options, ...(more === undefined ? [] : [more])].map(({ label, day }) => ({
          id: label,
          content: <><span className="flex-1">{label}</span> {day !== null && <span className="text-xs text-fg-3">{exactDay(day)}</span>}</>,
          pick: () => onPick(day),
        }))}
      />
      <form
        className="relative mt-2 pointer-coarse:hidden"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed !== undefined) onPick(typed);
        }}
      >
        <Input ref={field} aria-label="Another day" aria-invalid={text.trim().length > 3 && typed === undefined} value={text} onChange={(event) => setText(event.target.value)} placeholder="Or type a day: fri, in 2 weeks, jan 5" className="pr-28" />
        <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1.5 text-xs text-fg-3">
          {typed !== undefined ? <>{exactDay(typed)} <Kbd>↵</Kbd></> : text === "" && <KeyHint of="edit" />}
        </span>
      </form>
      {/* A phone has a better way to pick a day than its keyboard. */}
      <form
        className="mt-2 flex gap-2 pointer-fine:hidden"
        onSubmit={(event) => {
          event.preventDefault();
          const day = String(new FormData(event.currentTarget).get("day") ?? "");
          if (/^\d{4}-\d{2}-\d{2}$/.test(day)) onPick(day);
        }}
      >
        <Input type="date" name="day" aria-label="Choose a date" min={addDays(today, 1)} required />
        <Button type="submit" variant="outline" className="h-8">Choose</Button>
      </form>
    </div>
  );
};

const DateDialog = ({ taskId }: Extract<DialogState, { type: "date" }>) => {
  const task = useHubState().task.get(taskId);
  if (task === undefined) return null;
  return (
    <Modal onClose={close} title={task.place === "inbox" ? "Hide it until when?" : "Remind you when?"}>
      <DayChoices
        onPick={(day) => {
          close();
          setDate(task, day);
        }}
        more={task.date === null ? undefined : { label: "Remove the date", day: null }}
      />
    </Modal>
  );
};

const PauseDialog = ({ projectId }: Extract<DialogState, { type: "pause" }>) => {
  const project = useHubState().project.get(projectId);
  return (
    <Modal onClose={close} title={`Pause ${project?.name ?? "project"} until when?`}>
      <DayChoices
        onPick={(day) => {
          close();
          hub.act(Rules.pauseProject(projectId, day, Date.now()), `Paused ${project?.name ?? "a project"}`);
          sayDone("Paused");
        }}
        more={{ label: "Until I start it again", day: null }}
      />
    </Modal>
  );
};

const ProfilesDialog = () => {
  const profiles = profilesOf(useHubState());
  const current = useProfile();
  const showProfile = useShowProfile();
  const item = (id: string | null, name: string): Choice => ({
    id: id ?? "all",
    content: <><Layers className="size-3.5 text-fg-3" /> <span className="min-w-0 flex-1 truncate">{name}</span> {id === (current?.id ?? null) && <Check aria-label="Now" className="size-3.5 text-fg-2" />}</>,
    pick: () => { close(); showProfile(id); },
  });
  const action = (id: string, name: string, pick: () => void): Choice => ({ id, content: <><span className="size-3.5" /> <span className="min-w-0 flex-1 truncate text-fg-3">{name}</span></>, pick });
  return (
    <Modal onClose={close} title="Which projects do you want to see?">
      <Choices
        choices={[
          item(null, "All projects"),
          ...profiles.map(({ id, name }) => item(id, name)),
          ...(current === undefined ? [] : [action("edit", `Edit “${current.name}”`, () => dialog.set({ type: "profile", profileId: current.id }))]),
          action("new", "New profile", () => dialog.set({ type: "profile" })),
        ]}
      />
    </Modal>
  );
};

export const Dialogs = () => {
  const current = dialog.use();
  switch (current?.type) {
    case "capture":
      return <CaptureDialog open onDone={(message) => { close(); if (message !== undefined) say(message); }} />;
    case "prompt":
      return <PromptDialog {...current} onClose={close} />;
    case "keys":
      return <Modal onClose={close} title="Keyboard" className="max-w-3xl"><KeyList /></Modal>;
    case "swap":
      return <SwapDialog {...current} />;
    case "project":
      return <ProjectDialog {...current} />;
    case "new-project":
      return <NewProjectDialog {...current} />;
    case "machine":
      return <MachineDialog {...current} />;
    case "folder":
      return <FolderDialog {...current} />;
    case "split":
      return <SplitDialog {...current} />;
    case "date":
      return <DateDialog {...current} />;
    case "plan":
      return <PlanDialog {...current} onClose={close} />;
    case "profiles":
      return <ProfilesDialog />;
    case "profile":
      return <ProfileDialog {...current} onClose={close} />;
    case "pause":
      return <PauseDialog {...current} />;
    case "move-document":
      return <MoveDocumentDialog {...current} onClose={close} />;
    case "into":
      return <IntoDialog {...current} onClose={close} />;
    case "priority":
      return <PriorityDialog {...current} onClose={close} />;
    case "labels":
      return <LabelsDialog {...current} onClose={close} />;
    case "label":
      return <LabelDialog {...current} onClose={close} />;
    case "add-document":
      return <AddDocumentDialog {...current} onClose={close} />;
    case "pull-request":
      return <PullRequestDialog {...current} />;
    case "link":
      return <LinkDialog {...current} onClose={close} />;
    case undefined:
      return null;
  }
};
