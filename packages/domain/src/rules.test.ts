import type { Change, TaskSort } from "@hub/contracts/model";
import { describe, expect, it } from "vite-plus/test";

import { tasksByColumn } from "./board.ts";
import { parseCapture, parsePrompt, suggestProject } from "./capture.ts";
import { makeClock } from "./clock.ts";
import { addDays, dayOf, parseDay } from "./days.ts";
import { exportFiles } from "./export.ts";
import { ganttOf } from "./gantt.ts";
import { handoffMessage } from "./handoff.ts";
import { backlinksTo, documentsOf, homeId, pathTo, plainMarkdown, wordsOf } from "./notes.ts";
import { labelProgress, labelsIn, labelsOf } from "./labels.ts";
import { giveKeys, giveNumbers, keyProblem, shortIdOf, taskByShortId, withKey } from "./numbers.ts";
import { profilesOf, removeProfile, saveProfile, shownIn } from "./profiles.ts";
import { readPullRequest } from "./pull-requests.ts";
import * as Rules from "./rules.ts";
import { applyDeltas, emptyReplica, isCanceled, stamp } from "./state.ts";
import { bigOf, hasPlan, isHandedOver, mayBeFinished, placeOf, plannedOf, planOf, progressOf, statusOf, subTasks } from "./tasks.ts";
import { activityOf, binView, inboxView, search, todayView, weeklyWork } from "./views.ts";

const NOW = new Date(2026, 11, 30, 12).getTime();
const DAY = 86_400_000;
const today = dayOf(NOW);

const makeHub = () => {
  const clock = makeClock("test");
  let replica = emptyReplica;
  const hub = {
    get state() {
      return replica.state;
    },
    act: (changes: ReadonlyArray<Change>) => {
      replica = applyDeltas(replica, stamp(changes, clock, NOW));
    },
    task: (id: string) => replica.state.task.get(id)!,
    next: (projectId: string) => Rules.nextTasks(replica.state, projectId).map((item) => item.id),
  };
  hub.act(Rules.createProject(hub.state, { name: "Cave game", color: "coral" }, NOW, "cave"));
  hub.act(Rules.createProject(hub.state, { name: "Email app", color: "sky" }, NOW, "email"));
  return hub;
};

const withTasks = (...ids: ReadonlyArray<string>) => {
  const hub = makeHub();
  for (const id of ids) hub.act(Rules.createTask(hub.state, { title: id, projectId: "cave" }, NOW, id));
  return hub;
};

describe("capture", () => {
  const { state } = makeHub();
  it.each([
    ["bats follow the lantern #cave", { title: "Bats follow the lantern", projectId: "cave", links: [] }],
    ["#EMAIL-APP wrap lines", { title: "Wrap lines", projectId: "email", links: [] }],
    ["fix issue #42", { title: "Fix issue #42", projectId: null, links: [] }],
    ["https://a.test/x#cave", { title: "https://a.test/x#cave", projectId: null, links: ["https://a.test/x#cave"] }],
    ["read this https://a.test #game", { title: "Read this", projectId: "cave", links: ["https://a.test"] }],
    ["   ", { title: "", projectId: null, links: [] }],
  ])("reads %j", (text, expected) => {
    expect(parseCapture(state, text)).toEqual(expected);
  });

  it("leaves a prompt as you wrote it, without the project", () => {
    expect(parsePrompt(state, "#cave merge all open PRs,\n  but not #42")).toEqual({ prompt: "merge all open PRs,\n  but not #42", projectId: "cave" });
    expect(parsePrompt(state, "merge #42")).toEqual({ prompt: "merge #42", projectId: null });
  });

  it("suggests the project a task mentions", () => {
    expect(suggestProject(state, "Emails with pictures open slowly")?.id).toBe("email");
    expect(suggestProject(state, "buy milk")).toBeUndefined();
  });
});

describe("the short id of a task", () => {
  type Numbers = Readonly<Record<string, number>>;
  const list = (numbers: Numbers) => Object.entries(numbers).map(([projectId, number]) => ({ projectId, number }));
  const give = (tasks: ReadonlyArray<readonly [string, string | null, Numbers]>, arrived: Readonly<Record<string, Numbers>> = {}, last: Numbers = {}) => {
    const given = giveNumbers(tasks.map(([id, projectId, numbers]) => ({ id, projectId, numbers: list(numbers) })), new Map(Object.entries(arrived).map(([id, had]) => [id, list(had)])), last);
    return { ...Object.fromEntries([...given.changed].map(([id, numbers]) => [id, Object.fromEntries(numbers.map((item) => [item.projectId, item.number]))])), last: given.last };
  };

  it("counts in each project, up from the highest number there ever was", () => {
    expect(give([["a", "hub", {}], ["b", "tea", {}], ["c", "hub", {}], ["inbox", null, {}]])).toEqual({ a: { hub: 1 }, b: { tea: 1 }, c: { hub: 2 }, last: { hub: 2, tea: 1 } });
    expect(give([["a", "hub", {}], ["b", "hub", { hub: 4 }]], {}, { hub: 9 })).toEqual({ a: { hub: 10 }, last: { hub: 10 } });
  });

  it("is another one in another project, and the first one again when it's back", () => {
    expect(give([["a", "tea", { hub: 3 }]])).toEqual({ a: { hub: 3, tea: 1 }, last: { hub: 3, tea: 1 } });
    expect(give([["a", "hub", { hub: 3, tea: 1 }]])).toEqual({ last: { hub: 3, tea: 1 } });
  });

  it("stays what it is here, and a number that's taken goes to nobody else", () => {
    // Another hub's task is older, but comes in with a number that one here has.
    expect(give([["theirs", "hub", { hub: 1 }], ["ours", "hub", { hub: 1 }], ["free", "hub", { hub: 7 }]], { theirs: {}, free: {} })).toEqual({ theirs: { hub: 8 }, last: { hub: 8 } });
    // A computer that was on its own gave other numbers to what both have, and one in another project.
    expect(give([["a", "hub", { hub: 2, tea: 5 }], ["b", "hub", { hub: 1 }]], { a: { hub: 1 }, b: { hub: 2 } })).toEqual({ a: { hub: 1, tea: 5 }, b: { hub: 2 }, last: { hub: 2, tea: 5 } });
    expect(give([["a", "hub", {}]], { a: { hub: 3 } })).toEqual({ a: { hub: 3 }, last: { hub: 3 } });
  });

  it("starts with a key that no other project has", () => {
    const keys = (projects: ReadonlyArray<readonly [string, ReadonlyArray<string>]>, ...arrived: ReadonlyArray<string>) =>
      Object.fromEntries(giveKeys(projects.map(([name, known]) => ({ id: name, name, keys: known })), new Set(arrived)));
    expect(keys([["Hub", []], ["hub!", []], ["Hubble", []], ["Čaj 2", []], ["3D printer", []], ["日本", []]])).toEqual({ Hub: ["HUB"], "hub!": ["HUB2"], Hubble: ["HUBB"], "Čaj 2": ["CAJ"], "3D printer": ["DPR"], 日本: ["TAS"] });
    expect(keys([["New", ["TEA", "OLD"]], ["Here", ["TEA"]]], "New")).toEqual({ New: ["NEW", "OLD"] });
    // An earlier key still belongs to older ids.
    expect(keys([["Tea", []], ["Coffee", ["COF", "TEA"]]])).toEqual({ Tea: ["TEA2"] });
  });

  it("finds the task, also by the ids it had before, and goes along to T3 Code and the spreadsheet", () => {
    const hub = withTasks("a", "b");
    expect(shortIdOf(hub.state, hub.task("a"))).toBeUndefined();
    hub.act([
      { kind: "project", id: "cave", fields: { keys: ["CAV"] } },
      { kind: "project", id: "email", fields: { keys: ["EMA"] } },
      { kind: "task", id: "a", fields: { numbers: [{ projectId: "cave", number: 12 }] } },
      { kind: "task", id: "b", fields: { numbers: [{ projectId: "cave", number: 1 }], title: "Like CAV-12" } },
    ]);
    expect(search(hub.state, "cav-12").map((item) => item.id)).toEqual(["a", "b"]);
    expect(taskByShortId(hub.state, "EMA-12")).toBeUndefined();
    expect(handoffMessage(hub.state, hub.task("a"), [])).toContain("This task, CAV-12, was sent from Hub, the app");
    expect(exportFiles(hub.state)["Cave game/Tasks.csv"]).toMatch(/^a,.*,CAV-12$/m);

    expect(keyProblem(hub.state, "cave", "EMA")).toContain("Email app has");
    expect(keyProblem(hub.state, "cave", "1A")).toContain("starts with a letter");
    expect(keyProblem(hub.state, "cave", "BAT")).toBeUndefined();
    hub.act(Rules.editProject("cave", { keys: withKey(hub.state.project.get("cave")!, "BAT") }));
    expect(shortIdOf(hub.state, hub.task("a"))).toBe("BAT-12");
    expect(keyProblem(hub.state, "email", "CAV")).toContain("Older task IDs of Cave game");
    hub.act(Rules.changeProject(hub.state, "a", "email"));
    // Until the home hub gave it a number there.
    expect(shortIdOf(hub.state, hub.task("a"))).toBeUndefined();
    hub.act([{ kind: "task", id: "a", fields: { numbers: [...hub.task("a").numbers, { projectId: "email", number: 1 }] } }]);
    expect(shortIdOf(hub.state, hub.task("a"))).toBe("EMA-1");
    expect(["cav-12", " bat-12 ", "EMA-1"].map((id) => taskByShortId(hub.state, id)?.id)).toEqual(["a", "a", "a"]);
    hub.act(Rules.removeTask(hub.state, "a", NOW));
    expect(taskByShortId(hub.state, "EMA-1")).toBeUndefined();
  });
});

describe("a canceled task", () => {
  it("is over, but isn't work that was done", () => {
    const hub = withTasks("a", "b", "c");
    hub.act(Rules.editTask("a", { date: today }));
    hub.act(Rules.putInToday(hub.state, "a", NOW));
    hub.act(Rules.editTask("a", { date: today }));
    hub.act(Rules.cancel(hub.state, "a", NOW));
    hub.act(Rules.cancel(hub.state, "b", NOW + 1));
    const columns = tasksByColumn(hub.state, "cave");
    expect([columns.today, columns.done, columns.canceled].map((tasks) => tasks.map((item) => item.id))).toEqual([[], [], ["b", "a"]]);
    expect(activityOf(hub.state).get("cave")).toMatchObject({ open: 1, history: [], moments: [] });
    expect(Rules.dueReminders(hub.state, today)).toEqual([]);
    expect(search(hub.state, "a")[0]?.place).toBe("canceled");
    expect(exportFiles(hub.state)["Cave game/Tasks.csv"]).toMatch(/^a,,Canceled,[^,]*,,[^,]*,,/m);
  });

  it("can be finished or opened again, and canceling can be undone", () => {
    const hub = withTasks("a");
    const cancel = Rules.cancel(hub.state, "a", NOW);
    const undo = Rules.inverse(hub.state, cancel, NOW);
    hub.act(cancel);
    hub.act(undo);
    expect(hub.task("a")).toMatchObject({ place: "next", doneAt: null, canceledAt: null });
    hub.act(cancel);
    hub.act(Rules.complete(hub.state, "a", NOW));
    expect(statusOf(hub.state, hub.task("a"))).toBe("done");
    hub.act(Rules.cancel(hub.state, "a", NOW));
    hub.act(Rules.putBack(hub.state, "a"));
    expect(statusOf(hub.state, hub.task("a"))).toBe("next");
  });

  it("isn't canceled any more once an older version finished it, which knows nothing of canceling", () => {
    const hub = withTasks("a");
    hub.act(Rules.cancel(hub.state, "a", NOW));
    hub.act([{ kind: "task", id: "a", fields: { place: "next", doneAt: null } }]);
    expect(isCanceled(hub.task("a"))).toBe(false);
    hub.act([{ kind: "task", id: "a", fields: { place: "done", doneAt: NOW + 1 } }]);
    expect(isCanceled(hub.task("a"))).toBe(false);
  });

  it("stays canceled, whatever becomes of its pull request", () => {
    const hub = withTasks("a");
    hub.act(Rules.handOver("a", "pc", NOW));
    hub.act(Rules.cancel(hub.state, "a", NOW));
    hub.act(Rules.pullRequestSeen(hub.state, hub.task("a"), { url: "https://github.com/me/cave/pull/1", repository: "me/cave", number: 1, state: "merged" }, NOW));
    expect(statusOf(hub.state, hub.task("a"))).toBe("canceled");
  });

  it("is crossed out in a document, and doesn't count for its label", () => {
    const hub = makeHub();
    const [bats, doors] = ["0000000000000bat", "000000000000door"] as const;
    for (const id of [bats, doors]) hub.act(Rules.createTask(hub.state, { title: id, projectId: "cave", labelIds: ["art"] }, NOW, id));
    hub.act(Rules.createLabel("cave", { name: "Art", color: "gold", date: null }, NOW, "art"));
    hub.act(Rules.cancel(hub.state, bats, NOW));
    expect(labelProgress(hub.state, "art")).toEqual({ done: 0, all: 1, finished: false });
    hub.act(Rules.complete(hub.state, doors, NOW));
    expect(labelProgress(hub.state, "art")).toEqual({ done: 1, all: 1, finished: true });
    expect(plainMarkdown(hub.state, `- [ ] Bats ^${bats}\n- [ ] Doors ^${doors}`)).toBe("- [x] ~~Bats~~\n- [x] Doors");
  });
});

describe("profiles", () => {
  const withProfiles = () => {
    const hub = withTasks("cave task");
    hub.act(Rules.createTask(hub.state, { title: "Wrap long mails", projectId: "email" }, NOW, "mail task"));
    hub.act(Rules.createTask(hub.state, { title: "Buy a cable" }, NOW, "loose"));
    hub.act(Rules.createNote("email", "Mail plans", "", "PC", NOW, "mail note"));
    hub.act(Rules.createNote(null, "Reading", "", "PC", NOW, "loose note"));
    hub.act(saveProfile(hub.state, { id: "main", name: "Main" }, ["cave", "email"]));
    hub.act(saveProfile(hub.state, { id: "job", name: "Job" }, ["email"]));
    return hub;
  };
  const projectsIn = (hub: ReturnType<typeof makeHub>, id: string | null, also?: string) => [...shownIn(hub.state, id, also).project.keys()];

  it("shows only its projects, and what has no project", () => {
    const hub = withProfiles();
    const job = shownIn(hub.state, "job");
    expect([...job.project.keys()]).toEqual(["email"]);
    expect([...job.task.keys()]).toEqual(["mail task", "loose"]);
    expect(search(job, "cave")).toEqual([]);
    expect(projectsIn(hub, "main")).toEqual(["cave", "email"]);
    expect([...documentsOf(shownIn(hub.state, "job")).byId.keys()]).toEqual(["mail note", "loose note"]);
    hub.act(saveProfile(hub.state, { id: "job", name: "Work" }, ["cave"]));
    expect(profilesOf(hub.state)).toEqual([{ id: "main", name: "Main" }, { id: "job", name: "Work" }]);
    expect([...documentsOf(shownIn(hub.state, "job")).byId.keys()]).toEqual(["loose note"]);
    expect(hub.state.project.get("email")?.profileIds).toEqual(["main"]);
  });

  it("shows everything without a profile or with one that's gone, and keeps what you have open", () => {
    const hub = withProfiles();
    expect(shownIn(hub.state, null)).toBe(hub.state);
    expect(projectsIn(hub, "job", "cave")).toEqual(["cave", "email"]);
    hub.act(removeProfile(hub.state, "job"));
    expect(shownIn(hub.state, "job")).toBe(hub.state);
    expect(profilesOf(hub.state).map((item) => item.name)).toEqual(["Main"]);
  });

  it("counts only its own tasks in Today", () => {
    const hub = withProfiles();
    hub.act(Rules.editSettings(hub.state, { todayLimit: 1 }));
    hub.act(Rules.putInToday(hub.state, "cave task", NOW));
    expect(Rules.todayIsFull(hub.state)).toBe(true);
    expect(Rules.todayIsFull(shownIn(hub.state, "job"))).toBe(false);
  });

  it("can be undone, also when nothing was set before", () => {
    const hub = makeHub();
    const changes = saveProfile(hub.state, { id: "job", name: "Job" }, ["email"]);
    const back = Rules.inverse(hub.state, changes, NOW);
    hub.act(changes);
    hub.act(back);
    expect(profilesOf(hub.state)).toEqual([]);
    expect(hub.state.project.get("email")?.profileIds).toEqual([]);
  });

  it("changes only the settings you changed", () => {
    const hub = withProfiles();
    expect(Rules.editSettings(hub.state, { todayLimit: null })).toEqual([{ kind: "settings", id: "settings", fields: { todayLimit: null } }]);
  });
});

describe("the board", () => {
  const ids = (hub: ReturnType<typeof makeHub>, labelId?: string) =>
    Object.fromEntries(Object.entries(tasksByColumn(hub.state, "cave", labelId)).map(([column, tasks]) => [column, tasks.map((item) => item.id)]));

  it("has each task where it is, and the latest finished one first", () => {
    const hub = withTasks("a", "b", "c", "d", "e");
    hub.act(Rules.createTask(hub.state, { title: "Elsewhere", projectId: "email" }, NOW, "mail"));
    hub.act(Rules.putInToday(hub.state, "b", NOW));
    hub.act(Rules.start(hub.state, "c"));
    hub.act(Rules.complete(hub.state, "d", NOW));
    hub.act(Rules.complete(hub.state, "e", NOW + 1));
    expect(ids(hub)).toEqual({ next: ["a"], today: ["b"], t3: ["c"], done: ["e", "d"], canceled: [] });
  });

  it("sorts only what's next, and can show one label", () => {
    const hub = withTasks("a", "b", "c", "d");
    for (const id of ["a", "b"]) hub.act(Rules.putInToday(hub.state, id, NOW));
    for (const id of ["b", "d"]) hub.act(Rules.editTask(id, { priority: "urgent" }));
    hub.act(Rules.editProject("cave", { sort: "priority" }));
    expect(ids(hub)).toEqual({ next: ["d", "c"], today: ["a", "b"], t3: [], done: [], canceled: [] });
    hub.act(Rules.createLabel("cave", { name: "Art", color: "gold", date: null }, NOW, "art"));
    for (const id of ["a", "d"]) hub.act(Rules.editTask(id, { labelIds: ["art"] }));
    expect(ids(hub, "art")).toEqual({ next: ["d"], today: ["a"], t3: [], done: [], canceled: [] });
  });

  it("has one card for a big task, which goes back to Next with all its sub-tasks", () => {
    const hub = withTasks("other", "big");
    for (const id of ["one", "two", "three"]) hub.act(Rules.createTask(hub.state, { title: id, parentId: "big" }, NOW, id));
    hub.act(Rules.putInToday(hub.state, "two", NOW));
    expect(ids(hub)).toEqual({ next: ["other"], today: ["big"], t3: [], done: [], canceled: [] });
    hub.act(Rules.start(hub.state, "three"));
    hub.act(Rules.complete(hub.state, "one", NOW));
    expect(ids(hub)).toEqual({ next: ["other"], today: [], t3: ["big"], done: [], canceled: [] });
    hub.act(Rules.putAllBack(hub.state, "big"));
    expect(ids(hub)).toEqual({ next: ["big", "other"], today: [], t3: [], done: [], canceled: [] });
    expect(subTasks(hub.state, "big").map((item) => [item.id, item.place])).toEqual([["one", "done"], ["two", "next"], ["three", "next"]]);
    hub.act(Rules.complete(hub.state, "big", NOW));
    expect(ids(hub)).toEqual({ next: ["other"], today: [], t3: [], done: ["big"], canceled: [] });
  });
});

describe("a day in words", () => {
  // 30 December 2026 is a Wednesday.
  it.each([
    ["tom", "2026-12-31"],
    ["Fri", "2027-01-01"],
    ["next wednesday", "2027-01-06"],
    ["next week", "2027-01-04"],
    ["next month", "2027-01-01"],
    ["3d", "2027-01-02"],
    ["in 2 weeks", "2027-01-13"],
    ["in a month", "2027-01-30"],
    ["2 months", "2027-02-28"],
    ["Jan 5", "2027-01-05"],
    ["31 dec", "2026-12-31"],
    ["dec 30", "2027-12-30"],
    ["5th January, 2028", "2028-01-05"],
    ["feb 30", undefined],
    ["2027-1-5", "2027-01-05"],
    ["2020-01-01", undefined],
    ["fr", undefined],
    ["0d", undefined],
    ["soon", undefined],
    ["", undefined],
  ])("reads %j", (text, day) => expect(parseDay(text, "2026-12-30")).toBe(day));
});

describe("another project", () => {
  it("takes the task along without moving it back to Next or losing its date", () => {
    const hub = withTasks("a", "b");
    hub.act(Rules.putInToday(hub.state, "a", NOW));
    hub.act(Rules.editTask("a", { date: "2027-01-05" }));
    hub.act(Rules.changeProject(hub.state, "a", "email"));
    expect(hub.task("a")).toMatchObject({ projectId: "email", place: "today", todaySince: today, date: "2027-01-05" });
    expect(Rules.changeProject(hub.state, "a", "email")).toEqual([]);
  });

  it("puts a waiting task at the end of the other project, and an Inbox task in Next", () => {
    const hub = withTasks("a");
    hub.act(Rules.createTask(hub.state, { title: "mail", projectId: "email" }, NOW, "mail"));
    hub.act(Rules.createTask(hub.state, { title: "new" }, NOW, "new"));
    hub.act(Rules.changeProject(hub.state, "a", "email"));
    hub.act(Rules.changeProject(hub.state, "new", "email"));
    expect(hub.next("email")).toEqual(["mail", "a", "new"]);
  });
});

describe("Today", () => {
  it("is full at three, and swaps a task back to the top of Next", () => {
    const hub = withTasks("a", "b", "c", "d", "e");
    for (const id of ["a", "b", "c"]) hub.act(Rules.putInToday(hub.state, id, NOW));
    expect(Rules.todayIsFull(hub.state)).toBe(true);
    hub.act(Rules.putInToday(hub.state, "e", NOW, { replacing: "b" }));
    expect(Rules.todayTasks(hub.state).map((item) => item.id)).toEqual(["a", "c", "e"]);
    expect(hub.next("cave")).toEqual(["b", "d"]);
  });

  it("asks about a task on its fourth day", () => {
    const hub = withTasks("a");
    hub.act(Rules.putInToday(hub.state, "a", NOW));
    expect(todayView(hub.state, addDays(today, 2)).slots[0]).toMatchObject({ day: 3, stuck: false });
    expect(todayView(hub.state, addDays(today, 3)).slots[0]).toMatchObject({ day: 4, stuck: true });
  });

  it("asks about a quiet project once, until it goes quiet again", () => {
    const hub = makeHub();
    const later = addDays(today, 21);
    expect(todayView(hub.state, addDays(today, 20)).quiet).toEqual([]);
    expect(todayView(hub.state, later).quiet.map((item) => item.project.id)).toEqual(["cave", "email"]);
    hub.act(Rules.carryOn(hub.state, "cave", NOW + 21 * DAY));
    hub.act(Rules.pauseProject("email", addDays(later, 5), NOW + 21 * DAY));
    expect(todayView(hub.state, later).quiet).toEqual([]);
    expect(todayView(hub.state, addDays(later, 21)).quiet.map((item) => item.project.id)).toEqual(["cave", "email"]);
  });

  it("hides a paused project's tasks until its date", () => {
    const hub = withTasks("a");
    hub.act(Rules.pauseProject("cave", addDays(today, 2), NOW));
    expect(todayView(hub.state, today).next).toEqual([]);
    expect(todayView(hub.state, addDays(today, 2)).next).toHaveLength(1);
  });
});

describe("lists", () => {
  it("moves a task between two others", () => {
    const hub = withTasks("a", "b", "c");
    hub.act(Rules.reorder(Rules.nextTasks(hub.state, "cave"), "c", 1));
    expect(hub.next("cave")).toEqual(["a", "c", "b"]);
    hub.act(Rules.reorder(Rules.nextTasks(hub.state, "cave"), "c", 0));
    hub.act(Rules.reorder(Rules.nextTasks(hub.state, "cave"), "a", 2));
    expect(hub.next("cave")).toEqual(["c", "b", "a"]);
  });

  it("moves a task between two that got the same position on two devices, and leaves the rest alone", () => {
    const hub = withTasks("a", "b", "c", "d");
    hub.act([{ kind: "task", id: "b", fields: { order: hub.task("a").order } }]);
    const changes = Rules.reorder(Rules.nextTasks(hub.state, "cave"), "d", 1);
    expect(changes.map((change) => change.id)).toEqual(["d", "b"]);
    hub.act(changes);
    expect(hub.next("cave")).toEqual(["a", "d", "b", "c"]);
  });

  it("gives Today an order of its own, across projects", () => {
    const hub = withTasks("a", "b");
    hub.act(Rules.createTask(hub.state, { title: "mail", projectId: "email" }, NOW, "mail"));
    const inToday = () => Rules.todayTasks(hub.state).map((item) => item.id);
    for (const id of ["b", "mail", "a"]) hub.act(Rules.putInToday(hub.state, id, NOW));
    expect(inToday()).toEqual(["b", "mail", "a"]);
    const before = ["a", "b", "mail"].map((id) => hub.task(id).order);
    hub.act(Rules.reorderToday(hub.state, "a", 1));
    expect(inToday()).toEqual(["b", "a", "mail"]);
    expect(["a", "b", "mail"].map((id) => hub.task(id).order)).toEqual(before);
  });

  it("keeps what was in Today before it had an order on top, until you move something", () => {
    const hub = withTasks("a", "b", "c");
    hub.act(Rules.putInToday(hub.state, "a", NOW));
    hub.act(Rules.putInToday(hub.state, "b", NOW - DAY));
    hub.act(["a", "b"].map((id) => ({ kind: "task", id, fields: { todayOrder: null } })));
    hub.act(Rules.putInToday(hub.state, "c", NOW));
    const inToday = () => Rules.todayTasks(hub.state).map((item) => item.id);
    expect(inToday()).toEqual(["b", "a", "c"]);
    hub.act(Rules.reorderToday(hub.state, "c", 0));
    expect(inToday()).toEqual(["c", "b", "a"]);
  });

  it("sorts what's next, and lets your own order decide between equals", () => {
    const hub = withTasks("a", "b", "c", "big");
    hub.act(Rules.createTask(hub.state, { title: "step 1", parentId: "big" }, NOW, "s1"));
    hub.act(Rules.createTask(hub.state, { title: "step 2", parentId: "big", priority: "urgent" }, NOW + 1, "s2"));
    hub.act([...Rules.editTask("c", { priority: "low" }), ...Rules.editTask("big", { priority: "high" }), ...Rules.editTask("b", { date: "2027-01-05" })]);
    const sorted = (sort: TaskSort) => {
      hub.act(Rules.editProject("cave", { sort }));
      return Rules.nextUp(hub.state, "cave").map((item) => item.id);
    };
    expect(sorted("manual")).toEqual(["a", "b", "c", "s1", "s2"]);
    // A big task goes by its own priority, and its steps stay in the order of the plan.
    expect(sorted("priority")).toEqual(["s1", "s2", "c", "a", "b"]);
    expect(todayView(hub.state, today).next[0]?.tasks.map((item) => item.id)).toEqual(["s1", "s2"]);
    expect(sorted("date")[0]).toBe("b");
  });

  it("hides a snoozed Inbox task until its date", () => {
    const hub = makeHub();
    hub.act(Rules.capture(hub.state, "later", NOW, "later"));
    hub.act(Rules.snooze("later", addDays(today, 3)));
    expect(inboxView(hub.state, today).tasks).toEqual([]);
    expect(inboxView(hub.state, addDays(today, 3)).tasks).toHaveLength(1);
  });
});

describe("big tasks", () => {
  /** Next in Cave game: a, then "big" with the sub-tasks one, two and three, then z. */
  const withBig = () => {
    const hub = withTasks("a", "big", "z");
    for (const id of ["one", "two", "three"]) hub.act(Rules.createTask(hub.state, { title: id, parentId: "big" }, NOW, id));
    const place = (id: string) => placeOf(hub.state, hub.task(id));
    const up = () => Rules.nextUp(hub.state, "cave").map((item) => item.id);
    return { hub, place, up };
  };

  it("puts the sub-tasks where the big task is", () => {
    const { hub, up } = withBig();
    expect(hub.task("one")).toMatchObject({ projectId: "cave", parentId: "big", place: "next" });
    expect(up()).toEqual(["a", "one", "two", "three", "z"]);
    expect(todayView(hub.state, today).next[0]?.tasks.map((item) => item.id)).toEqual(["a", "one"]);
    expect(activityOf(hub.state).get("cave")?.open).toBe(5);
  });

  it("is wherever its sub-tasks are furthest", () => {
    const { hub, place, up } = withBig();
    hub.act(Rules.putInToday(hub.state, "two", NOW));
    expect(place("big")).toBe("today");
    hub.act(Rules.handOver("one", "pc", NOW));
    expect(place("big")).toBe("t3");
    expect(up()).toEqual(["a", "three", "z"]);
    hub.act(Rules.start(hub.state, "big"));
    expect(up()).toEqual(["a", "three", "z"]);
    hub.act(Rules.handOver("big", "pc", NOW));
    expect(up()).toEqual(["a", "z"]);
  });

  it("asks whether it's finished once every sub-task is, until you say there's more", () => {
    const { hub, place, up } = withBig();
    for (const id of ["one", "two", "three"]) {
      expect(mayBeFinished(hub.state, hub.task("big"))).toBe(false);
      hub.act(Rules.complete(hub.state, id, NOW));
    }
    expect(progressOf(hub.state, "big")).toEqual({ done: 3, all: 3 });
    expect(mayBeFinished(hub.state, hub.task("big"))).toBe(true);
    expect(place("big")).toBe("next");
    expect(up()).toEqual(["a", "big", "z"]);
    hub.act(Rules.keep("big", NOW + 1));
    expect(mayBeFinished(hub.state, hub.task("big"))).toBe(false);
  });

  it("finishes what's left when you finish it, and is open again with a new sub-task", () => {
    const { hub, place } = withBig();
    const finish = Rules.complete(hub.state, "big", NOW);
    const undo = Rules.inverse(hub.state, finish, NOW);
    hub.act(finish);
    expect(["big", "one", "three"].map(place)).toEqual(["done", "done", "done"]);
    hub.act(undo);
    expect(["big", "one", "three"].map(place)).toEqual(["next", "next", "next"]);
    hub.act(finish);
    hub.act(Rules.createTask(hub.state, { title: "four", parentId: "big" }, NOW, "four"));
    expect(place("big")).toBe("next");
  });

  it("doesn't count a sub-task that you canceled, and cancels what's left with it", () => {
    const { hub } = withBig();
    const status = (id: string) => statusOf(hub.state, hub.task(id));
    hub.act(Rules.complete(hub.state, "one", NOW));
    hub.act(Rules.cancel(hub.state, "two", NOW));
    expect(progressOf(hub.state, "big")).toEqual({ done: 1, all: 2 });
    const before = hub.state;
    hub.act(Rules.complete(hub.state, "three", NOW));
    expect(mayBeFinished(hub.state, hub.task("big"))).toBe(true);
    hub.act(Rules.inverse(before, Rules.complete(before, "three", NOW), NOW));
    hub.act(Rules.cancel(hub.state, "big", NOW));
    expect(["big", "one", "two", "three"].map(status)).toEqual(["canceled", "done", "canceled", "canceled"]);
    hub.act(Rules.createTask(hub.state, { title: "four", parentId: "big" }, NOW, "four"));
    expect(status("big")).toBe("next");
  });

  it("has nothing to count or to ask when you canceled every sub-task", () => {
    const { hub } = withBig();
    for (const id of ["one", "two", "three"]) hub.act(Rules.cancel(hub.state, id, NOW));
    expect(progressOf(hub.state, "big")).toBeUndefined();
    expect(mayBeFinished(hub.state, hub.task("big"))).toBe(false);
    expect(activityOf(hub.state).get("cave")?.open).toBe(3);
  });

  it("goes to the bin and to another project with its sub-tasks and plan", () => {
    const { hub } = withBig();
    hub.act(Rules.savePlan(hub.state, "big", [], "The plan", "PC", NOW));
    hub.act(Rules.changeProject(hub.state, "big", "email"));
    expect(subTasks(hub.state, "big")).toHaveLength(3);
    expect(hub.state.note.get("plan:big")).toMatchObject({ projectId: "email", taskId: "big" });
    hub.act(Rules.removeTask(hub.state, "two", NOW - DAY));
    hub.act(Rules.removeTask(hub.state, "big", NOW));
    expect(binView(hub.state, NOW).map((item) => item.id)).toEqual(["big", "two"]);
    hub.act(Rules.restoreTask(hub.state, "big"));
    expect(subTasks(hub.state, "big").map((item) => item.id)).toEqual(["one", "three"]);
  });

  it("takes tasks in and lets them out again, one level deep", () => {
    const { hub, up } = withBig();
    hub.act(Rules.putInto(hub.state, "a", "big"));
    expect(up()).toEqual(["one", "two", "three", "a", "z"]);
    expect(Rules.putInto(hub.state, "big", "z")).toEqual([]);
    expect(Rules.putInto(hub.state, "z", "one")).toEqual([]);
    hub.act(Rules.takeOut(hub.state, "one"));
    expect(up()).toEqual(["two", "three", "a", "one", "z"]);
    hub.act(Rules.changeProject(hub.state, "two", "email"));
    expect(bigOf(hub.state, hub.task("two"))).toBeUndefined();
  });

  it("still shows both tasks after two devices put each into the other", () => {
    const hub = withTasks("a", "b");
    hub.act([...Rules.putInto(hub.state, "a", "b"), ...Rules.putInto(hub.state, "b", "a")]);
    expect(Rules.nextUp(hub.state, "cave").map((item) => item.id).sort()).toEqual(["a", "b"]);
  });

  it("gives its place in Today to its first sub-task", () => {
    const hub = withTasks("a");
    hub.act(Rules.putInToday(hub.state, "a", NOW));
    hub.act(Rules.createTask(hub.state, { title: "one", parentId: "a" }, NOW, "one"));
    hub.act(Rules.createTask(hub.state, { title: "two", parentId: "a" }, NOW, "two"));
    expect(Rules.todayTasks(hub.state).map((item) => item.id)).toEqual(["one"]);
  });

  it("splits a stuck task into sub-tasks at the top of Next, and a sub-task into its neighbours", () => {
    const hub = withTasks("a", "b");
    const up = () => Rules.nextUp(hub.state, "cave").map((item) => item.title);
    hub.act(Rules.putInToday(hub.state, "b", NOW));
    hub.act(Rules.splitTask(hub.state, "b", ["first", " ", "second"], NOW));
    expect(up()).toEqual(["first", "second", "a"]);
    expect(Rules.todayTasks(hub.state)).toEqual([]);
    const [first] = subTasks(hub.state, "b");
    hub.act(Rules.splitTask(hub.state, first!.id, ["half", "other half"], NOW));
    expect(subTasks(hub.state, "b").map((item) => item.title)).toEqual(["half", "other half", "second"]);
  });

  it("starts its plan from the details, and finds what the plan mentions", () => {
    const { hub } = withBig();
    hub.act(Rules.editTask("z", { details: "Old details" }));
    expect(hasPlan(hub.state, hub.task("z"))).toBe(false);
    hub.act(Rules.savePlan(hub.state, "z", [], "Old details, see [[task:a|a]]", "PC", NOW));
    expect(hub.task("z").details).toBe("");
    expect(planOf(hub.state, hub.task("z"))).toContain("Old details, see");
    expect(hasPlan(hub.state, hub.task("z"))).toBe(true);
    expect(backlinksTo(hub.state, { kind: "task", id: "a" }).tasks.map((item) => item.id)).toEqual(["z"]);
    expect(search(hub.state, "old details").map((item) => item.id)).toEqual(["z"]);
    expect(documentsOf(hub.state).byId.size).toBe(0);
    expect(exportFiles(hub.state)["Cave game/Tasks.csv"]).toContain("three,,Next,,,2026-12-30,,,,big,");
  });

  it("tells T3 Code about the whole for a part, and about the parts for the whole", () => {
    const { hub } = withBig();
    hub.act(Rules.savePlan(hub.state, "big", [], "A darker cave.\n\n- [ ] one ^one", "PC", NOW));
    hub.act(Rules.editTask("two", { details: "Eight pixels\n\nNo colours" }));
    hub.act(Rules.complete(hub.state, "one", NOW));
    expect(handoffMessage(hub.state, hub.task("three"), [])).toContain(
      'three\n\nThis is one part of a bigger task, "big". Do only this part. The plan for all of it, as background:\n\nA darker cave.',
    );
    expect(handoffMessage(hub.state, hub.task("big"), [])).toContain("What's left to do:\n- two\n  Eight pixels\n\n  No colours\n- three\n\n");
  });

  it("reads tasks from before they had sub-tasks", () => {
    const { hub } = withBig();
    const { id: _, parentId: __, ...fields } = hub.task("a");
    const at = makeClock("old").next(NOW);
    const clocks = Object.fromEntries(Object.keys(fields).map((name) => [name, at]));
    expect(applyDeltas(emptyReplica, [{ kind: "task", id: "a", fields, clocks }]).state.task.get("a")?.parentId).toBeNull();
  });
});

describe("the Gantt chart", () => {
  const days = (from: number, until = from) => ({ from: addDays(today, from), until: addDays(today, until) });
  const ids = (lines: ReadonlyArray<{ readonly task: { readonly id: string } }>) => lines.map((line) => line.task.id);

  it("has what starts first on top, then what isn't planned, and only planned tasks of what's done", () => {
    const hub = withTasks("a", "b", "c", "d", "e");
    expect(ganttOf(hub.state, "cave")).toMatchObject({ planned: [], unplanned: [{ task: { id: "a" } }, {}, {}, {}, {}] });
    hub.act([...Rules.planTask(hub.state, "b", days(3, 5)), ...Rules.planTask(hub.state, "d", days(-2, 9)), ...Rules.planTask(hub.state, "e", days(3))]);
    for (const id of ["a", "d"]) hub.act(Rules.complete(hub.state, id, NOW));
    const { planned, unplanned } = ganttOf(hub.state, "cave");
    expect(ids(planned)).toEqual(["d", "e", "b"]);
    expect(ids(unplanned)).toEqual(["c"]);
    hub.act(Rules.planTask(hub.state, "b", null));
    expect(ids(ganttOf(hub.state, "cave").unplanned)).toEqual(["b", "c"]);
  });

  it("goes by the sub-tasks of a big task, and moves all of them along", () => {
    const hub = withTasks("big");
    for (const id of ["one", "two", "three"]) hub.act(Rules.createTask(hub.state, { title: id, parentId: "big" }, NOW, id));
    const planned = (id: string) => plannedOf(hub.state, hub.task(id));
    hub.act(Rules.planTask(hub.state, "big", days(1, 20)));
    expect(planned("big")).toEqual(days(1, 20));
    hub.act([...Rules.planTask(hub.state, "two", days(0, 2)), ...Rules.planTask(hub.state, "one", days(4, 7))]);
    expect(planned("big")).toEqual(days(0, 7));
    expect(ids(ganttOf(hub.state, "cave").planned[0]?.parts ?? [])).toEqual(["one", "two", "three"]);
    hub.act(Rules.planTask(hub.state, "big", days(10, 11)));
    expect([planned("big"), planned("one"), planned("two"), planned("three")]).toEqual([days(10, 17), days(14, 17), days(10, 12), undefined]);
    hub.act(Rules.complete(hub.state, "two", NOW));
    expect(planned("big")).toEqual(days(10, 17));
  });

  it("leaves out what you canceled, also as a part of a big task", () => {
    const hub = withTasks("a", "big");
    for (const id of ["one", "two"]) hub.act(Rules.createTask(hub.state, { title: id, parentId: "big" }, NOW, id));
    hub.act([...Rules.planTask(hub.state, "a", days(1)), ...Rules.planTask(hub.state, "one", days(2, 3)), ...Rules.planTask(hub.state, "two", days(8, 9))]);
    for (const id of ["a", "two"]) hub.act(Rules.cancel(hub.state, id, NOW));
    const { planned } = ganttOf(hub.state, "cave");
    expect(ids(planned)).toEqual(["big"]);
    expect(planned[0]?.planned).toEqual(days(2, 3));
    expect(ids(planned[0]?.parts ?? [])).toEqual(["one"]);
  });

  it("leaves out days that can't be right", () => {
    const hub = withTasks("a", "b");
    hub.act([...Rules.editTask("a", { planned: days(3, 1) }), ...Rules.editTask("b", { planned: { from: "2027-01-01", until: "2027-99-99" } })]);
    expect(ids(ganttOf(hub.state, "cave").unplanned)).toEqual(["a", "b"]);
  });
});

describe("labels", () => {
  const withLabels = () => {
    const hub = withTasks("a", "b", "big");
    hub.act(Rules.createTask(hub.state, { title: "part", parentId: "big" }, NOW, "part"));
    hub.act(Rules.createLabel("cave", { name: "Art", color: "gold", date: null }, NOW, "art"));
    hub.act(Rules.createLabel("cave", { name: "Demo", color: "violet", date: "2027-02-14" }, NOW + 1, "demo"));
    hub.act(Rules.editTask("a", { labelIds: ["art", "demo"] }));
    hub.act(Rules.editTask("big", { labelIds: ["demo"] }));
    return { hub, names: (id: string) => labelsOf(hub.state, hub.task(id)).map((label) => label.name) };
  };

  it("puts the one with a date first, and gives a sub-task those of its big task", () => {
    const { hub, names } = withLabels();
    expect(labelsIn(hub.state, "cave").map((label) => label.id)).toEqual(["demo", "art"]);
    expect(names("a")).toEqual(["Demo", "Art"]);
    expect(names("part")).toEqual(["Demo"]);
    expect(exportFiles(hub.state)["Cave game/Tasks.csv"]).toContain('"Demo, Art"');
  });

  it("counts the parts of a big task, and is finished with the last open task", () => {
    const { hub } = withLabels();
    expect(labelProgress(hub.state, "demo")).toEqual({ done: 0, all: 2, finished: false });
    hub.act(Rules.complete(hub.state, "a", NOW));
    hub.act(Rules.complete(hub.state, "part", NOW));
    // The big task itself is still open.
    expect(labelProgress(hub.state, "demo")).toEqual({ done: 2, all: 2, finished: false });
    hub.act(Rules.complete(hub.state, "big", NOW));
    expect(labelProgress(hub.state, "demo").finished).toBe(true);
  });

  it("leaves a task that goes to another project, and every task when it's deleted", () => {
    const { hub, names } = withLabels();
    hub.act(Rules.changeProject(hub.state, "a", "email"));
    expect(names("a")).toEqual([]);
    const before = hub.state;
    const deleted = Rules.editLabel("demo", { deletedAt: NOW });
    hub.act(deleted);
    expect(names("big")).toEqual([]);
    hub.act(Rules.inverse(before, deleted, NOW));
    expect(names("big")).toEqual(["Demo"]);
  });
});

describe("T3 Code", () => {
  const pr = (state: "open" | "closed" | "merged") => ({
    url: "https://github.com/me/cave/pull/42",
    repository: "me/cave",
    number: 42,
    state,
  });

  it("chooses this device, or the one that has the folder", () => {
    const hub = makeHub();
    expect(Rules.deviceFor(hub.state, "cave", "pc")).toBeUndefined();
    hub.act(Rules.chooseFolder("cave", "laptop", "/cave", NOW + 1));
    expect(Rules.deviceFor(hub.state, "cave", "pc")).toBe("laptop");
    hub.act(Rules.chooseFolder("cave", "pc", "/cave", NOW));
    expect(Rules.deviceFor(hub.state, "cave", "pc")).toBe("pc");
    expect(Rules.deviceFor(hub.state, "cave", null)).toBe("laptop");

    // The usual one comes first, unless it's known to be off. Nobody knows that of an older hub.
    hub.act(Rules.chooseFolder("cave", "server", "/cave", NOW - 1));
    hub.act(Rules.editProject("cave", { usualDeviceId: "server" }));
    const isOff = (...ids: ReadonlyArray<string>) => (id: string) => (ids.includes(id) ? false : undefined);
    expect(Rules.deviceFor(hub.state, "cave", "pc")).toBe("server");
    expect(Rules.deviceFor(hub.state, "cave", "pc", isOff("server", "pc"))).toBe("pc");
    expect(Rules.deviceFor(hub.state, "cave", null, isOff("server", "laptop"))).toBe("pc");
    expect(Rules.deviceFor(hub.state, "cave", null, isOff("server", "laptop", "pc"))).toBe("server");
    hub.act([{ kind: "device", id: "server", fields: { name: "Server", lastSeenAt: NOW } }, ...Rules.hideDevice("server", NOW)]);
    expect(Rules.deviceFor(hub.state, "cave", null)).toBe("laptop");
  });

  it("follows the pull request: merged is done, closed goes back to Next", () => {
    for (const [end, place] of [["merged", "done"], ["closed", "next"]] as const) {
      const hub = withTasks("a");
      hub.act(Rules.handOver("a", "pc", NOW));
      hub.act(Rules.pullRequestSeen(hub.state, hub.task("a"), pr("open"), NOW));
      expect(hub.task("a").place).toBe("t3");
      hub.act(Rules.pullRequestSeen(hub.state, hub.task("a"), pr(end), NOW));
      expect(hub.task("a")).toMatchObject({ place, pullRequest: { state: end } });
      expect(Rules.pullRequestSeen(hub.state, hub.task("a"), pr(end), NOW)).toEqual([]);
    }
  });

  it("starts a task from the Inbox that you give a project on the way", () => {
    const hub = makeHub();
    hub.act(Rules.capture(hub.state, "bats", NOW, "bats"));
    hub.act([...Rules.moveToNext(hub.state, "bats", "cave"), ...Rules.handOver("bats", "pc", NOW)]);
    expect(hub.task("bats")).toMatchObject({ place: "t3", projectId: "cave", handoff: { status: "queued" } });
  });

  it("stays out of what you do yourself", () => {
    const hub = withTasks("a", "b");
    hub.act(Rules.start(hub.state, "a"));
    expect(hub.task("a")).toMatchObject({ place: "t3", handoff: null });
    expect(isHandedOver(hub.task("a"))).toBe(false);
    // Put back before it started, and then done by hand: no thread may start any more.
    hub.act(Rules.handOver("b", "pc", NOW));
    hub.act(Rules.putBack(hub.state, "b"));
    hub.act(Rules.start(hub.state, "b"));
    expect(hub.task("b").handoff).toBeNull();
    expect(todayView(hub.state, today).inT3.map((item) => item.id)).toEqual(["a", "b"]);
    hub.act(Rules.putBack(hub.state, "a"));
    expect(hub.task("a").place).toBe("next");
  });

  it("doesn't move a task you already finished yourself", () => {
    const hub = withTasks("a");
    hub.act(Rules.handOver("a", "pc", NOW));
    hub.act(Rules.complete(hub.state, "a", NOW));
    hub.act(Rules.pullRequestSeen(hub.state, hub.task("a"), pr("closed"), NOW));
    expect(hub.task("a").place).toBe("done");
  });

  it("reads the address of a pull request, from any of its tabs", () => {
    const found = { url: "https://github.com/me/cave.js/pull/42", repository: "me/cave.js", number: 42 };
    for (const text of [found.url, `${found.url}/files?w=1#diff`, " github.com/me/cave.js/pull/42 ", "http://www.github.com/me/cave.js/pull/42/"]) expect(readPullRequest(text), text).toEqual(found);
    for (const text of ["", "--help", "https://github.com/me/cave/issues/42", "https://github.com/me/cave/pull/new", "https://evil.test/github.com/me/cave/pull/42", "https://github.com/me/cave/pull/42 --web"]) {
      expect(readPullRequest(text), text).toBeUndefined();
    }
  });

  it("follows a pull request that you linked yourself", () => {
    const hub = withTasks("a", "b");
    const { state: _, ...found } = pr("open");
    hub.act(Rules.start(hub.state, "a"));
    for (const id of ["a", "b"]) hub.act(Rules.linkPullRequest(hub.state, id, found));
    expect(Rules.linkPullRequest(hub.state, "a", found)).toEqual([]);
    for (const id of ["a", "b"]) hub.act(Rules.pullRequestSeen(hub.state, hub.task(id), pr("merged"), NOW));
    expect(hub.task("a")).toMatchObject({ place: "done", pullRequest: { state: "merged" } });
    // Nobody works on this one, so that it's merged says nothing about the task.
    expect(hub.task("b")).toMatchObject({ place: "next", pullRequest: { state: "merged" } });
    hub.act(Rules.linkPullRequest(hub.state, "b", null));
    expect(hub.task("b").pullRequest).toBeNull();
  });

  it("writes the task, its note and the pull request wish into the message", () => {
    const hub = makeHub();
    hub.act(Rules.createTask(hub.state, { title: "Done one", projectId: "cave" }, NOW, "0123456789abcdef"));
    hub.act(Rules.complete(hub.state, "0123456789abcdef", NOW));
    hub.act(Rules.createNote("cave", "Bats", "- [ ] Done one ^0123456789abcdef", "PC", NOW, "note"));
    hub.act(Rules.createTask(hub.state, { title: "Bats", details: "5 metres", projectId: "cave", noteId: "note" }, NOW, "a"));
    expect(handoffMessage(hub.state, hub.task("a"), [])).toBe(
      'Bats\n\n5 metres\n\nThis task comes from my document "Bats":\n\n- [x] Done one\n\n' +
        'This task was sent from Hub, the app where I keep the tasks and documents for my projects. It\'s part of the project "Cave game".',
    );
    hub.act(Rules.editProject("cave", { asksForPullRequest: true, goal: "A small game", stoppedAt: "Cave two is empty" }));
    expect(handoffMessage(hub.state, hub.task("a"), [])).toContain(
      "not as extra work:\n- Goal: A small game\n- Where I stopped: Cave two is empty\n\n",
    );
    expect(handoffMessage(hub.state, hub.task("a"), ["/x.png"])).toContain("- /x.png");
    expect(handoffMessage(hub.state, hub.task("a"), [])).toMatch(/open a pull request\.$/);
    hub.act(Rules.handOver("a", "pc", NOW, { until: "merged" }));
    expect(handoffMessage(hub.state, hub.task("a"), [])).toMatch(/\n\nFull send: [^\n]+ merged pull request\.$/);
    expect(handoffMessage(hub.state, hub.task("a"), [])).not.toContain("open a pull request");
    hub.act(Rules.handOver("a", "pc", NOW, { until: "ready" }));
    expect(handoffMessage(hub.state, hub.task("a"), [])).toMatch(/\n\nFull stop: [^\n]+ Leave the merging to me\.$/);
  });
});

describe("undo", () => {
  it("puts back a move, and sends new things to the bin", () => {
    const hub = withTasks("a");
    const before = hub.task("a");
    const move = Rules.complete(hub.state, "a", NOW);
    const undo = Rules.inverse(hub.state, move, NOW);
    hub.act(move);
    hub.act(undo);
    expect(hub.task("a")).toEqual(before);

    const create = Rules.capture(hub.state, "oops", NOW, "oops");
    const undoCreate = Rules.inverse(hub.state, create, NOW);
    hub.act(create);
    hub.act(undoCreate);
    expect(hub.task("oops").deletedAt).toBe(NOW);
  });
});

describe("overview", () => {
  it("counts work per week and lists history newest first", () => {
    const hub = withTasks("a", "b");
    hub.act(Rules.complete(hub.state, "a", NOW - 8 * DAY));
    hub.act([{ kind: "commit", id: "cave:1", fields: { projectId: "cave", sha: "1", subject: "Add bats", at: NOW } }]);
    const activity = activityOf(hub.state).get("cave")!;
    expect(activity).toMatchObject({ open: 1, lastWorkedAt: NOW });
    expect(activity.history.map((item) => item.title)).toEqual(["Add bats", "a"]);
    const weeks = weeklyWork(activity.moments, today);
    expect(weeks).toHaveLength(12);
    expect(weeks.slice(-2)).toEqual([1, 1]);
  });

  it("finds tasks, notes and projects by all typed words", () => {
    const hub = withTasks("Bats follow the lantern");
    hub.act(Rules.createNote("cave", "Sounds", "bats squeak", "PC", NOW));
    expect(search(hub.state, "BATS").map((item) => item.kind)).toEqual(["task", "note"]);
    expect(search(hub.state, "lantern bats")).toHaveLength(1);
    expect(search(hub.state, "cave").map((item) => item.kind)).toEqual(["project"]);
  });

  it("exports safe files", () => {
    const hub = makeHub();
    hub.act(Rules.editProject("cave", { name: "../Cave: game" }));
    hub.act(Rules.createTask(hub.state, { title: '=1+1, "x"', projectId: "cave" }, NOW));
    hub.act(Rules.createNote("cave", "About", "text", "PC", NOW));
    const files = exportFiles(hub.state);
    expect(Object.keys(files).sort()).toEqual([
      "Cave game/About (2).md",
      "Cave game/About.md",
      "Cave game/Tasks.csv",
      "Email app/About.md",
      "Email app/Tasks.csv",
      "Inbox.csv",
    ]);
    expect(files["Cave game/Tasks.csv"]).toContain(`"'=1+1, ""x"""`);
  });
});

describe("documents", () => {
  const withPages = () => {
    const hub = makeHub();
    const add = (id: string, projectId: string | null, parentId: string | null = null, body = "") =>
      hub.act(Rules.createNote(projectId, id, body, "PC", NOW, id, { parentId }));
    add("plan", "cave");
    add("bats", "cave", "plan");
    add("wings", "cave", "bats");
    add("loose", null);
    const titles = (projectId: string | null) => (documentsOf(hub.state).byProject.get(projectId) ?? []).map((node) => node.note.id);
    return { hub, add, titles };
  };

  it("keeps pages inside their document and documents outside projects", () => {
    const { hub, titles } = withPages();
    expect(titles("cave")).toEqual(["plan"]);
    expect(titles(null)).toEqual(["loose"]);
    expect(pathTo(hub.state, hub.state.note.get("wings")!).map((note) => note.id)).toEqual(["plan", "bats"]);
  });

  it("moves a document with its pages, but never into itself", () => {
    const { hub, titles } = withPages();
    expect(Rules.moveNote(hub.state, "plan", { parentId: "wings" })).toEqual([]);
    hub.act(Rules.moveNote(hub.state, "bats", { parentId: "loose" }));
    expect(hub.state.note.get("wings")?.projectId).toBeNull();
    hub.act(Rules.moveNote(hub.state, "bats", { projectId: "email" }));
    expect(titles("email")).toEqual(["bats"]);
    expect(hub.state.note.get("wings")?.projectId).toBe("email");
  });

  it("still shows both documents after two devices moved each into the other", () => {
    const { hub, titles } = withPages();
    const crossed = [
      ...Rules.moveNote(hub.state, "plan", { parentId: "loose" }),
      ...Rules.moveNote(hub.state, "loose", { parentId: "plan" }),
    ];
    hub.act(crossed);
    expect([...titles("cave"), ...titles(null)]).toEqual(["loose"]);
    expect([...documentsOf(hub.state).byId.keys()].sort()).toEqual(["bats", "loose", "plan", "wings"]);
  });

  it("puts pages in the bin with their document and brings them back together", () => {
    const { hub, titles } = withPages();
    hub.act(Rules.removeNote(hub.state, "wings", NOW - DAY));
    hub.act(Rules.removeNote(hub.state, "plan", NOW));
    expect(titles("cave")).toEqual([]);
    expect(binView(hub.state, NOW).map((item) => item.id)).toEqual(["plan", "wings"]);
    hub.act(Rules.restoreNote(hub.state, "plan"));
    expect(hub.state.note.get("bats")?.deletedAt).toBeNull();
    expect(hub.state.note.get("wings")?.deletedAt).toBe(NOW - DAY);
  });

  it("finds what links to a document, a task and a project, but not in code", () => {
    const { hub, add } = withPages();
    hub.act(Rules.createTask(hub.state, { title: "Draw bats", projectId: "cave", documentIds: ["bats"] }, NOW, "draw"));
    add("log", null, null, "See [[bats|Bats]], [[task:draw|Draw]] and `[[wings]]`.\n\n```\n[[project:cave]]\n```\n");
    hub.act(Rules.saveHome(hub.state, "email", [], "Like [[bats]]", "PC", NOW));
    const links = backlinksTo(hub.state, { kind: "note", id: "bats" });
    expect(links.documents.map((note) => note.id)).toEqual(["log"]);
    expect(links.projects.map((project) => project.id)).toEqual(["email"]);
    expect(links.tasks.map((task) => task.id)).toEqual(["draw"]);
    expect(backlinksTo(hub.state, { kind: "task", id: "draw" }).documents).toHaveLength(1);
    expect(backlinksTo(hub.state, { kind: "project", id: "cave" }).documents).toHaveLength(0);
    expect(backlinksTo(hub.state, { kind: "note", id: "wings" }).documents).toHaveLength(0);
  });

  it("writes today's names instead of ids for elsewhere", () => {
    const { hub } = withPages();
    hub.act(Rules.renameNote("bats", "Bats and birds"));
    expect(plainMarkdown(hub.state, "[[bats|Bats]] in [[project:cave|Old]], [[Not a link]], [[gone|Gone]]")).toBe(
      "[[Bats and birds]] in Cave game, [[Not a link]], [[Gone]]",
    );
  });

  it("gives a project its own page once, and keeps it out of the lists", () => {
    const { hub, titles } = withPages();
    hub.act(Rules.saveHome(hub.state, "cave", [], "A game about caves", "PC", NOW));
    expect(Rules.saveHome(hub.state, "cave", [], "More", "PC", NOW)).toHaveLength(1);
    expect(titles("cave")).toEqual(["plan"]);
    expect(search(hub.state, "about caves").map((item) => item.kind)).toEqual(["project"]);
    expect(hub.state.note.get(homeId("cave"))?.projectId).toBe("cave");
  });

  it("exports pages in folders, with their pictures", () => {
    const hash = "a".repeat(64);
    const { hub, add } = withPages();
    add("shots", "cave", "bats", `![A bat](/api/files/${hash})`);
    const files = exportFiles(hub.state);
    expect(files["Cave game/plan/bats/shots.md"]).toBe("![A bat](../../../Pictures/aaaaaaaaaaaaaaaa.png)");
    expect(files["Documents/loose.md"]).toBe("");
  });

  it("sends T3 Code every document that belongs to the task", () => {
    const { hub, add } = withPages();
    add("spec", "cave", null, "Five metres");
    hub.act(Rules.createTask(hub.state, { title: "Bats", projectId: "cave", documentIds: ["spec", "gone"] }, NOW, "t"));
    expect(handoffMessage(hub.state, hub.task("t"), [])).toContain('A document that belongs to this task, "spec":\n\nFive metres');
  });

  it("takes an HTML document as it is, and finds it by what you'd read there", () => {
    const { hub } = withPages();
    const html = "<style>.owl{}</style><h1>Bats &amp; <b>birds</b></h1><script>const fence = '````', moth = 1 < 2</script><!-- fox --><p>[[bats]]\n- [ ] x ^0123456789abcdef";
    hub.act(Rules.createNote("cave", "Chart", html, "PC", NOW, "chart", { format: "html" }));
    hub.act(Rules.createTask(hub.state, { title: "Draw", projectId: "cave", documentIds: ["chart"] }, NOW, "t"));
    expect(exportFiles(hub.state)["Cave game/Chart.html"]).toBe(html);
    expect(handoffMessage(hub.state, hub.task("t"), [])).toContain(`"Chart":\n\n\`\`\`\`\`html\n${html}\n\`\`\`\`\`\n`);
    const found = (query: string) => search(hub.state, query).filter((item) => item.id === "chart").length;
    expect(["bats birds", "owl", "moth", "fox", "h1"].map(found)).toEqual([1, 0, 0, 0, 0]);
    expect(wordsOf(`${"<".repeat(200_000)}<script>`.repeat(2)).trim()).toMatch(/^<+/);
  });

  it("reads records from before documents had parents", () => {
    const at = makeClock("old").next(NOW);
    const fields = { projectId: "cave", title: "Old", createdAt: NOW, deletedAt: null };
    const clocks = Object.fromEntries(Object.keys(fields).map((name) => [name, at]));
    const { state } = applyDeltas(emptyReplica, [{ kind: "note", id: "old", fields, clocks }]);
    expect(state.note.get("old")).toMatchObject({ title: "Old", parentId: null, template: false, format: "markdown" });
  });
});
