import type { DataChoice } from "@hub/contracts/rpc";
import { useState } from "react";

import { Field } from "~/components/form.tsx";
import { Button } from "~/components/ui/button.tsx";

import { hub } from "../hub.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const Problem = ({ text }: { readonly text: string | null }) =>
  text === null ? null : <p role="alert" className="text-pretty text-destructive">{text}</p>;

interface ChooseDataProps {
  /** Does what was chosen. */
  readonly choose: (choice: DataChoice) => Promise<void>;
  readonly onDone: () => void;
}

/** Both hubs have data, and only you know whether that belongs together. */
export const ChooseData = ({ choose, onDone }: ChooseDataProps) => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (choice: DataChoice) => {
    setBusy(true);
    setProblem(null);
    choose(choice)
      .then(onDone)
      .catch((error: unknown) => setProblem(messageOf(error)))
      .finally(() => setBusy(false));
  };
  return (
    <div role="group" aria-label="Both hubs have data" className="grid gap-4">
      <p className="text-pretty">That hub has other data than this computer. What should happen with it?</p>
      <div className="divide-y rounded-lg border">
        <div className="grid gap-2 px-4 py-3">
          <p className="text-pretty">Take what’s in that hub. What this computer has now goes to the folder <code>set-aside</code> beside its data, and you don’t see it here any more.</p>
          <Button variant="outline" disabled={busy} onClick={() => run("replace")}>Use what’s there</Button>
        </div>
        <div className="grid gap-2 px-4 py-3">
          <p className="text-pretty">Put both together, on every device. You can’t take them apart again.</p>
          <Button variant="outline" disabled={busy} onClick={() => run("combine")}>Combine both</Button>
        </div>
      </div>
      <Problem text={problem} />
    </div>
  );
};

/** Connects to a hub you already have, and asks when both have data. */
export const ConnectForm = ({ onDone }: { readonly onDone: () => void }) => {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asks, setAsks] = useState<{ readonly url: string; readonly key: string } | null>(null);
  if (asks !== null) {
    return <ChooseData choose={(choice) => hub.call((rpc) => rpc.ConnectSync({ ...asks, choice }))} onDone={onDone} />;
  }
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const address = { url: String(form.get("url")), key: String(form.get("key")) };
        setBusy(true);
        setProblem(null);
        hub
          .call((rpc) => rpc.ConnectSync(address))
          .then(onDone)
          .catch((error: unknown) => {
            const { cause } = error as { cause?: { reason?: string } };
            if (cause?.reason === "other-hub") setAsks(address);
            else setProblem(messageOf(error));
          })
          .finally(() => setBusy(false));
      }}
    >
      <Field label="Address" name="url" required spellCheck={false} placeholder="https://hub.you.workers.dev" />
      <Field label="Key" name="key" type="password" required autoComplete="off" />
      <Problem text={problem} />
      <Button type="submit" size="lg" disabled={busy}>{busy ? "Connecting" : "Connect"}</Button>
    </form>
  );
};
