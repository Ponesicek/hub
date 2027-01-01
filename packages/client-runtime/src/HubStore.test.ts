import type { Delta } from "@hub/contracts/model";
import { makeClock } from "@hub/domain/clock";
import * as Rules from "@hub/domain/rules";
import { emptyState, stamp } from "@hub/domain/state";
import { describe, expect, it } from "vite-plus/test";

import { HubStore } from "./HubStore.ts";

const NOW = Date.UTC(2026, 11, 30, 12);

const make = () => {
  let now = NOW;
  const store = new HubStore("webweb", () => (now += 1));
  store.act(Rules.createProject(store.state, { name: "Cave", color: "coral" }, NOW, "cave"));
  store.act(Rules.createTask(store.state, { title: "Bats", projectId: "cave" }, NOW, "bats"));
  store.confirm(store.unsent(100));
  return store;
};
const fromElsewhere = (changes: Rules.Changes, at = NOW + 60_000): ReadonlyArray<Delta> =>
  stamp(changes, makeClock("other"), at);

describe("the browser's store", () => {
  it("shows a change at once and keeps it until the server has it", () => {
    const store = make();
    let updates = 0;
    store.subscribe(() => (updates += 1));
    store.act(Rules.editTask("bats", { title: "Bats fly" }));
    expect(store.state.task.get("bats")?.title).toBe("Bats fly");
    expect(updates).toBe(1);

    const sent = store.unsent(100);
    store.act(Rules.editTask("bats", { title: "Bats fly fast" }));
    store.confirm(sent);
    expect(store.unsent(100)).toMatchObject([{ id: "bats", fields: { title: "Bats fly fast" } }]);
    store.confirm(store.unsent(100));
    expect(store.getSnapshot().unsent).toBe(0);
  });

  it("starts again with what was saved, including unsent changes", () => {
    const before = make();
    const saved = fromElsewhere(Rules.createTask(before.state, { title: "Saved" }, NOW, "saved"));
    before.act(Rules.editTask("bats", { details: "offline" }));
    const store = new HubStore("webtwo", () => NOW);
    store.restore({ records: saved, outbox: before.unsent(100), cursor: 7 });
    expect(store.cursor).toBe(7);
    expect(store.state.task.get("saved")?.title).toBe("Saved");
    expect(store.getSnapshot()).toMatchObject({ unsent: 1, loaded: true });
  });

  it("still knows that a project is gone after it left the bin, because its tasks aren't marked", () => {
    const store = new HubStore("webweb", () => NOW + 45 * 86_400_000);
    store.receive(
      fromElsewhere([
        ...Rules.createProject(emptyState, { name: "Cave", color: "coral" }, NOW, "cave"),
        ...Rules.createTask(emptyState, { title: "Bats", projectId: "cave" }, NOW, "bats"),
        { kind: "task", id: "bats", fields: { place: "today" } },
        { kind: "project", id: "cave", fields: { deletedAt: NOW } },
      ]),
      1,
    );
    expect(store.state.task.has("bats")).toBe(true);
    expect(Rules.todayTasks(store.state)).toEqual([]);
  });

  it("doesn't tell React when nothing changed", () => {
    const store = make();
    const before = store.getSnapshot();
    store.receive([], store.cursor);
    expect(store.getSnapshot()).toBe(before);
  });
});

describe("undo", () => {
  it("goes back one action at a time", () => {
    const store = make();
    store.act(Rules.putInToday(store.state, "bats", NOW), "Moved to Today");
    store.act(Rules.complete(store.state, "bats", NOW), "Done");
    expect(store.undo()).toEqual({ type: "undone", label: "Done" });
    expect(store.state.task.get("bats")?.place).toBe("today");
    expect(store.undo()).toEqual({ type: "undone", label: "Moved to Today" });
    expect(store.state.task.get("bats")?.place).toBe("next");
    expect(store.undo()).toEqual({ type: "nothing" });
  });

  it("leaves alone what another device changed since", () => {
    const store = make();
    store.act(Rules.editTask("bats", { title: "Mine", details: "mine" }), "Edited");
    store.receive(fromElsewhere(Rules.editTask("bats", { title: "Theirs" })), 9);
    expect(store.undo().type).toBe("undone");
    expect(store.state.task.get("bats")).toMatchObject({ title: "Theirs", details: "" });
  });

  it("moves a new task to the bin", () => {
    const store = make();
    store.act(Rules.capture(store.state, "oops", NOW, "oops"), "Added");
    store.undo();
    expect(store.state.task.get("oops")?.deletedAt).not.toBeNull();
  });

  it("takes back a hand-over only until its thread is starting", () => {
    const waiting = make();
    waiting.act(Rules.handOver("bats", "pc", NOW), "Handed over");
    expect(waiting.undo().type).toBe("undone");
    expect(waiting.state.task.get("bats")).toMatchObject({ place: "next", handoff: null });

    const started = make();
    started.act(Rules.handOver("bats", "pc", NOW), "Handed over");
    const task = started.state.task.get("bats")!;
    started.receive(fromElsewhere(Rules.updateHandoff(task, { status: "starting" })), 9);
    expect(started.undo()).toEqual({ type: "too-late" });
    expect(started.state.task.get("bats")?.place).toBe("t3");
  });
});
