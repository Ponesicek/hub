import type { Change } from "@hub/contracts/model";
import { describe, expect, it } from "vite-plus/test";

import { parseCapture, suggestProject } from "./capture.ts";
import { makeClock } from "./clock.ts";
import { addDays, dayOf, parseDay } from "./days.ts";
import { exportFiles } from "./export.ts";
import { handoffMessage } from "./handoff.ts";
import { backlinksTo, documentsOf, homeId, pathTo, plainMarkdown } from "./notes.ts";
import * as Rules from "./rules.ts";
import { applyDeltas, emptyReplica, stamp } from "./state.ts";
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

  it("suggests the project a task mentions", () => {
    expect(suggestProject(state, "Emails with pictures open slowly")?.id).toBe("email");
    expect(suggestProject(state, "buy milk")).toBeUndefined();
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
    hub.act(Rules.reorder("c", hub.task("a").order, hub.task("b").order));
    expect(hub.next("cave")).toEqual(["a", "c", "b"]);
  });

  it("splits a stuck task into Next tasks at the top", () => {
    const hub = withTasks("a", "b");
    hub.act(Rules.putInToday(hub.state, "b", NOW));
    hub.act(Rules.splitTask(hub.state, "b", ["first", " ", "second"], NOW));
    expect(Rules.nextTasks(hub.state, "cave").map((item) => item.title)).toEqual(["first", "second", "a"]);
    expect(Rules.todayTasks(hub.state)).toEqual([]);
  });

  it("hides a snoozed Inbox task until its date", () => {
    const hub = makeHub();
    hub.act(Rules.capture(hub.state, "later", NOW, "later"));
    hub.act(Rules.snooze("later", addDays(today, 3)));
    expect(inboxView(hub.state, today).tasks).toEqual([]);
    expect(inboxView(hub.state, addDays(today, 3)).tasks).toHaveLength(1);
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

  it("doesn't move a task you already finished yourself", () => {
    const hub = withTasks("a");
    hub.act(Rules.handOver("a", "pc", NOW));
    hub.act(Rules.complete("a", NOW));
    hub.act(Rules.pullRequestSeen(hub.state, hub.task("a"), pr("closed"), NOW));
    expect(hub.task("a").place).toBe("done");
  });

  it("writes the task, its note and the pull request wish into the message", () => {
    const hub = makeHub();
    hub.act(Rules.createTask(hub.state, { title: "Done one", projectId: "cave" }, NOW, "0123456789abcdef"));
    hub.act(Rules.complete("0123456789abcdef", NOW));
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
  });
});

describe("undo", () => {
  it("puts back a move, and sends new things to the bin", () => {
    const hub = withTasks("a");
    const before = hub.task("a");
    const move = Rules.complete("a", NOW);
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
    hub.act(Rules.complete("a", NOW - 8 * DAY));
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

  it("reads records from before documents had parents", () => {
    const at = makeClock("old").next(NOW);
    const fields = { projectId: "cave", title: "Old", createdAt: NOW, deletedAt: null };
    const clocks = Object.fromEntries(Object.keys(fields).map((name) => [name, at]));
    const { state } = applyDeltas(emptyReplica, [{ kind: "note", id: "old", fields, clocks }]);
    expect(state.note.get("old")).toMatchObject({ title: "Old", parentId: null, template: false });
  });
});
