import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button.tsx";
import { Input } from "~/components/ui/input.tsx";

import { hub } from "../hub.ts";

const messages = { "wrong-key": "That key isn’t right.", unreachable: "Couldn’t reach the hub. Try again." } as const;

/** A link from the computer carries the key after `#`, which browsers never send to a server. */
export const takeKeyFromLink = (): string | undefined => {
  const key = new URLSearchParams(window.location.hash.slice(1)).get("key");
  if (key === null) return undefined;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return key;
};

export const SignIn = () => {
  const [problem, setProblem] = useState<keyof typeof messages | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <main className="grid min-h-full place-items-center p-6">
      <form
        className="w-full max-w-72"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setProblem(null);
          void hub.signIn(input.current?.value.trim() ?? "").then((result) => {
            if (result === "ok") window.location.reload();
            else setProblem(result);
            setBusy(false);
          });
        }}
      >
        <img src="/icon.svg" alt="" className="size-10" />
        <h1 className="mt-5 text-title font-semibold tracking-[-0.018em]">Open your hub</h1>
        <p className="mt-1 mb-5 text-pretty text-fg-3">Scan the code in the hub’s settings on your computer, or type the key here.</p>
        <label className="font-medium">Key<Input ref={input} type="password" autoComplete="current-password" required className="mt-1.5" /></label>
        {problem !== null && <p role="alert" className="mt-2 text-destructive">{messages[problem]}</p>}
        <Button type="submit" className="mt-3 h-8 w-full" disabled={busy}>Open</Button>
      </form>
    </main>
  );
};
