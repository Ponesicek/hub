import { CLOUDFLARE_DOMAIN_TOKEN_PAGE, type Zone } from "@hub/contracts/rpc";
import { cn } from "cn";
import { ExternalLink } from "lucide-react";
import { useCallback, useEffect, useState, type SubmitEvent } from "react";

import { Field, Modal } from "~/components/form.tsx";
import { Button, buttonVariants } from "~/components/ui/button.tsx";

import { hub } from "../hub.ts";

interface Props {
  readonly onClose: () => void;
  readonly onDone: () => void;
}

/** Puts the hub at a name in one of your domains. Asks for another token only if the one it has isn't enough. */
export const Domain = ({ onClose, onDone }: Props) => {
  const [zones, setZones] = useState<ReadonlyArray<Zone> | null>(null);
  const [zoneId, setZoneId] = useState("");
  const [name, setName] = useState("hub");
  const [token, setToken] = useState("");
  const [needsToken, setNeedsToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const show = useCallback((found: ReadonlyArray<Zone>) => {
    setZones(found);
    setZoneId(found[0]?.id ?? "");
    // A token that may not see domains gets an empty list and no error.
    setNeedsToken(found.length === 0);
  }, []);
  useEffect(() => {
    hub.call((rpc) => rpc.ListDomains({})).then(show, () => setNeedsToken(true));
  }, [show]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const giveToken = (event: SubmitEvent) => {
    event.preventDefault();
    void run(async () => {
      const found = await hub.call((rpc) => rpc.ListDomains({ token }));
      show(found);
      if (found.length === 0) setProblem("This token sees no domain. Your domain has to be in the same Cloudflare account as your hub.");
    });
  };
  const zone = zones?.find(({ id }) => id === zoneId);
  const use = (event: SubmitEvent) => {
    event.preventDefault();
    if (zone === undefined) return;
    const hostname = name.trim() === "" ? zone.name : `${name.trim()}.${zone.name}`;
    void run(async () => {
      try {
        await hub.call((rpc) => rpc.SetDomain({ hostname, zone }));
        onDone();
      } catch (error) {
        if (error instanceof Error && error.message.includes("didn't accept this token")) setNeedsToken(true);
        throw error;
      }
    });
  };
  const said = problem !== null && <p role="alert" className="text-pretty text-destructive">{problem}</p>;

  return (
    <Modal onClose={onClose} title="Use your own domain" className="max-w-md">
      {needsToken ? (
        <form className="grid gap-4" onSubmit={giveToken}>
          <p className="text-pretty">The hub’s Cloudflare token can’t use your domains. Make a new one with this link, where everything is filled in. It takes the place of the old one.</p>
          <a href={CLOUDFLARE_DOMAIN_TOKEN_PAGE} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>Open Cloudflare <ExternalLink /></a>
          <Field label="Token" type="password" required autoComplete="off" spellCheck={false} value={token} disabled={busy} onChange={(event) => setToken(event.target.value)} />
          {said}
          <Button type="submit" size="lg" disabled={busy}>{busy ? "Checking" : "Use this token"}</Button>
        </form>
      ) : zones === null ? (
        <p role="status" className="py-6 text-center text-fg-3">Looking for your domains</p>
      ) : (
        <form className="grid gap-4" onSubmit={use}>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1"><Field label="Name" value={name} disabled={busy} spellCheck={false} autoCapitalize="off" onChange={(event) => setName(event.target.value)} /></div>
            <label className="min-w-0 flex-1">
              <span className="sr-only">Domain</span>
              <select value={zoneId} disabled={busy} onChange={(event) => setZoneId(event.target.value)} className="h-8 w-full rounded-md border border-input bg-background px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {zones.map(({ id, name: domain }) => <option key={id} value={id}>.{domain}</option>)}
              </select>
            </label>
          </div>
          <p className="text-pretty text-fg-3">Your computers move there by themselves, and the old address keeps working. The name will appear in public lists of certificates, as every name with HTTPS does.</p>
          {said}
          <Button type="submit" size="lg" disabled={busy}>{busy ? "Setting it up" : "Use this name"}</Button>
          {busy && <p role="status" className="text-pretty text-fg-3">Cloudflare makes a certificate now. This can take a few minutes.</p>}
        </form>
      )}
    </Modal>
  );
};
