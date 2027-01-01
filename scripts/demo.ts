/** Fills an empty hub with example projects, for trying things out: `node scripts/demo.ts <data folder>`. */
import { readFileSync } from "node:fs";

import type { Change, Delta } from "../packages/contracts/src/model.ts";
import { makeClock } from "../packages/domain/src/clock.ts";
import { DAY_MS, dayOf } from "../packages/domain/src/days.ts";
import { saveProfile } from "../packages/domain/src/profiles.ts";
import * as Rules from "../packages/domain/src/rules.ts";
import { applyDeltas, emptyReplica, stamp } from "../packages/domain/src/state.ts";

const folder = process.argv[2];
if (folder === undefined) throw new Error("Give the hub's data folder, for example /tmp/hub-demo");
const { accessKey, deviceId } = JSON.parse(readFileSync(`${folder}/identity.json`, "utf8")) as Record<string, string>;
const { port } = JSON.parse(readFileSync(`${folder}/running.json`, "utf8")) as { port: number };

const now = Date.now();
const clock = makeClock("demo");
let replica = emptyReplica;
const deltas: Array<Delta> = [];
const act = (changes: ReadonlyArray<Change>) => {
  const stamped = stamp(changes, clock, now);
  replica = applyDeltas(replica, stamped);
  deltas.push(...stamped);
};
const state = () => replica.state;

const projects = [
  ["cave", "Cave game", "coral", "One small game that friends finish.", "Three caves, one ending, a download page.", 2],
  ["email", "Email app", "sky", "Read mail without waiting.", "It replaces my current app for a month.", 5],
  ["server", "Server", "mint", "Everything at home backs itself up.", "A restore test passes.", 9],
  ["chords", "Chord site", "gold", "Look up a chord in two seconds.", "All common chords have a diagram.", 36],
] as const;
for (const [id, name, color, goal, finishedWhen, quiet] of projects) {
  act(Rules.createProject(state(), { name, color, goal, finishedWhen }, now - 90 * DAY_MS, id));
  for (let i = 0; i < 26 - quiet / 2; i += 1) {
    const at = now - (quiet + ((i * 37) % (84 - quiet))) * DAY_MS;
    act([{ kind: "commit", id: `${id}:${i}`, fields: { projectId: id, sha: String(i), subject: `Example commit ${i + 1}`, at } }]);
  }
}
act(Rules.editProject("cave", { stoppedAt: "The second cave has walls but nothing in it.", asksForPullRequest: true, repoUrl: "https://github.com/example/cave" }));
const add = (id: string, projectId: string | null, title: string, details = "", parentId: string | null = null) =>
  act(Rules.createTask(state(), { title, projectId, details, parentId }, now - 3 * DAY_MS, id));
add("photos", "email", "Fix sending photos", "Large pictures time out after 30 seconds.");
add("backup", "server", "Test one backup");
add("second", "cave", "Second cave");
add("save", "cave", "Save the game on exit");
add("torch", "cave", "Make the lantern flicker");
add("sound", "cave", "Water sounds in the second cave");
add("wrap", "chords", "Wrap long lines on phones");
add("search", "email", "Search inside attachments");
add("disk", "server", "Warn when a disk is nearly full");
add("map", "cave", "Draw the cave map", "", "second");
add("walls", "cave", "Walls that look wet", "", "second");
add("bats", "cave", "Bats follow the lantern", "Only within 5 metres, and they stop when the light goes out.", "second");
add("sprite", "cave", "Bat sprite", "", "second");
add("door", "cave", "Door between the caves", "", "second");
for (const id of ["map", "walls"]) act(Rules.complete(state(), id, now - DAY_MS));
add("done1", "cave", "Draw the first cave");
act(Rules.complete(state(), "done1", now - 2 * DAY_MS));
add("dropped", "cave", "Online leaderboard");
act(Rules.cancel(state(), "dropped", now - DAY_MS));
act([{ kind: "task", id: "photos", fields: { place: "today", todaySince: new Date(now - 3 * DAY_MS).toISOString().slice(0, 10) } }]);
act(Rules.putInToday(state(), "backup", now));
act([
  {
    kind: "task",
    id: "bats",
    fields: {
      place: "t3",
      handoff: { deviceId: deviceId ?? "", status: "started", requestedAt: now, threadId: "demo", threadUrl: "https://app.t3.codes/threads/demo/demo", problem: null },
      pullRequest: { url: "https://github.com/example/cave/pull/42", repository: "example/cave", number: 42, state: "open" },
    },
  },
]);
for (const title of ["Emails with pictures open slowly", "Try a darker palette for the cave", "https://example.com/an-article", "Buy a longer HDMI cable"]) {
  act(Rules.capture(state(), title, now - DAY_MS));
}
act(
  Rules.createNote(
    "cave",
    "Ideas for the second cave",
    "# Second cave\n\nIt should feel **wet and cold**. Nothing attacks you here.\n\n- drips that echo\n- a rope bridge\n- [ ] Water sounds in the second cave ^sound0000000000a\n\n## Later\n\nMaybe a boat.",
    "PC",
    now - DAY_MS,
    "ideas",
  ),
);
act(Rules.createTask(state(), { title: "Water sounds in the second cave", projectId: "cave", noteId: "ideas" }, now, "sound0000000000a"));
act(Rules.removeTask(state(), "sound", now));

const write = (id: string, projectId: string | null, title: string, body: string, daysAgo: number, parentId: string | null = null, template = false) =>
  act(Rules.createNote(projectId, title, body, "PC", now - daysAgo * DAY_MS, id, { parentId, template }));
write(
  "levels",
  "cave",
  "Level design",
  `Three caves, each with one idea. The second one is in [[ideas|Ideas for the second cave]].

| Cave | Idea | Minutes |
| --- | --- | ---: |
| First | Learn the lantern | 5 |
| Second | Sound shows the way | 8 |
| Third | Both at once | 12 |

> Nobody should need to read anything to know what to do.

<details>

<summary>Ideas we dropped</summary>

A cave under water. Swimming needs its own controls, and one small game has room for one set.

</details>

Next up is [[task:second|Second cave]], and then [[task:torch|Make the lantern flicker]].
`,
  4,
);
write("bestiary", "cave", "Who lives in the caves", "Nobody attacks. They only react to light.\n\n1. Bats, which follow the lantern\n2. Fish, which hide from it\n3. Something large that you only hear\n", 6, "levels");
write("lantern", "cave", "How the lantern works", "The light has a radius and a colour:\n\n```ts\nconst radius = 4 + Math.sin(time * 9) * 0.2;\n```\n\n- `radius` goes down as the oil runs out\n- the colour never changes, because players missed it\n", 5, "levels");
write(
  "decision",
  "server",
  "Backups go to two places",
  "**Decided:** one copy at home and one somewhere else.\n\n## Why\n\nA fire takes both the server and the disk beside it.\n\n## What follows\n\n- [x] Pick a provider\n- [ ] Write down how to restore\n",
  9,
);
write("reading", null, "Things worth reading", "Not about one project, so it doesn’t belong to one.\n\n- [Obsidian’s file format](https://help.obsidian.md)\n- What made [[project:cave|Cave game]] feel slow, in [[levels|Level design]]\n", 2);
write("retro", null, "Look back at a month", "## What went well\n\n- \n\n## What didn’t\n\n- \n\n## One thing to change\n\n", 20, null, true);
act(
  Rules.saveHome(
    state(),
    "cave",
    [],
    "A game for the four of us. You carry a lantern through three caves, and it’s finished when everyone has seen the ending.\n\n## How we work\n\nEverything about the caves is in [[levels|Level design]]. If something takes longer than an evening, it’s too big for this game.\n",
    "PC",
    now - 3 * DAY_MS,
  ),
);
act(
  Rules.savePlan(
    state(),
    "second",
    [],
    "A darker cave below the first one. The bats only leave you alone while you’re in the light of the lantern.\n\n## What it needs\n\n- One way in and one way out\n- A reason to look up\n- The mood from [[ideas|Ideas for the second cave]]\n",
    "PC",
    now - DAY_MS,
  ),
);
const label = (id: string, name: string, color: "violet" | "sky" | "gold", inDays: number | null, tasks: ReadonlyArray<string>) => {
  act(Rules.createLabel("cave", { name, color, date: inDays === null ? null : dayOf(now + inDays * DAY_MS) }, now, id));
  for (const task of tasks) act(Rules.editTask(task, { labelIds: [...(state().task.get(task)?.labelIds ?? []), id] }));
};
label("friends", "Demo for friends", "violet", 45, ["second", "save", "done1"]);
label("version1", "Version 1.0", "sky", null, ["torch"]);
label("art", "Art", "gold", null, ["torch", "done1"]);
for (const [task, from, until] of [["done1", -12, -7], ["map", -6, -3], ["walls", -4, -1], ["bats", -1, 4], ["sprite", 3, 6], ["door", 7, 9], ["save", 10, 13], ["photos", -5, -2], ["search", 2, 9]] as const) {
  act(Rules.planTask(state(), task, { from: dayOf(now + from * DAY_MS), until: dayOf(now + until * DAY_MS) }));
}
act(Rules.createLink(state(), "cave", { url: "https://freesound.org", title: "Sounds we may use" }, now));
act(Rules.createLink(state(), "cave", { url: "https://www.redblobgames.com/articles/visibility/", title: "" }, now));
act(Rules.editTask("torch", { documentIds: ["lantern"] }));
act(saveProfile(state(), { id: "main", name: "Main" }, ["cave", "email", "server"]));
act(saveProfile(state(), { id: "job", name: "Job" }, ["email", "server"]));

const response = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
  method: "POST",
  headers: { authorization: `Bearer ${accessKey}`, "content-type": "application/json" },
  body: JSON.stringify([{ _tag: "Request", id: "1", tag: "Push", payload: { records: deltas }, headers: [] }]),
});
const answer = await response.text();
if (!response.ok || !answer.includes('"Success"')) throw new Error(`The hub refused: ${answer.slice(0, 500)}`);
console.log(`Added ${deltas.length} changes.`);
