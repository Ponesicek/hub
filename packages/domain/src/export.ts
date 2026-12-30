import { dayOf } from "./days.ts";
import { noteBody, plainMarkdown } from "./notes.ts";
import { liveTasks } from "./rules.ts";
import type { HubState } from "./state.ts";
import { projectNotes, visibleProjects } from "./views.ts";

/** Quotes a cell. The apostrophe stops spreadsheets from running text that starts like a formula. */
const cell = (value: string): string => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** Windows forbids these characters, and names that start or end with a dot or space. */
// oxlint-disable-next-line no-control-regex -- Control characters are forbidden in file names too.
const forbidden = /[<>:"/\\|?*\u0000-\u001f]/g;

const fileName = (name: string): string =>
  name.replace(forbidden, " ").replace(/\s+/g, " ").replace(/^[. ]+/, "").slice(0, 80).replace(/[. ]+$/, "") ||
  "Untitled";

const uniqueNames = () => {
  const used = new Set<string>();
  return (name: string): string => {
    let candidate = name;
    for (let count = 2; used.has(candidate.toLowerCase()); count += 1) candidate = `${name} (${count})`;
    used.add(candidate.toLowerCase());
    return candidate;
  };
};

/** One folder per project: notes as Markdown and tasks as a spreadsheet. */
export const exportFiles = (state: HubState): Readonly<Record<string, string>> => {
  const files: Record<string, string> = {};
  const day = (at: number | null) => (at === null ? "" : dayOf(at));
  const taskTable = (projectId: string | null) =>
    [
      ["Title", "Details", "State", "Date", "Links", "Added", "Done", "Thread", "Pull request"],
      ...liveTasks(state)
        .filter((task) => task.projectId === projectId)
        .map((task) => [
          task.title,
          task.details,
          { inbox: "Inbox", next: "Next", today: "Today", t3: "In T3 Code", done: "Done" }[task.place],
          task.date ?? "",
          task.links.join(" "),
          day(task.createdAt),
          day(task.doneAt),
          task.handoff?.threadUrl ?? "",
          task.pullRequest?.url ?? "",
        ]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n");
  const folderName = uniqueNames();
  for (const project of visibleProjects(state)) {
    const folder = folderName(fileName(project.name));
    const noteName = uniqueNames();
    noteName("About");
    files[`${folder}/About.md`] = [
      `# ${project.name}`,
      `**Goal:** ${project.goal}`,
      `**Finished when:** ${project.finishedWhen}`,
      `**Where I stopped:** ${project.stoppedAt}`,
      [project.repoUrl, project.siteUrl].filter((url) => url !== "").join("\n"),
    ].join("\n\n");
    files[`${folder}/Tasks.csv`] = taskTable(project.id);
    for (const note of projectNotes(state, project.id)) {
      files[`${folder}/${noteName(fileName(note.title))}.md`] = plainMarkdown(state, noteBody(state, note.id));
    }
  }
  files["Inbox.csv"] = taskTable(null);
  return files;
};
