import { dayOf } from "@hub/domain/days";
import { restoreNote, restoreTask, type Changes } from "@hub/domain/rules";
import { binView, type BinItem } from "@hub/domain/views";
import { Box, CircleDot, FileText } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "~/components/ui/button.tsx";

import { hub, useHubState, useToday } from "../hub.ts";
import { dayLabel } from "../ui/format.ts";
import { sayDone } from "../ui/toast.ts";
import { Empty, Page, PageTitle } from "./Page.tsx";

const icons = { task: CircleDot, note: FileText, project: Box } as const;

export const BinView = () => {
  const state = useHubState();
  const today = useToday();
  const [now] = useState(Date.now);
  const items = useMemo(() => binView(state, now), [state, now]);
  const restore = (item: BinItem) => {
    const changes: Changes =
      item.kind === "note" ? restoreNote(state, item.id) : item.kind === "task" ? restoreTask(state, item.id) : [{ kind: "project", id: item.id, fields: { deletedAt: null } }];
    hub.act(changes, `Restored ${item.title}`);
    sayDone("Restored");
  };
  return (
    <Page title={<PageTitle>Bin</PageTitle>} actions={<span className="text-fg-3">Kept for 30 days</span>}>
      {items.length === 0 && <Empty title="The bin is empty">What you delete stays here for 30 days.</Empty>}
      <ul className="pt-1.5">
        {items.map((item) => {
          const Icon = icons[item.kind];
          return (
            <li key={`${item.kind}:${item.id}`} className="mx-2 flex h-9 items-center gap-2.5 rounded-md px-3 hover:bg-hover max-md:h-12 max-md:px-2">
              <Icon size={14} strokeWidth={1.75} className="shrink-0 text-fg-3" />
              <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
              <span className="text-xs text-fg-3">{dayLabel(dayOf(item.deletedAt), today)}</span>
              <Button size="sm" variant="outline" onClick={() => restore(item)}>Restore</Button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
};
