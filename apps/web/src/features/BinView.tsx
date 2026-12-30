import type { Change } from "@hub/contracts/model";
import { dayOf } from "@hub/domain/days";
import { binView, type BinItem } from "@hub/domain/views";
import { useMemo, useState } from "react";

import { hub, useHubState, useToday } from "../hub.ts";
import { Button } from "../ui/Button.tsx";
import { relativeDay } from "../ui/format.ts";
import { sayDone } from "../ui/Toast.tsx";
import { Empty, Page } from "./Page.tsx";

const names = { task: "Task", note: "Note", project: "Project" } as const;

export const BinView = () => {
  const state = useHubState();
  const today = useToday();
  const [now] = useState(Date.now);
  const items = useMemo(() => binView(state, now), [state, now]);
  const restore = (item: BinItem) => {
    hub.act([{ kind: item.kind, id: item.id, fields: { deletedAt: null } } as Change], `Restored ${item.title}`);
    sayDone("Restored");
  };
  return (
    <Page title="Bin" aside={<p className="pb-1 text-muted">Kept for 30 days</p>}>
      {items.length === 0 && <Empty>The bin is empty.</Empty>}
      <ul>
        {items.map((item) => (
          <li key={`${item.kind}:${item.id}`} className="flex min-h-12 items-center gap-4 rounded-xl px-2 py-1 hover:bg-hover">
            <span className="min-w-0 flex-1">
              <span className="block wrap-anywhere">{item.title}</span>
              <span className="block text-sm text-muted">{names[item.kind]}, deleted {relativeDay(dayOf(item.deletedAt), today)}</span>
            </span>
            <Button size="small" onClick={() => restore(item)}>Restore</Button>
          </li>
        ))}
      </ul>
    </Page>
  );
};
