import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button.tsx";

import { hub } from "../hub.ts";

const question = () => ({ origin: window.location.origin, query: window.location.search.slice(1) });

/** An agent wants to come in. If you weren't signed in, the hub asked for the key before this. */
export const ConnectView = () => {
  const [agent, setAgent] = useState<{ readonly name: string; readonly place: string; readonly refuseUrl: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hub.call((rpc) => rpc.DescribeAgent(question())).then(setAgent).catch((error: Error) => setProblem(error.message));
  }, []);
  const allow = () => {
    setBusy(true);
    hub
      .call((rpc) => rpc.AllowAgent(question()))
      .then(({ url }) => window.location.assign(url))
      .catch((error: Error) => {
        setProblem(error.message);
        setBusy(false);
      });
  };
  if (agent === null && problem === null) return null;
  return (
    <main className="grid min-h-full place-items-center p-6">
      <div className="w-full max-w-80">
        <img src="/icon.svg" alt="" className="size-10" />
        {agent === null ? (
          <h1 className="mt-5 text-title font-semibold tracking-[-0.018em]">This agent can’t come in</h1>
        ) : (
          <>
            <h1 className="mt-5 text-title font-semibold tracking-[-0.018em] wrap-anywhere">Let {agent.name} use your hub?</h1>
            <p className="mt-1 text-pretty text-fg-3">It can read and change your tasks, projects and documents. It can’t change settings or start work in T3 Code.</p>
            <p className="mt-3 text-pretty text-fg-3">The answer goes to <strong className="font-medium text-foreground wrap-anywhere">{agent.place}</strong>. Only allow it if you have just connected the hub there.</p>
          </>
        )}
        {problem !== null && <p role="alert" className="mt-3 text-pretty text-destructive">{problem}</p>}
        {agent !== null && (
          <div className="mt-5 grid grid-cols-2 gap-2">
            <Button variant="outline" className="h-8" onClick={() => window.location.assign(agent.refuseUrl)}>Don’t allow</Button>
            <Button className="h-8" disabled={busy} onClick={allow}>Allow</Button>
          </div>
        )}
      </div>
    </main>
  );
};
