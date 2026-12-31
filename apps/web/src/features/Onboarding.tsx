import type { Setup } from "@hub/contracts/rpc";
import { ArrowLeft, ChevronRight, Cloud, Link2, Monitor, Share2, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { CopyButton } from "~/components/copy-button.tsx";
import { Field } from "~/components/form.tsx";
import { Button } from "~/components/ui/button.tsx";

import { desktop } from "../desktop.ts";
import { finishFirstStart, hub } from "../hub.ts";
import { Phone } from "./Phone.tsx";

type Step = "where" | "new" | "connect" | "host" | "background" | "ready";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const Problem = ({ text }: { readonly text: string | null }) =>
  text === null ? null : <p role="alert" className="text-pretty text-destructive">{text}</p>;

interface ScreenProps {
  readonly title: string;
  readonly text: string;
  readonly onBack?: (() => void) | undefined;
  readonly children: ReactNode;
}

const Screen = ({ title, text, onBack, children }: ScreenProps) => {
  const heading = useRef<HTMLHeadingElement>(null);
  // Tells a screen reader that the page changed, and lets Tab start at its top.
  useEffect(() => heading.current?.focus(), []);
  return (
    <main className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex min-h-full max-w-120 flex-col justify-center px-6 py-12">
        <div className="mb-5 flex h-10 items-center justify-between">
          <img src="/icon.svg" alt="" className="size-10" />
          {onBack !== undefined && <Button variant="ghost" onClick={onBack}><ArrowLeft /> Back</Button>}
        </div>
        <h1 ref={heading} tabIndex={-1} className="text-title font-semibold tracking-[-0.018em] text-balance outline-none">{title}</h1>
        <p className="mt-1 mb-6 text-pretty text-fg-3">{text}</p>
        {children}
      </div>
    </main>
  );
};

interface ChoiceProps {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly hint: string;
  readonly onChoose: () => void;
}

const Choice = ({ icon: Icon, title, hint, onChoose }: ChoiceProps) => (
  <button
    type="button"
    onClick={onChoose}
    className="flex w-full items-center gap-3.5 px-4 py-3 text-left outline-none first:rounded-t-lg last:rounded-b-lg hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
  >
    <Icon size={18} strokeWidth={1.75} className="shrink-0 text-fg-3" />
    <span className="min-w-0 flex-1">
      <span className="block font-medium">{title}</span>
      <span className="block text-xs text-pretty text-fg-3">{hint}</span>
    </span>
    <ChevronRight size={16} className="shrink-0 text-fg-4" />
  </button>
);

const Connect = ({ initialKey = "", onDone }: { readonly initialKey?: string; readonly onDone: () => void }) => {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setProblem(null);
        hub
          .call((rpc) => rpc.ConnectSync({ url: String(form.get("url")), key: String(form.get("key")) }))
          .then(onDone)
          .catch((error: unknown) => setProblem(messageOf(error)))
          .finally(() => setBusy(false));
      }}
    >
      <Field label="Address" name="url" required spellCheck={false} placeholder="https://hub.you.workers.dev" />
      <Field label="Key" name="key" type="password" required autoComplete="off" defaultValue={initialKey} />
      <Problem text={problem} />
      <Button type="submit" size="lg" disabled={busy}>{busy ? "Connecting" : "Connect"}</Button>
    </form>
  );
};

const newKey = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const Command = ({ label, text, children }: { readonly label: string; readonly text: string; readonly children?: ReactNode }) => (
  <li>
    <p className="mb-1.5 font-medium">{label}</p>
    <div className="flex items-start gap-2 rounded-md border bg-group py-1.5 pr-1.5 pl-3">
      <pre className="min-w-0 flex-1 self-center overflow-x-auto font-mono text-xs leading-5">{text}</pre>
      <CopyButton text={text} />
    </div>
    {children}
  </li>
);

const NewOnCloudflare = ({ hubKey, onDone }: { readonly hubKey: string; readonly onDone: () => void }) => (
  <>
    <ol className="mb-6 grid gap-4">
      <Command label="1. Sign in to Cloudflare and make a place for pictures" text={"cd apps/worker\npnpm wrangler login\npnpm wrangler r2 bucket create hub-objects"} />
      <Command label="2. Set the key. Run this, and paste the key when it asks" text="pnpm wrangler secret put HUB_KEY">
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className="text-xs text-pretty text-fg-3">We made a key for you. Keep it in your password manager: it opens everything in the hub.</p>
          <CopyButton text={hubKey} label="Copy key" />
        </div>
      </Command>
      <Command label="3. Put the hub online. It prints your address" text={"cd ../..\npnpm cloud:deploy"} />
    </ol>
    <Connect initialKey={hubKey} onDone={onDone} />
  </>
);

const Host = ({ onDone }: { readonly onDone: () => void }) => {
  const [sharing, setSharing] = useState<Setup["sharing"] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  const [address] = sharing?.addresses ?? [];
  if (sharing === null) {
    return (
      <div className="grid gap-4">
        <Problem text={problem} />
        <Button
          size="lg"
          onClick={() => void hub.call((rpc) => rpc.SetSharing({ on: true })).then((setup) => setSharing(setup.sharing)).catch((error: unknown) => setProblem(messageOf(error)))}
        >
          Let my devices in
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-4">
      {address === undefined ? (
        <p className="text-pretty">This computer isn’t in a private network now. The hub opens as soon as it is, and Settings shows the address.</p>
      ) : (
        <div className="divide-y rounded-lg border">
          {sharing.addresses.map((item) => (
            <div key={item} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0 truncate font-mono text-xs">{item}</span>
              <CopyButton text={item} />
            </div>
          ))}
          <div className="flex items-center justify-between gap-3 px-4 py-2.5">
            <span>Your other devices also ask for the key.</span>
            <CopyButton text={sharing.key ?? ""} label="Copy key" />
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-2.5">
            <span>On your phone, scan a code instead.</span>
            <Button variant="outline" onClick={() => setPhone(true)}>Show code</Button>
          </div>
        </div>
      )}
      <Button size="lg" onClick={onDone}>Continue</Button>
      {phone && address !== undefined && <Phone link={`${address}/#key=${encodeURIComponent(sharing.key ?? "")}`} onClose={() => setPhone(false)} />}
    </div>
  );
};

/** What the hub asks when it opens for the first time. Settings has all of it too. */
const Onboarding = () => {
  const [step, setStep] = useState<Step>("where");
  const [canStayOn, setCanStayOn] = useState(false);
  const [hubKey] = useState(newKey);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hub.call((rpc) => rpc.GetSetup()).then(({ background }) => setCanStayOn(background.supported)).catch(() => undefined);
  }, []);

  const finish = () => void finishFirstStart().catch((error: unknown) => setProblem(messageOf(error)));
  const afterBackground = () => (desktop === undefined ? finish() : setStep("ready"));
  const next = () => (canStayOn ? setStep("background") : afterBackground());
  const back = () => setStep("where");
  // Going back means choosing something else, so close what this step may have opened.
  const leaveHost = () => {
    hub.call((rpc) => rpc.SetSharing({ on: false })).catch(() => undefined);
    back();
  };

  if (step === "where") {
    return (
      <Screen key={step} title="Where should your hub be?" text="Everything also stays on this computer and works offline. You can change this later in Settings.">
        <div className="divide-y rounded-lg border">
          <Choice icon={Monitor} title="Only on this computer" hint="Nothing to set up." onChoose={next} />
          <Choice icon={Cloud} title="Set up a new one on Cloudflare" hint="For your phone and other computers, from anywhere. Needs a Cloudflare account." onChoose={() => setStep("new")} />
          <Choice icon={Link2} title="Connect to a hub I already have" hint="On Cloudflare, or on another computer of yours." onChoose={() => setStep("connect")} />
          <Choice icon={Share2} title="Host it here for my other devices" hint="Over your home network or Tailscale, while this computer is on." onChoose={() => setStep("host")} />
        </div>
        <div className="mt-4"><Problem text={problem} /></div>
      </Screen>
    );
  }
  if (step === "new") {
    return (
      <Screen key={step} onBack={back} title="Set up your hub on Cloudflare" text="Run these in a terminal, in your copy of the hub’s code. Cloudflare asks for a payment method to turn on R2, also for its free allowance.">
        <NewOnCloudflare hubKey={hubKey} onDone={next} />
      </Screen>
    );
  }
  if (step === "connect") {
    return (
      <Screen key={step} onBack={back} title="Connect to your hub" text="A computer that already uses it shows the address in Settings. The key is the one you set on Cloudflare, or the one that the computer hosting it shows.">
        <Connect onDone={next} />
      </Screen>
    );
  }
  if (step === "host") {
    return (
      <Screen key={step} onBack={leaveHost} title="Host your hub on this computer" text="Your other devices reach it while this computer is on. The connection isn’t encrypted by itself, so use a network you trust. Whoever has the key can open your hub and run programs here.">
        <Host onDone={next} />
      </Screen>
    );
  }
  if (step === "background") {
    const keepRunning = () => {
      setBusy(true);
      setProblem(null);
      hub
        .call((rpc) => rpc.SetBackground({ on: true }))
        .then(afterBackground)
        .catch((error: unknown) => setProblem(messageOf(error)))
        .finally(() => setBusy(false));
    };
    return (
      <Screen key={step} title="Keep the hub running in the background?" text="It then starts when you log in. You can use it in your browser, and tasks go to T3 Code, also while the app is closed.">
        <div className="grid gap-2">
          <Problem text={problem} />
          <Button size="lg" disabled={busy} onClick={keepRunning}>{busy ? "Turning it on" : "Keep it running"}</Button>
          <Button size="lg" variant="ghost" disabled={busy} onClick={afterBackground}>Not now</Button>
        </div>
      </Screen>
    );
  }
  return (
    <Screen key={step} title="Your hub is ready" text="Use it here, in your browser, or both. They show the same.">
      <div className="grid gap-2">
        <Problem text={problem} />
        <Button size="lg" onClick={finish}>Start here</Button>
        <Button size="lg" variant="outline" onClick={() => { desktop?.openInBrowser(); finish(); }}>Open in my browser</Button>
      </div>
    </Screen>
  );
};

export default Onboarding;
