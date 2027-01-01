import type { Address, ServerInfo } from "@hub/contracts/rpc";
import { useState } from "react";

import { Field, Modal } from "~/components/form.tsx";
import { Button } from "~/components/ui/button.tsx";

import { hub } from "../hub.ts";
import { say } from "../ui/toast.ts";
import { Row } from "./SettingsRow.tsx";
import { WayIn } from "./WayIn.tsx";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Where your other devices get in with the new key. Null for a hub that only this computer uses. */
const wayIn = async (server: ServerInfo | undefined, key: string): Promise<Address | null> => {
  // The server there can't show the key later, so this must not depend on another answer from it.
  if (server?.kind !== "device") return { url: server?.address ?? window.location.origin, key };
  const link = await hub.call((rpc) => rpc.GetPhoneLink());
  if (link !== null) return { url: new URL(link).origin, key: decodeURIComponent(link.split("#key=")[1] ?? "") };
  const { hosting } = await hub.call((rpc) => rpc.GetSetup());
  return hosting.address === null ? null : { url: hosting.address, key };
};

interface RotateKeyProps {
  readonly server: ServerInfo | undefined;
  /** The hub has a new key by now. */
  readonly onDone: () => void;
}

/** Gives the hub a new key, which signs out everything but the device you do it on. */
export const RotateKey = ({ server, onDone }: RotateKeyProps) => {
  const [step, setStep] = useState<"asking" | Address | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setStep(null);
    setProblem(null);
  };
  const rotate = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const key = await hub.rotateKey();
      onDone();
      // Settings of a computer show all of this too, so not hearing it here is no problem.
      const address = await wayIn(server, key).catch(() => null);
      setStep(address);
      if (address === null) say("Every other device is signed out");
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row label="Sign out everywhere else" hint="Gives the hub a new key. This device stays signed in, and everything else needs the new key.">
      <Button variant="outline" onClick={() => setStep("asking")}>Rotate key</Button>
      {step === "asking" && (
        <Modal onClose={close} title="Sign out every other device?">
          <p className="text-pretty text-fg-2">
            The hub gets a new key. Your phones, browsers, other computers and agents can’t use it until you sign them in again. What they’ve copied so far stays on them, and links you’ve shared go on working.
          </p>
          {problem !== null && <p role="alert" className="text-pretty text-destructive">{problem}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
            <Button disabled={busy} onClick={() => void rotate()}>{busy ? "Signing them out" : "Sign them out"}</Button>
          </div>
        </Modal>
      )}
      {step !== null && step !== "asking" && (
        <Modal onClose={close} title="Every other device is signed out" className="max-w-md">
          <p className="text-pretty text-fg-2">
            {server?.kind === "device" ? "This is how they get in again. Settings shows it later too." : "This is how they get in again. Copy the key now, because the hub won’t show it later."}
          </p>
          <WayIn address={step} />
          <div className="flex justify-end"><Button onClick={close}>Done</Button></div>
        </Modal>
      )}
    </Row>
  );
};

/** For a computer that was signed out because its home hub has a new key. */
export const EnterKey = ({ onClose, onDone }: { readonly onClose: () => void; readonly onDone: () => void }) => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} title="Enter your hub’s new key" className="max-w-md">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const key = String(new FormData(event.currentTarget).get("key"));
          setBusy(true);
          setProblem(null);
          hub.call((rpc) => rpc.EnterKey({ key })).then(onDone).catch((error: unknown) => setProblem(messageOf(error))).finally(() => setBusy(false));
        }}
      >
        <Field label="Key" name="key" type="password" required autoComplete="off" />
        {problem !== null && <p role="alert" className="text-pretty text-destructive">{problem}</p>}
        <Button type="submit" size="lg" disabled={busy}>{busy ? "Connecting" : "Connect"}</Button>
      </form>
    </Modal>
  );
};
