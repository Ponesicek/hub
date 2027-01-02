import { dayOf } from "./days.ts";
import { labelsOf } from "./labels.ts";
import { documentsOf, homeId, noteBody, picturesIn, plainMarkdown, plainText, planId, titleOf, type DocumentNode } from "./notes.ts";
import { shortIdOf } from "./numbers.ts";
import { liveTasks, projectLinks } from "./rules.ts";
import { isCanceled, type HubState } from "./state.ts";
import { bigOf, plainPlan, plannedOf, statusOf } from "./tasks.ts";
import { visibleProjects } from "./views.ts";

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

const extension = (mime: string | undefined): string => mime?.replace(/^image\//, "").replace("jpeg", "jpg") ?? "png";

/** The pictures the exported documents show: their hash, and their place in the export. */
export const exportPictures = (state: HubState): ReadonlyMap<string, string> => {
  const types = new Map([...state.attachment.values()].map((item) => [item.hash, item.mime]));
  const shown = [...documentsOf(state).byId.keys(), ...visibleProjects(state).map((project) => homeId(project.id)), ...liveTasks(state).map((task) => planId(task.id))];
  return new Map(
    shown.flatMap((id) => picturesIn(noteBody(state, id))).map((hash) => [hash, `Pictures/${hash.slice(0, 16)}.${extension(types.get(hash))}`]),
  );
};

/** One folder per project: documents as Markdown or HTML, and tasks as a spreadsheet. */
export const exportFiles = (state: HubState): Readonly<Record<string, string>> => {
  const files: Record<string, string> = {};
  const day = (at: number | null) => (at === null ? "" : dayOf(at));
  const pictures = exportPictures(state);
  /** A picture's address in a file that's this many folders deep. */
  const pictureFrom = (hash: string, depth: number) => {
    const file = pictures.get(hash);
    return file === undefined ? undefined : `${"../".repeat(depth)}${file}`;
  };
  const taskTable = (projectId: string | null) =>
    [
      ["Title", "Details", "State", "Date", "Links", "Added", "Done", "Thread", "Pull request", "Part of", "Labels", "Priority", "Planned from", "Planned until", "ID"],
      ...liveTasks(state)
        .filter((task) => task.projectId === projectId)
        .map((task) => [
          task.title,
          plainPlan(state, task, (hash) => pictureFrom(hash, projectId === null ? 0 : 1)),
          { inbox: "Inbox", next: "Next", today: "Today", t3: "In progress", done: "Done", canceled: "Canceled" }[statusOf(state, task)],
          task.date ?? "",
          task.links.join(" "),
          day(task.createdAt),
          day(isCanceled(task) ? null : task.doneAt),
          task.handoff?.threadUrl ?? "",
          task.pullRequest?.url ?? "",
          bigOf(state, task)?.title ?? "",
          labelsOf(state, task).map((label) => label.name).join(", "),
          task.priority ?? "",
          plannedOf(state, task)?.from ?? "",
          plannedOf(state, task)?.until ?? "",
          shortIdOf(state, task) ?? "",
        ]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n");
  const pictureIn = (folder: string) => (hash: string) => pictureFrom(hash, folder.split("/").length);
  const addDocuments = (nodes: ReadonlyArray<DocumentNode>, folder: string, name = uniqueNames()) => {
    for (const { note, pages } of nodes) {
      const own = name(fileName(titleOf(note)));
      files[`${folder}/${own}.${note.format === "html" ? "html" : "md"}`] = plainText(state, note, noteBody(state, note.id), pictureIn(folder));
      // The pages inside a document are in a folder with its name.
      addDocuments(pages, `${folder}/${own}`);
    }
  };
  const { byProject } = documentsOf(state);
  const folderName = uniqueNames();
  for (const name of ["Documents", "Pictures"]) folderName(name);
  for (const project of visibleProjects(state)) {
    const folder = folderName(fileName(project.name));
    const noteName = uniqueNames();
    noteName("About");
    files[`${folder}/About.md`] = [
      `# ${project.name}`,
      `**Goal:** ${project.goal}`,
      `**Finished when:** ${project.finishedWhen}`,
      `**Where I stopped:** ${project.stoppedAt}`,
      [
        ...[project.repoUrl, project.siteUrl].filter((url) => url !== ""),
        ...projectLinks(state, project.id).map(({ title, url }) => (title === "" ? url : `[${title}](${url})`)),
      ].join("\n"),
      plainMarkdown(state, noteBody(state, homeId(project.id)), pictureIn(folder)),
    ]
      .filter((part) => part !== "")
      .join("\n\n");
    files[`${folder}/Tasks.csv`] = taskTable(project.id);
    addDocuments(byProject.get(project.id) ?? [], folder, noteName);
  }
  addDocuments(byProject.get(null) ?? [], "Documents");
  files["Inbox.csv"] = taskTable(null);
  return files;
};
