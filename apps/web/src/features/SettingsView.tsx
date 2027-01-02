import type { Agent, Backup, DeviceSettings, Setup, SyncStatus } from "@hub/contracts/rpc";
import { dayOf } from "@hub/domain/days";
import { untilNames } from "@hub/domain/handoff";
import * as Rules from "@hub/domain/rules";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type ComponentProps, type ReactNode } from "react";

import { CopyButton } from "~/components/copy-button.tsx";
import { Modal } from "~/components/form.tsx";
import { KeyHint, KeyList } from "~/components/keys.tsx";
import { Button, buttonVariants } from "~/components/ui/button.tsx";
import { Input } from "~/components/ui/input.tsx";
import { Switch } from "~/components/ui/switch.tsx";

import { desktop, useUpdate, type Update } from "../desktop.ts";
import { isHere, hub, useHubState, useServer, useSnapshot, useToday } from "../hub.ts";
import { clockTime, count, dayLabel, fileSize, relativeDay } from "../ui/format.ts";
import { say, sayProblem } from "../ui/toast.ts";
import { Cloudflare } from "./Cloudflare.tsx";
import { ChooseData, ConnectForm } from "./ConnectForm.tsx";
import { Page, PageTitle } from "./Page.tsx";
import { Domain } from "./Domain.tsx";
import { Machines } from "./Machines.tsx";
import { Phone } from "./Phone.tsx";
import { EnterKey, RotateKey } from "./RotateKey.tsx";
import { Row } from "./SettingsRow.tsx";
import { Shared } from "./ShareDialog.tsx";

/** One topic: a name, and its settings in one bordered list. */
const Group = ({ title, hint, children }: { readonly title: string; readonly hint?: string; readonly children: ReactNode }) => (
  <section className="mt-9 first:mt-0">
    <h2 className="text-md font-semibold">{title}</h2>
    {hint !== undefined && <p className="mt-0.5 text-pretty text-fg-3">{hint}</p>}
    <div className="mt-3 divide-y rounded-lg border">{children}</div>
  </section>
);

const RowInput = (props: ComponentProps<typeof Input>) => <Input spellCheck={false} className="w-60 max-sm:w-full" {...props} />;

interface ChoiceProps<Value extends string> {
  readonly label: string;
  readonly value: Value;
  /** Each value and what it's called. */
  readonly choices: Readonly<Record<Value, string>>;
  readonly onChange: (value: Value) => void;
}

/** One of a few, side by side. */
const Choice = <Value extends string>({ label, value, choices, onChange }: ChoiceProps<Value>) => (
  <div role="radiogroup" aria-label={label} className="flex rounded-md border border-input p-0.5">
    {(Object.keys(choices) as Array<Value>).map((each) => (
      <label key={each} className="grid h-6 place-items-center rounded-[4px] px-2.5 whitespace-nowrap text-fg-3 hover:text-foreground has-checked:bg-selected has-checked:font-medium has-checked:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:h-9 pointer-coarse:px-4">
        <input type="radio" name={label} className="sr-only" checked={value === each} onChange={() => onChange(each)} />
        {choices[each]}
      </label>
    ))}
  </div>
);

type Theme = "system" | "light" | "dark";

const Appearance = () => {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("hub.theme") as Theme | null) ?? "system");
  const choose = (next: Theme) => {
    setTheme(next);
    if (next === "system") {
      localStorage.removeItem("hub.theme");
      delete document.documentElement.dataset["theme"];
    } else {
      localStorage.setItem("hub.theme", next);
      document.documentElement.dataset["theme"] = next;
    }
  };
  return (
    <Row label="Theme">
      <Choice label="Theme" value={theme} choices={{ system: "System", light: "Light", dark: "Dark" }} onChange={choose} />
    </Row>
  );
};

const DesktopOptions = () => {
  const [shortcut, setShortcut] = useState("");
  const [works, setWorks] = useState(true);
  const [atLogin, setAtLogin] = useState(false);
  useEffect(() => {
    void desktop?.getShortcut().then((value) => {
      setShortcut(value.shortcut);
      setWorks(value.works);
    });
    void desktop?.getOpensAtLogin().then(setAtLogin);
  }, []);
  if (desktop === undefined) return null;
  const { setShortcut: save, setOpensAtLogin } = desktop;
  return (
    <>
      <Row
        wide
        label="Shortcut for the capture box"
        htmlFor="shortcut"
        hint={
          works ? undefined : (
            <span className="text-destructive">
              This computer didn’t accept it. Try another one, or set your system’s own shortcut to run the hub with --capture.
            </span>
          )
        }
      >
        <form
          className="flex gap-2 max-sm:w-full"
          onSubmit={(event) => {
            event.preventDefault();
            void save(shortcut).then((ok) => {
              setWorks(ok);
              if (ok) say("Shortcut saved");
            });
          }}
        >
          <RowInput id="shortcut" value={shortcut} onChange={(event) => setShortcut(event.target.value)} />
          <Button type="submit" variant="outline" className="h-8">Save</Button>
        </form>
      </Row>
      <Row label="Start when you log in" hint="So the shortcut always works." htmlFor="at-login">
        <Switch id="at-login" checked={atLogin} onCheckedChange={(value: boolean) => { setAtLogin(value); setOpensAtLogin(value); }} />
      </Row>
    </>
  );
};

const updateText = ({ state, next, problem }: Update): string => {
  if (problem !== null) return problem;
  switch (state) {
    case "off":
      return "This copy doesn’t update by itself.";
    case "checking":
      return "Looking for a new version.";
    case "current":
      return "Up to date.";
    case "downloading":
      return `Downloading version ${next}.`;
    case "ready":
      return `Version ${next} is ready.`;
    case "failed":
      return "Something went wrong.";
  }
};

const Updates = () => {
  const update = useUpdate();
  if (desktop === undefined || update === null) return null;
  const { state, version, problem } = update;
  return (
    <Row
      label={`Version ${version}`}
      hint={<span role="status" className={problem === null ? "" : "text-destructive"}>{updateText(update)}</span>}
    >
      {state === "ready" && <Button onClick={() => desktop?.installUpdate()}>Restart to update</Button>}
      {(state === "current" || state === "failed") && <Button variant="outline" onClick={() => desktop?.checkForUpdate()}>Check for updates</Button>}
    </Row>
  );
};

const ThisComputer = () => {
  const [settings, setSettings] = useState<DeviceSettings | null>(null);
  const [found, setFound] = useState<string | null>(null);
  useEffect(() => {
    hub.call((rpc) => rpc.GetDeviceSettings()).then(setSettings).catch(sayProblem);
  }, []);
  const test = (answer: Promise<string>) => {
    setFound("Checking");
    answer.then(setFound).catch((error: Error) => setFound(error.message));
  };
  if (settings === null) return null;
  const field = (key: keyof DeviceSettings, label: string, hint?: string) => (
    <Row wide label={label} hint={hint} htmlFor={`device-${key}`}>
      <RowInput id={`device-${key}`} value={settings[key]} onChange={(event) => setSettings({ ...settings, [key]: event.target.value })} />
    </Row>
  );
  return (
    <form
      className="divide-y"
      onSubmit={(event) => {
        event.preventDefault();
        hub.call((rpc) => rpc.SaveDeviceSettings(settings)).then(() => say("Saved")).catch(sayProblem);
      }}
    >
      {field("name", "Name", "What your other devices call this one.")}
      {field("editorCommand", "Program for Open code", "For example code, cursor, zed, or t3 app for T3 Code itself.")}
      {field("t3Command", "T3 Code command")}
      {field("t3Model", "Model for new projects in T3 Code", "For projects without a default model, as provider/model. For example claudeAgent/claude-opus-5-6.")}
      <div className="flex min-h-13 flex-wrap items-center justify-end gap-2 px-4 py-2.5">
        {found !== null && <span role="status" className="mr-auto text-fg-3">{found}</span>}
        <Button variant="outline" onClick={() => test(hub.call((rpc) => rpc.CheckT3()).then(({ version }) => `Found ${version}`))}>Test T3 Code</Button>
        <Button variant="outline" onClick={() => test(hub.call((rpc) => rpc.CheckGitHub()).then(({ login }) => `Signed in to GitHub as ${login}`))}>Test GitHub</Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
};

const stateText: Record<SyncStatus["state"], string> = { off: "Off", updating: "Putting this version on Cloudflare", syncing: "Syncing", synced: "Up to date", offline: "Waiting for your hub", problem: "Needs attention" };

/** `onAddress` hears where the home hub is, each time that it's asked. */
const HomeHub = ({ onAddress }: { readonly onAddress: (url: string | null) => void }) => {
  const today = useToday();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [connects, setConnects] = useState(false);
  const [asksToken, setAsksToken] = useState(false);
  const [asksDomain, setAsksDomain] = useState(false);
  const [asksKey, setAsksKey] = useState(false);
  const refresh = useCallback(() => hub.call((rpc) => rpc.GetSyncStatus()).then((found) => {
    setStatus(found);
    onAddress(found.url);
  }), [onAddress]);
  useEffect(() => {
    refresh().catch(sayProblem);
    const timer = setInterval(() => void refresh().catch(() => undefined), 2000);
    return () => clearInterval(timer);
  }, [refresh]);
  const url = status?.url ?? null;
  useEffect(() => {
    if (url !== null) hub.call((rpc) => rpc.GetPhoneLink()).then(setLink).catch(sayProblem);
  }, [url]);
  if (status === null) return null;
  const cloudflare = asksToken && (
    <Modal onClose={() => setAsksToken(false)} title={url === null ? "Set up your hub on Cloudflare" : "Let this computer update your hub"} className="max-w-md">
      <Cloudflare
        action={url === null ? "Put my hub online" : "Save the token"}
        onDone={() => {
          setAsksToken(false);
          say(url === null ? "Your hub is online" : "Saved");
          refresh().catch(sayProblem);
        }}
      />
    </Modal>
  );
  if (status.url === null) {
    return (
      <>
        <Row label="A new hub on Cloudflare" hint="Free, with a Cloudflare account.">
          <Button variant="outline" onClick={() => setAsksToken(true)}>Set it up</Button>
          {cloudflare}
        </Row>
        <Row label="A hub you already have" hint="On Cloudflare, or on another computer of yours.">
          <Button variant="outline" onClick={() => setConnects(true)}>Connect</Button>
          {connects && (
            <Modal onClose={() => setConnects(false)} title="Connect to your hub" className="max-w-md">
              <ConnectForm
                onDone={() => {
                  setConnects(false);
                  say("Connected");
                  refresh().catch(sayProblem);
                }}
              />
            </Modal>
          )}
        </Row>
      </>
    );
  }
  return (
    <>
      <Row
        label={stateText[status.state]}
        hint={
          <span className={status.problem === null ? "" : "text-destructive"}>
            {status.problem ??
              `${status.url.replace("https://", "")}${status.lastSyncedAt === null ? "" : `, last synced ${relativeDay(dayOf(status.lastSyncedAt), today)} at ${clockTime(status.lastSyncedAt)}`}`}
            {status.waiting > 0 && ` ${count(status.waiting, "change")} waiting to be sent.`}
          </span>
        }
      >
        <Button variant="outline" onClick={() => hub.call((rpc) => rpc.DisconnectSync()).then(refresh).catch(sayProblem)}>Disconnect</Button>
      </Row>
      {status.asksAboutData && (
        <div className="px-4 py-3.5">
          <ChooseData choose={(choice) => hub.call((rpc) => rpc.ChooseData({ choice }))} onDone={() => void refresh().catch(sayProblem)} />
        </div>
      )}
      {status.asksForKey && (
        <Row label="Does your hub have a new key?" hint="The device that made it shows it once. A computer that’s still connected copies it for you, here in Settings.">
          <Button variant="outline" onClick={() => setAsksKey(true)}>Enter the new key</Button>
          {asksKey && (
            <EnterKey
              onClose={() => setAsksKey(false)}
              onDone={() => {
                setAsksKey(false);
                say("Connected again");
                refresh().then(() => hub.call((rpc) => rpc.GetPhoneLink())).then(setLink).catch(sayProblem);
              }}
            />
          )}
        </Row>
      )}
      <Row label="Your phone" hint="Shows a code to scan.">
        {/* Asks again, because the hub looks who is at your domain now before it makes a link there. */}
        <Button variant="outline" disabled={link === null} onClick={() => hub.call((rpc) => rpc.GetPhoneLink()).then(setPhone).catch(sayProblem)}>Open on your phone</Button>
      </Row>
      <Row label="Your other computers" hint={`They ask for the address, ${status.url}, and the key.`}>
        {link !== null && <CopyButton text={decodeURIComponent(link.split("#key=")[1] ?? "")} label="Copy key" />}
      </Row>
      {status.onCloudflare && (
        <Row
          label={status.version === null ? "Version on Cloudflare" : `Version ${status.version} on Cloudflare`}
          hint={status.updates ? "This computer puts new versions there by itself." : "Another computer puts new versions there."}
        >
          {status.updates && (
            <Button
              variant="outline"
              disabled={status.state === "updating"}
              onClick={() => hub.call((rpc) => rpc.UpdateCloudflare()).then(() => say("It’s on Cloudflare")).catch(sayProblem)}
            >
              Put it there again
            </Button>
          )}
          <Button variant="outline" onClick={() => setAsksToken(true)}>{status.updates ? "New token" : "Do it from here"}</Button>
          {cloudflare}
        </Row>
      )}
      {status.onCloudflare && (
        <Row
          label="Your own domain"
          hint={
            status.usesFallback ? (
              <span className="text-destructive">{status.url.replace("https://", "")} doesn’t lead to your hub now. Your computers use its other address until it does.</span>
            ) : status.ownDomain ? (
              "Your computers, phones and agents find the hub there. Keep it renewed: whoever takes it over could trick a phone."
            ) : status.updates ? (
              "Find the hub at a name like hub.example.com. The domain has to be in the same Cloudflare account."
            ) : (
              "The computer that puts new versions there can set this up."
            )
          }
        >
          {status.ownDomain && status.updates && (
            <Button variant="outline" onClick={() => hub.call((rpc) => rpc.RemoveDomain()).then(refresh).then(() => say("The hub has its old address again")).catch(sayProblem)}>Stop using it</Button>
          )}
          {!status.ownDomain && status.updates && <Button variant="outline" onClick={() => setAsksDomain(true)}>Use a domain</Button>}
          {asksDomain && (
            <Domain
              onClose={() => setAsksDomain(false)}
              onDone={() => {
                setAsksDomain(false);
                say("Your hub has a new address");
                refresh().catch(sayProblem);
              }}
            />
          )}
        </Row>
      )}
      {phone !== null && <Phone link={phone} onClose={() => setPhone(null)} />}
    </>
  );
};

/** How the hub on this computer runs, and who gets to it: your browser, agents, and your other devices. */
const Reach = ({ setup, setSetup }: { readonly setup: Setup | null; readonly setSetup: (setup: Setup) => void }) => {
  const [phone, setPhone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hub.call((rpc) => rpc.GetSetup()).then(setSetup).catch(sayProblem);
  }, [setSetup]);
  if (setup === null) return null;
  const { background, local, hosting, plain, followsT3 } = setup;
  const change = (run: Parameters<typeof hub.call<Setup, unknown>>[0]) => {
    setBusy(true);
    void hub.call(run).then(setSetup).catch(sayProblem).finally(() => setBusy(false));
  };
  /** Asks first when it closes the way that this very browser came in. */
  const closes = (origins: ReadonlyArray<string | null>) =>
    desktop === undefined && origins.includes(window.location.origin) && !window.confirm("You’re using the hub through this address, so it stops working here. You can only turn it on again at the computer itself. Turn it off?");
  const localOrigins = ["localhost", "127.0.0.1"].map((host) => `http://${host}:${local.port}`);
  const followT3 = async (on: boolean) => {
    if (on) {
      const { added, linked } = await hub.call((rpc) => rpc.ImportT3Projects());
      const found = [...added, ...linked];
      say(found.length === 0 ? "T3 Code has no projects that are new here" : `Added from T3 Code: ${found.join(", ")}`);
    }
    setSetup(await hub.call((rpc) => rpc.FollowT3({ on })));
  };
  return (
    <>
      <Row label="Add projects from T3 Code" hint="The ones it has on this computer, and new ones as they come. What you delete here stays away." htmlFor="follows-t3">
        <Switch id="follows-t3" checked={followsT3} disabled={busy} onCheckedChange={(on: boolean) => { setBusy(true); void followT3(on).catch(sayProblem).finally(() => setBusy(false)); }} />
      </Row>
      {background.supported && (
        <Row
          label="Keep running in the background"
          hint={desktop === undefined ? "From login on, also without the app." : "From login on, and after you quit the app. Otherwise the hub stops with the app."}
          htmlFor="background"
        >
          <Switch id="background" checked={background.on} disabled={busy} onCheckedChange={(on: boolean) => change((rpc) => rpc.SetBackground({ on }))} />
        </Row>
      )}
      <Row
        label="Browser and agents on this computer"
        hint={local.on ? `They find the hub at http://localhost:${local.port}. The app doesn’t need this.` : hosting.on ? `Off, but port ${local.port} is open on this computer while you host it for your other devices.` : "Opens a port that only this computer can reach. The app doesn’t need it."}
        htmlFor="local"
      >
        <Switch id="local" checked={local.on} disabled={busy} onCheckedChange={(on: boolean) => (on || !closes(hosting.on ? [] : localOrigins)) && change((rpc) => rpc.SetLocalPort({ on }))} />
      </Row>
      {desktop !== undefined && (
        <Row label="Use it in your browser" hint="Opens the hub there and signs you in. This turns the setting above on.">
          <Button
            variant="outline"
            onClick={() => {
              desktop?.openInBrowser();
              setSetup({ ...setup, local: { ...local, on: true } });
            }}
          >
            Open in your browser
          </Button>
        </Row>
      )}
      <Row
        label="Host it for my other devices"
        hint="Through Tailscale, with HTTPS, while this computer is on. Whoever has the key can open your hub and run programs on this computer."
        htmlFor="hosting"
      >
        <Switch id="hosting" checked={hosting.on} disabled={busy} onCheckedChange={(on: boolean) => (on || !closes([hosting.address])) && change((rpc) => rpc.SetHosting({ on }))} />
      </Row>
      {hosting.on && (
        <Row wide label="Address" hint={hosting.problem === null ? hosting.address : <span className="text-destructive">{hosting.problem}</span>}>
          {hosting.address !== null && <Button variant="outline" onClick={() => setPhone(true)}>Open on your phone</Button>}
          {hosting.key !== null && <CopyButton text={hosting.key} label="Copy key" />}
        </Row>
      )}
      {plain.on && (
        <Row
          wide
          label="The old way in is still open"
          hint={`Without HTTPS, at ${plain.addresses.join(", ") || "no address now"}. A later version closes it. Turn on the setting above: computers then move by themselves, and phones when they scan the new code.`}
        >
          <Button variant="outline" disabled={busy} onClick={() => closes(plain.addresses) || change((rpc) => rpc.ClosePlain())}>Close it now</Button>
        </Row>
      )}
      {phone && hosting.address !== null && <Phone link={`${hosting.address}/#key=${encodeURIComponent(hosting.key ?? "")}`} onClose={() => setPhone(false)} />}
    </>
  );
};

interface AgentAddress {
  readonly label: string;
  readonly url: string;
}
/** The desktop app's own address leads nowhere, and another one may be there for everyone. */
const agentAddresses = ({ local, hosting }: Setup, home: string | null): ReadonlyArray<AgentAddress> => {
  const everywhere = home ?? hosting.address;
  return [
    ...(everywhere === null ? [] : [{ label: "From anywhere", url: everywhere }]),
    ...(local.on ? [{ label: "On this computer", url: `http://localhost:${local.port}` }] : []),
  ];
};
/** The address of a hub that is on Cloudflare itself. */
const CloudAgents = () => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    hub.serverInfo().then(({ address }) => setUrl(address ?? window.location.origin)).catch(sayProblem);
  }, []);
  return <Agents addresses={url === null ? null : [{ label: "Address", url }]} />;
};

/** Without addresses they aren't known yet. */
const Agents = ({ addresses }: { readonly addresses: ReadonlyArray<AgentAddress> | null }) => {
  const today = useToday();
  const [agents, setAgents] = useState<ReadonlyArray<Agent>>([]);
  const refresh = useCallback(() => hub.call((rpc) => rpc.ListAgents()).then(setAgents), []);
  useEffect(() => {
    refresh().catch(sayProblem);
  }, [refresh]);
  return (
    <>
      {addresses?.length === 0 && <Row label="Address" hint="None yet. Turn on “Browser and agents on this computer” above, or connect to a home hub." />}
      {addresses?.map(({ label, url }) => <Row key={label} label={label} hint={`${url}/mcp`}><CopyButton text={`${url}/mcp`} /></Row>)}
      {agents.map(({ id, name, place, usedAt }) => (
        <Row key={id} label={name} hint={`From ${place}. Last used ${relativeDay(dayOf(usedAt), today)}.`}>
          <Button
            variant="outline"
            aria-label={`Remove ${name}`}
            onClick={() => hub.call((rpc) => rpc.RemoveAgent({ id })).then(refresh).then(() => say(`${name} can’t use your hub any more`)).catch(sayProblem)}
          >
            Remove
          </Button>
        </Row>
      ))}
    </>
  );
};

const Backups = () => {
  const today = useToday();
  const [backups, setBackups] = useState<ReadonlyArray<Backup> | null>(null);
  const [asking, setAsking] = useState<Backup | null>(null);
  const refresh = useCallback(() => hub.call((rpc) => rpc.ListBackups()).then(setBackups), []);
  useEffect(() => {
    refresh().catch(() => setBackups([]));
  }, [refresh]);
  return (
    <>
      <Row label="Export everything" hint="One folder per project, with documents as Markdown and tasks as a spreadsheet.">
        <a href="/api/export" download className={buttonVariants({ variant: "outline" })}>Export</a>
      </Row>
      <Row label="Copies" hint="Saved every night, and the last 30 are kept. Pictures aren’t included.">
        <Button variant="outline" onClick={() => hub.call((rpc) => rpc.BackUpNow()).then(refresh).then(() => say("Backed up")).catch(sayProblem)}>Back up now</Button>
      </Row>
      {backups !== null && backups.length > 0 && (
        <ul className="max-h-60 overflow-y-auto py-1">
          {backups.map((backup) => (
            <li key={backup.name} className="flex h-9 items-center gap-3 px-4 hover:bg-hover pointer-coarse:h-12">
              <span className="flex-1 tabular-nums">{dayLabel(dayOf(backup.at), today)}, {clockTime(backup.at)}</span>
              <span className="text-xs text-fg-3 tabular-nums">{fileSize(backup.size)}</span>
              <Button size="sm" variant="ghost" onClick={() => setAsking(backup)}>Restore</Button>
            </li>
          ))}
        </ul>
      )}
      {asking !== null && (
        <Modal onClose={() => setAsking(null)} title="Restore this copy?">
          <p className="text-pretty text-fg-2">Everything in the copy goes back to how it was then. Things you’ve added since stay. Current documents are kept under Older versions.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setAsking(null)}>Cancel</Button>
            <Button
              onClick={() => {
                const { name } = asking;
                setAsking(null);
                hub.call((rpc) => rpc.RestoreBackup({ name })).then(({ restored }) => say(restored === 0 ? "Nothing was different" : `Restored ${count(restored, "thing")}`)).catch(sayProblem);
              }}
            >
              Restore
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
};

export const SettingsView = () => {
  const state = useHubState();
  const server = useServer();
  const { connection } = useSnapshot();
  const settings = Rules.settingsOf(state);
  // Both change here, and the parts below show addresses that depend on them.
  const [setup, setSetup] = useState<Setup | null>(null);
  const [home, setHome] = useState<string | null | undefined>(undefined);
  // What shows the key or who has it has to ask again after a new one.
  const [keys, setKeys] = useState(0);
  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      <div className="mx-auto max-w-160 px-6 pt-8 pb-16 max-md:px-4 max-md:pt-5">
        <Group title="General">
          <Row label="Three tasks at most in Today" hint="When it’s full, it asks which task goes back." htmlFor="limit">
            <Switch id="limit" checked={settings.todayLimit !== null} onCheckedChange={(on: boolean) => hub.act(Rules.editSettings(state, { todayLimit: on ? 3 : null }))} />
          </Row>
          <Row label="Ask about quiet projects" hint="After 21 days without a finished task, commit or document." htmlFor="quiet">
            <Switch id="quiet" checked={settings.asksAboutQuietProjects} onCheckedChange={(on: boolean) => hub.act(Rules.editSettings(state, { asksAboutQuietProjects: on }))} />
          </Row>
          <Row wide label="How far an agent goes on its own" hint={<>For <KeyHint of="t3Full" /> and <KeyHint of="t3FullWorktree" />. A full send merges the pull request, a full stop leaves that to you.</>}>
            <Choice label="How far an agent goes on its own" value={settings.goesUntil} choices={untilNames} onChange={(goesUntil) => hub.act(Rules.editSettings(state, { goesUntil }))} />
          </Row>
          <Appearance />
          <DesktopOptions />
          <Updates />
        </Group>
        {connection === "online" && <Group title="Machines" hint="The computers that run your hub. T3 Code can work on each of them."><Machines /></Group>}
        {server?.kind === "device" && connection === "online" && (
          <>
            <Group {...(isHere ? { title: "This computer" } : { title: server.name, hint: "You’re looking at the hub on that computer, so these settings are about it." })}><ThisComputer /><Reach key={keys} setup={setup} setSetup={setSetup} /></Group>
            <Group title="Your home hub" hint="Your phone and all your computers sync with it. It can be on Cloudflare, or on a computer of yours that stays on."><HomeHub key={keys} onAddress={setHome} /></Group>
          </>
        )}
        {connection === "online" && (
          <Group title="Agents" hint="Claude, Codex and others can use your tasks, projects and documents over MCP. Give them this address; the hub then asks you.">
            {server?.kind === "cloud" ? <CloudAgents key={keys} /> : <Agents key={keys} addresses={setup === null || home === undefined ? null : agentAddresses(setup, home)} />}
          </Group>
        )}
        {connection === "online" && <Group title="Shared documents"><Shared key={home ?? ""} /></Group>}
        {connection === "online" && <Group title="Backup and export"><Backups /></Group>}
        <Group title="Keyboard">
          <div className="px-4 pt-3.5"><KeyList /></div>
        </Group>
        <Group title="More">
          <Row label="Bin" hint="What you deleted in the last 30 days."><Link to="/bin" className={buttonVariants({ variant: "outline" })}>Open</Link></Row>
          {connection === "online" && <RotateKey server={server} onDone={() => setKeys((count) => count + 1)} />}
          {desktop === undefined && (
            <Row label="Sign out" hint="Removes the hub’s copy from this browser.">
              <Button variant="outline" onClick={() => void hub.signOut().then(() => window.location.replace("/"))}>Sign out</Button>
            </Row>
          )}
        </Group>
      </div>
    </Page>
  );
};
