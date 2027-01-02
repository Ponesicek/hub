import { formatForDisplay, useHotkeyHints, type DisplayHotkey } from "@tanstack/react-hotkeys";
import type { ReactNode } from "react";

import { Kbd } from "~/components/ui/kbd.tsx";

import { nameOfKey } from "../actions.ts";
import { hasOwnWindow } from "../desktop.ts";
import { useHubState } from "../hub.ts";
import { keys, type KeyId } from "../ui/keys.ts";

const labels = { keyLabels: { Space: "Space", Enter: "Enter", Delete: "Del" }, parts: true } as const;

const Caps = ({ hotkey }: { readonly hotkey: DisplayHotkey }) => (
  <span className="inline-flex shrink-0 gap-1">
    {[formatForDisplay(hotkey, labels)].flat(2).map((cap, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- `G G` has the same key twice.
      <Kbd key={index}>{cap}</Kbd>
    ))}
  </span>
);

/** The key for something, as the hub has it now. */
export const KeyHint = ({ of }: { readonly of: KeyId }) => <Caps hotkey={keys[of].hotkey} />;

/** Every way to press it. */
const allHotkeys = (id: KeyId): ReadonlyArray<DisplayHotkey> => {
  const { hotkey } = keys[id];
  return typeof hotkey === "object" && "alternates" in hotkey ? [hotkey, ...(hotkey.alternates ?? [])] : [hotkey];
};

const groups: ReadonlyArray<readonly [title: string, ids: ReadonlyArray<KeyId>]> = [
  ["Move", ["down", "up", "left", "right", "first", "last", "halfDown", "halfUp", "open", "close"]],
  ["Tasks", ["done", "cancel", "today", "start", "t3", "t3Worktree", "t3Full", "t3FullWorktree", "putBack", "project", "into", "fold", "moveDown", "moveUp", "labels", "priority", "date", "plan", "edit", "remove", "newTask"]],
  ["Inbox", ["accept", "note"]],
  ["Documents and projects", ["newDocument", "switchTab", "board", "nextLabel", "lineToTask"]],
  ["Go to", ["goToday", "goInbox", "goProjects", "goDocuments", "goSettings", "goProfile", "goQuestion", "back", "forward"]],
  ["Everywhere", ["search", "resultDown", "resultUp", "capture", "prompt", "undo", "help"]],
];

const Line = ({ name, children }: { readonly name: string; readonly children: ReactNode }) => (
  <div className="flex min-h-7 items-center justify-between gap-4">
    <dt className="text-fg-2">{name}</dt>
    <dd className="flex flex-wrap justify-end gap-x-2.5 gap-y-1">{children}</dd>
  </div>
);

/** What every key does. */
export const KeyList = () => {
  const state = useHubState();
  return (
    <div className="gap-x-10 sm:columns-2">
      {groups.map(([title, ids]) => (
        <section key={title} className="mb-4 break-inside-avoid">
          <h3 className="mb-1 text-xs font-medium text-fg-3">{title}</h3>
          <dl>
            {ids.map((id) => (
              <Line key={id} name={nameOfKey(state, id)}>
                {allHotkeys(id).map((hotkey) => <Caps key={JSON.stringify(hotkey)} hotkey={hotkey} />)}
              </Line>
            ))}
            {title === "Inbox" && <Line name="Move to that project"><Kbd>1</Kbd><span className="text-fg-3">to</span><Kbd>9</Kbd></Line>}
            {title === "Go to" && hasOwnWindow() && <Line name="A project in the sidebar"><Caps hotkey="Mod+1" /><span className="text-fg-3">to</span><Kbd>9</Kbd></Line>}
          </dl>
        </section>
      ))}
    </div>
  );
};

/** After the first key of something like `g t`, shows what can come next. */
export const NextKeys = () => {
  const next = useHotkeyHints().flatMap((hint) =>
    hint.kind === "sequence" && hint.matchedStepCount > 0
      ? [{ id: hint.id, name: hint.options.meta?.name, rest: hint.hotkey.slice(hint.matchedStepCount) }]
      : [],
  );
  if (next.length === 0) return null;
  return (
    <div role="status" className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 gap-4 rounded-lg border border-border-strong bg-popover px-3.5 py-2 shadow-popover">
      {next.map(({ id, name, rest }) => <span key={id} className="flex items-center gap-1.5 whitespace-nowrap text-fg-2"><Caps hotkey={rest} /> {name}</span>)}
    </div>
  );
};
