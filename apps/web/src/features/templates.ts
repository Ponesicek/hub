/** Texts to start a document from. Your own are documents saved as a template. */
export const templates: ReadonlyArray<{ readonly name: string; readonly body: string }> = [
  {
    name: "Plan",
    body: "## Why\n\nWhat problem does this solve, and for whom?\n\n## What it looks like when it’s done\n\n- \n\n## Steps\n\n- [ ] First step\n\n## Open questions\n\n- \n",
  },
  {
    name: "Decision",
    body: "**Decided:** \n\n## What it’s about\n\n\n\n## Options\n\n| Option | For | Against |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n\n## Why this one\n\n\n",
  },
  { name: "Research", body: "## Question\n\n\n\n## What I found\n\n- \n\n## Sources\n\n- \n\n## What it means\n\n\n" },
  { name: "Meeting", body: "**With:** \n\n## Talked about\n\n- \n\n## Decided\n\n- \n\n## To do\n\n- [ ] \n" },
];
