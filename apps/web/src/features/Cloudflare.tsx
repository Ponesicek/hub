import { CLOUDFLARE_TOKEN_PAGE, type Address, type CloudflareAccount } from "@hub/contracts/rpc";
import { cn } from "cn";
import { ExternalLink } from "lucide-react";
import { useState, type SubmitEvent } from "react";

import { Field } from "~/components/form.tsx";
import { Button, buttonVariants } from "~/components/ui/button.tsx";

import { hub } from "../hub.ts";

const Step = ({ number, children }: { readonly number: number; readonly children: string }) => (
  <p className="text-pretty">
    <span className="mr-1.5 text-fg-3 tabular-nums">{number}.</span>
    {children}
  </p>
);

interface Props {
  /** What the button says. */
  readonly action: string;
  readonly onDone: (address: Address) => void;
}

/** Takes a token, and does the rest: finds the account, puts the hub there and connects to it. */
export const Cloudflare = ({ action, onDone }: Props) => {
  const [token, setToken] = useState("");
  const [accounts, setAccounts] = useState<ReadonlyArray<CloudflareAccount>>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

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
  const setUp = async (accountId: string) => onDone(await hub.call((rpc) => rpc.SetUpCloudflare({ token, accountId })));
  const start = (event: SubmitEvent) => {
    event.preventDefault();
    void run(async () => {
      const found = await hub.call((rpc) => rpc.ListCloudflareAccounts({ token }));
      const [only] = found;
      if (found.length === 1 && only !== undefined) await setUp(only.id);
      else setAccounts(found);
    });
  };

  return (
    <form className="grid gap-4" onSubmit={start}>
      <div className="grid gap-2">
        <Step number={1}>Open Cloudflare. If you have no account yet, you can make a free one there.</Step>
        <a href={CLOUDFLARE_TOKEN_PAGE} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>
          Open Cloudflare <ExternalLink />
        </a>
      </div>
      <Step number={2}>Everything is filled in. Choose “Continue to summary”, then “Create Token”, and copy the token.</Step>
      <Field
        label="Token"
        type="password"
        required
        autoComplete="off"
        spellCheck={false}
        value={token}
        disabled={busy}
        onChange={(event) => {
          setToken(event.target.value);
          setAccounts([]);
        }}
        hint="It’s saved on this computer only, so new versions of the hub go to Cloudflare by themselves. It can change every Worker in your account."
      />
      {problem !== null && <p role="alert" className="text-pretty text-destructive">{problem}</p>}
      {accounts.length === 0 ? (
        <Button type="submit" size="lg" disabled={busy}>{busy ? "Working on it" : action}</Button>
      ) : (
        <div role="group" aria-label="Accounts" className="grid gap-2">
          <p className="font-medium">Which account?</p>
          {accounts.map(({ id, name }) => (
            <Button key={id} size="lg" variant="outline" disabled={busy} onClick={() => void run(() => setUp(id))}>{name}</Button>
          ))}
        </div>
      )}
      {busy && <p role="status" className="text-pretty text-fg-3">This takes about a minute, and up to three for a new Cloudflare account.</p>}
    </form>
  );
};
