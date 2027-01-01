import type { Share } from "@hub/contracts/rpc";
import { titleOf } from "@hub/domain/notes";
import { useCallback, useEffect, useState } from "react";

import { CopyButton } from "~/components/copy-button.tsx";
import { Modal } from "~/components/form.tsx";
import { Button, buttonVariants } from "~/components/ui/button.tsx";

import { hub, serverInfo, useHubState } from "../hub.ts";
import { say, sayProblem } from "../ui/toast.ts";
import { Row } from "./SettingsRow.tsx";

/** Where others find your home hub. Null while it's only on this computer. */
const homeAddress = async (): Promise<string | null> => {
  const info = serverInfo();
  if (info?.kind === "cloud") return info.address ?? window.location.origin;
  // The computer has just looked who is there, so this isn't a domain that someone else has now.
  const link = await hub.call((rpc) => rpc.GetPhoneLink());
  return link === null ? ((await hub.serverInfo()).address ?? null) : new URL(link).origin;
};
const linkTo = (address: string, { token }: Share) => `${address}/s/${token}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** An address that only opens in your own tailnet or home network. */
const isPrivate = (address: string) => /\.ts\.net$|^(\d+\.){3}\d+$|^localhost$/.test(new URL(address).hostname);

export const ShareDialog = ({ noteId, onClose }: { readonly noteId: string; readonly onClose: () => void }) => {
  const note = useHubState().note.get(noteId);
  const [address, setAddress] = useState<string | null | undefined>(undefined);
  const [share, setShare] = useState<Share | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([homeAddress(), hub.call((rpc) => rpc.ListShares())]).then(([found, shares]) => {
      setAddress(found);
      setShare(shares.find((item) => item.noteId === noteId) ?? null);
    }, (error: unknown) => setProblem(messageOf(error)));
  }, [noteId]);
  if (note === undefined) return null;
  const change = (work: Promise<Share | null>) => {
    setBusy(true);
    setProblem(null);
    work.then(setShare, (error: unknown) => setProblem(messageOf(error))).finally(() => setBusy(false));
  };
  const link = address != null && share !== null ? linkTo(address, share) : null;
  return (
    <Modal onClose={onClose} title={`Share ${titleOf(note)}`} className="max-w-md">
      {address === undefined && problem === null && <p role="status" className="py-4 text-center text-fg-3">Asking your hub</p>}
      {address === null && (
        <p className="text-pretty">Your hub is only on this computer, so nobody else can open a link to it. Put it on Cloudflare first, in Settings under “Your home hub”.</p>
      )}
      {address != null && (
        <>
          <p className="text-pretty text-fg-2">
            Anyone with the link can read this document as it is now and as you change it, with its pictures. They see the names of tasks and documents that it links to, and nothing else of them. Pages inside it aren’t shared.
          </p>
          {isPrivate(address) && <p className="text-pretty text-fg-3">Your hub is in your own network, so the link only opens for people who are in it too.</p>}
          {link === null ? (
            <Button size="lg" disabled={busy} onClick={() => change(hub.call((rpc) => rpc.ShareNote({ noteId })))}>{busy ? "Making a link" : "Make a link"}</Button>
          ) : (
            <>
              <div className="flex items-center gap-2 rounded-lg border px-3 py-2">
                <a href={link} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-xs">{link}</a>
                <CopyButton text={link} label="Copy link" />
              </div>
              <Button variant="outline" disabled={busy} onClick={() => change(hub.call((rpc) => rpc.UnshareNote({ noteId })).then(() => null))}>Turn the link off</Button>
            </>
          )}
        </>
      )}
      {problem !== null && <p role="alert" className="text-pretty text-destructive">{problem}</p>}
    </Modal>
  );
};

/** Everything that others can read, for Settings. */
export const Shared = () => {
  const state = useHubState();
  const [found, setFound] = useState<{ readonly address: string | null; readonly shares: ReadonlyArray<Share> } | null>(null);
  const refresh = useCallback(
    () => Promise.all([homeAddress(), hub.call((rpc) => rpc.ListShares())]).then(([address, shares]) => setFound({ address, shares })),
    [],
  );
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    refresh().catch((error: Error) => setProblem(error.message));
  }, [refresh]);
  if (problem !== null) return <Row label="Shared documents" hint={problem} />;
  if (found === null || found.shares.length === 0) return <Row label="Nothing is shared" hint="“Share” in a document’s menu makes a link that others can read it with." />;
  return found.shares.map((share) => {
    const note = state.note.get(share.noteId);
    const name = note === undefined ? "A document that’s gone" : titleOf(note);
    return (
      <Row key={share.noteId} label={name} hint={note === undefined || note.deletedAt !== null ? "Deleted, so the link shows nothing." : "Anyone with the link can read it."}>
        {found.address !== null && <a href={linkTo(found.address, share)} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}>Open</a>}
        <Button
          variant="outline"
          aria-label={`Turn off the link to ${name}`}
          onClick={() => hub.call((rpc) => rpc.UnshareNote({ noteId: share.noteId })).then(refresh).then(() => say("The link is off")).catch(sayProblem)}
        >
          Turn off
        </Button>
      </Row>
    );
  });
};
