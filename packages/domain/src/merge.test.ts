import type { Delta } from "@hub/contracts/model";
import { describe, expect, it } from "vite-plus/test";

import { clockMs, makeClock } from "./clock.ts";
import { noteVersions } from "./notes.ts";
import { capture, complete, createNote, createProject, editTask, resolveNote, saveNote } from "./rules.ts";
import { applyDeltas, emptyReplica, stamp, type Replica } from "./state.ts";

const NOW = Date.UTC(2026, 11, 30, 12);

const makeDevice = (node: string) => {
  const clock = makeClock(node);
  let replica: Replica = emptyReplica;
  const sent: Array<Delta> = [];
  return {
    get state() {
      return replica.state;
    },
    sent,
    act: (changes: Parameters<typeof stamp>[0], now = NOW) => {
      const deltas = stamp(changes, clock, now);
      replica = applyDeltas(replica, deltas);
      sent.push(...deltas);
    },
    receive: (deltas: ReadonlyArray<Delta>) => {
      for (const delta of deltas) for (const at of Object.values(delta.clocks)) clock.observe(at);
      replica = applyDeltas(replica, deltas);
    },
  };
};

const shuffle = <A>(items: ReadonlyArray<A>, seed: number): Array<A> => {
  const result = [...items];
  let value = seed;
  for (let i = result.length - 1; i > 0; i -= 1) {
    value = (value * 48_271) % 2_147_483_647;
    const j = value % (i + 1);
    [result[i], result[j]] = [result[j] as A, result[i] as A];
  }
  return result;
};

describe("clock", () => {
  it("always moves forward, even when the system clock goes back", () => {
    const clock = makeClock("aaaa");
    const times = [clock.next(NOW), clock.next(NOW), clock.next(NOW - 60_000), clock.next(NOW + 1)];
    expect([...times].sort()).toEqual(times);
    expect(new Set(times).size).toBe(4);
  });

  it("comes after every clock it has seen", () => {
    const [ahead, behind] = [makeClock("aaaa"), makeClock("bbbb")];
    const seen = ahead.next(NOW + 5000);
    behind.observe(seen);
    expect(behind.next(NOW) > seen).toBe(true);
    expect(clockMs(seen)).toBe(NOW + 5000);
  });
});

describe("merging", () => {
  it("ends the same on every device, whatever the order or repetition of changes", () => {
    const [pc, phone] = [makeDevice("pcpc"), makeDevice("phone")];
    pc.act(createProject(pc.state, { name: "Cave game", color: "coral" }, NOW, "cave"));
    pc.act(capture(pc.state, "bats follow the lantern #cave", NOW, "bats"));
    phone.receive(pc.sent);
    pc.act(editTask("bats", { title: "Bats follow the lamp" }), NOW + 1000);
    phone.act(editTask("bats", { details: "only within 5 metres" }), NOW + 2000);
    phone.act(editTask("bats", { title: "Bats fly to the lantern" }), NOW + 3000);
    pc.act(complete(pc.state, "bats", NOW + 4000), NOW + 4000);

    const all = [...pc.sent, ...phone.sent];
    const results = Array.from({ length: 50 }, (_, seed) =>
      applyDeltas(emptyReplica, shuffle([...all, ...all.slice(0, 3)], seed + 1)).state.task.get("bats"),
    );
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toMatchObject({
      title: "Bats fly to the lantern",
      details: "only within 5 metres",
      place: "done",
      projectId: "cave",
    });
  });

  it("keeps the same state object when nothing new arrives", () => {
    const pc = makeDevice("pcpc");
    pc.act(createProject(pc.state, { name: "Server", color: "sky" }, NOW));
    const before = pc.state;
    pc.receive(pc.sent);
    expect(pc.state).toBe(before);
  });
});

describe("notes edited on two devices", () => {
  const setup = () => {
    const [pc, phone] = [makeDevice("pcpc"), makeDevice("phone")];
    pc.act(createNote("cave", "Ideas", "one", "PC", NOW, "note"));
    phone.receive(pc.sent);
    return { pc, phone, first: noteVersions(pc.state, "note")[0]!.id };
  };
  const edit = (device: ReturnType<typeof makeDevice>, body: string, now: number) =>
    device.act(
      saveNote("note", noteVersions(device.state, "note").map((item) => item.id), body, "x", now),
      now,
    );

  it("has one current text after edits that follow each other", () => {
    const { pc, phone } = setup();
    edit(pc, "one two", NOW + 1);
    phone.receive(pc.sent);
    edit(phone, "one two three", NOW + 2);
    pc.receive(phone.sent);
    expect(noteVersions(pc.state, "note").map((item) => item.body)).toEqual(["one two three"]);
  });

  it("keeps both texts after separate edits, until one is chosen", () => {
    const { pc, phone, first } = setup();
    edit(pc, "PC draft", NOW + 1);
    edit(pc, "PC text", NOW + 2);
    phone.act(saveNote("note", [first], "phone text", "Phone", NOW + 3), NOW + 3);
    pc.receive(phone.sent);
    phone.receive(pc.sent);
    for (const device of [pc, phone]) {
      expect(noteVersions(device.state, "note").map((item) => item.body)).toEqual(["phone text", "PC text"]);
    }
    pc.act(resolveNote(pc.state, "note", "both", "PC", NOW + 4), NOW + 4);
    phone.receive(pc.sent);
    expect(noteVersions(phone.state, "note").map((item) => item.body)).toEqual(["both"]);
  });
});
