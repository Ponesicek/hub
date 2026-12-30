import type { Backup, DeviceSettings, SyncStatus } from "@hub/contracts/rpc";
import { dayOf } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import { Link } from "@tanstack/react-router";
import makeQrCode from "qrcode-generator";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { desktop } from "../desktop.ts";
import { hub, useHubState, useServer, useSnapshot, useToday } from "../hub.ts";
import { Button, buttonClass, Key } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { clockTime, count, fileSize, relativeDay } from "../ui/format.ts";
import { Switch } from "../ui/Switch.tsx";
import { say, sayProblem } from "../ui/Toast.tsx";
import { Page } from "./Page.tsx";

const Group = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <section className="mt-10 first:mt-0">
    <h2 className="mb-2 text-xl font-bold">{title}</h2>
    {children}
  </section>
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
    <fieldset className="flex items-center justify-between gap-6 py-1">
      <legend className="float-left font-semibold">Theme</legend>
      <div className="flex rounded-xl border border-line p-0.5">
        {(["system", "light", "dark"] as const).map((value) => (
          <label key={value} className="grid min-h-9 cursor-pointer place-items-center rounded-lg px-3 has-checked:bg-strong has-checked:font-semibold has-checked:text-on-strong has-focus-visible:outline-2 has-focus-visible:outline-focus">
            <input type="radio" name="theme" className="sr-only" checked={theme === value} onChange={() => choose(value)} />
            {value === "system" ? "System" : value === "light" ? "Light" : "Dark"}
          </label>
        ))}
      </div>
    </fieldset>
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
      <form
        className="py-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save(shortcut).then((ok) => {
            setWorks(ok);
            if (ok) say("Shortcut saved");
          });
        }}
      >
        <label className="font-semibold" htmlFor="shortcut">Shortcut for the capture box</label>
        <div className="mt-1 flex gap-2">
          <input id="shortcut" value={shortcut} onChange={(event) => setShortcut(event.target.value)} spellCheck={false} className="field" />
          <Button type="submit">Save</Button>
        </div>
        {!works && (
          <p className="mt-1.5 text-sm text-pretty text-danger">
            This computer didn’t accept that shortcut. Try another one, or set your system’s own shortcut to run the hub with --capture.
          </p>
        )}
      </form>
      <Switch checked={atLogin} onChange={(value) => { setAtLogin(value); setOpensAtLogin(value); }} hint="So the shortcut always works.">Start when you log in</Switch>
    </>
  );
};

const ThisComputer = () => {
  const [settings, setSettings] = useState<DeviceSettings | null>(null);
  const [t3, setT3] = useState<string | null>(null);
  useEffect(() => {
    hub.call((rpc) => rpc.GetDeviceSettings()).then(setSettings).catch(sayProblem);
  }, []);
  const checkT3 = () => {
    setT3("Checking");
    hub.call((rpc) => rpc.CheckT3()).then(({ version }) => setT3(`Found ${version}`)).catch((error: Error) => setT3(error.message));
  };
  if (settings === null) return null;
  const field = (key: keyof DeviceSettings, label: string, hint?: string) => (
    <label className="block font-semibold">
      {label}
      <input value={settings[key]} onChange={(event) => setSettings({ ...settings, [key]: event.target.value })} spellCheck={false} className="field mt-1 font-normal" />
      {hint !== undefined && <span className="mt-1 block text-sm font-normal text-muted">{hint}</span>}
    </label>
  );
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        hub.call((rpc) => rpc.SaveDeviceSettings(settings)).then(() => say("Saved")).catch(sayProblem);
      }}
    >
      {field("name", "Name", "What your other devices call this one.")}
      {field("editorCommand", "Program for Open code", "For example code, cursor, zed, or t3 app for T3 Code itself.")}
      {field("t3Command", "T3 Code command")}
      {field("t3Model", "Model for new projects in T3 Code", "Used when a project has no default model there. Write provider/model, for example claudeAgent/claude-opus-5-6.")}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" look="strong">Save</Button>
        <Button onClick={checkT3}>Test T3 Code</Button>
        {t3 !== null && <span role="status" className="text-muted">{t3}</span>}
      </div>
    </form>
  );
};

const stateText: Record<SyncStatus["state"], string> = { off: "Off", syncing: "Syncing", synced: "Up to date", offline: "Waiting for the cloud", problem: "Needs attention" };

const Phone = ({ link, onClose }: { readonly link: string; readonly onClose: () => void }) => {
  const code = makeQrCode(0, "M");
  code.addData(link);
  code.make();
  return (
    <Dialog open onClose={onClose} title="Open the hub on your phone">
      <p className="text-pretty text-muted">Scan this with your phone’s camera. The code contains your key, so don’t show it to anyone else.</p>
      <img src={code.createDataURL(8, 16)} alt="Code to scan with your phone" className="mx-auto my-4 w-64 rounded-xl [image-rendering:pixelated]" />
      <p className="text-pretty text-muted">Then choose “Add to Home screen” in the browser’s menu. On Android, the hub also shows up when you share something.</p>
    </Dialog>
  );
};

const Cloud = () => {
  const today = useToday();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => hub.call((rpc) => rpc.GetSyncStatus()).then(setStatus), []);
  useEffect(() => {
    refresh().catch(sayProblem);
    const timer = setInterval(() => void refresh().catch(() => undefined), 2000);
    return () => clearInterval(timer);
  }, [refresh]);
  if (status === null) return null;
  if (status.url === null) {
    return (
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setBusy(true);
          hub
            .call((rpc) => rpc.ConnectSync({ url: String(form.get("url")), key: String(form.get("key")) }))
            .then(refresh)
            .then(() => say("Connected"))
            .catch(sayProblem)
            .finally(() => setBusy(false));
        }}
      >
        <p className="max-w-prose text-pretty text-muted">
          Put the hub on Cloudflare to use it on your phone and keep several computers the same. The project’s README has the steps. Without it, everything stays on this computer.
        </p>
        <label className="font-semibold">Address<input name="url" required spellCheck={false} placeholder="https://hub.your-name.workers.dev" className="field mt-1 font-normal" /></label>
        <label className="font-semibold">Key<input name="key" type="password" required autoComplete="off" className="field mt-1 font-normal" /></label>
        <div><Button type="submit" look="strong" disabled={busy}>{busy ? "Connecting" : "Connect"}</Button></div>
      </form>
    );
  }
  return (
    <>
      <p className="font-semibold">{stateText[status.state]}</p>
      <p className={status.problem === null ? "text-muted" : "text-danger"}>
        {status.problem ??
          `${status.url.replace("https://", "")}${status.lastSyncedAt === null ? "" : `, last synced ${relativeDay(dayOf(status.lastSyncedAt), today)} at ${clockTime(status.lastSyncedAt)}`}`}
      </p>
      {status.waiting > 0 && <p className="text-muted">{count(status.waiting, "change")} waiting to be sent.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button onClick={() => hub.call((rpc) => rpc.GetPhoneLink()).then(setPhone).catch(sayProblem)}>Open on your phone</Button>
        <Button look="quiet" onClick={() => hub.call((rpc) => rpc.DisconnectSync()).then(refresh).catch(sayProblem)}>Disconnect</Button>
      </div>
      {phone !== null && <Phone link={phone} onClose={() => setPhone(null)} />}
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
      <p className="max-w-prose text-pretty text-muted">A copy is saved every night and the last 30 are kept. Pictures aren’t in the copies.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button onClick={() => hub.call((rpc) => rpc.BackUpNow()).then(refresh).then(() => say("Backed up")).catch(sayProblem)}>Back up now</Button>
        <a href="/api/export" download className={buttonClass()}>Export everything</a>
      </div>
      {backups !== null && backups.length > 0 && (
        <ul className="mt-4 max-h-72 overflow-y-auto">
          {backups.map((backup) => (
            <li key={backup.name} className="flex min-h-11 items-center gap-3 rounded-lg px-2 hover:bg-hover">
              <span className="flex-1">{relativeDay(dayOf(backup.at), today)}, {clockTime(backup.at)}</span>
              <span className="text-sm text-muted">{fileSize(backup.size)}</span>
              <Button size="small" look="quiet" onClick={() => setAsking(backup)}>Restore</Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={asking !== null} onClose={() => setAsking(null)} title="Restore this copy?">
        <p className="text-pretty text-muted">Everything in the copy goes back to how it was then. Things you’ve added since stay. Current notes are kept under Older versions.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button look="quiet" onClick={() => setAsking(null)}>Cancel</Button>
          <Button
            look="strong"
            onClick={() => {
              const name = asking?.name ?? "";
              setAsking(null);
              hub.call((rpc) => rpc.RestoreBackup({ name })).then(({ restored }) => say(restored === 0 ? "Nothing was different" : `Restored ${count(restored, "thing")}`)).catch(sayProblem);
            }}
          >
            Restore
          </Button>
        </div>
      </Dialog>
    </>
  );
};

const shortcuts: ReadonlyArray<readonly [keys: ReadonlyArray<string>, what: string]> = [
  [["Ctrl", "Shift", "Space"], "Add something"],
  [["Ctrl", "K"], "Search and commands"],
  [["Ctrl", "Z"], "Undo"],
  [["↑", "↓"], "Move between tasks"],
  [["Enter"], "Open a task"],
  [["Space"], "Done"],
  [["T"], "Put in Today"],
  [["A"], "Give to T3 Code"],
  [["B"], "Put back in Next"],
  [["Del"], "Delete"],
  [["Ctrl", "Enter"], "In a note: turn the line into a task"],
];

export const SettingsView = () => {
  const state = useHubState();
  const server = useServer();
  const { connection } = useSnapshot();
  const settings = Rules.settingsOf(state);
  return (
    <Page title="Settings">
      <Group title="General">
        <Switch checked={settings.todayLimit !== null} onChange={(on) => hub.act(Rules.editSettings(state, { todayLimit: on ? 3 : null }))} hint="When Today is full, it asks which task goes back.">Three tasks at most in Today</Switch>
        <Switch checked={settings.asksAboutQuietProjects} onChange={(on) => hub.act(Rules.editSettings(state, { asksAboutQuietProjects: on }))} hint="After 21 days without a finished task, commit or note.">Ask about quiet projects</Switch>
        <Appearance />
        <DesktopOptions />
      </Group>
      {server?.kind === "device" && connection === "online" && (
        <>
          <Group title="This computer"><ThisComputer /></Group>
          <Group title="Cloud"><Cloud /></Group>
        </>
      )}
      {connection === "online" && <Group title="Backup and export"><Backups /></Group>}
      <Group title="Keyboard">
        <dl className="grid gap-y-1.5">
          {shortcuts.map(([keys, what]) => (
            <div key={what} className="flex items-center gap-4">
              <dt className="flex w-44 shrink-0 gap-1">{keys.map((key) => <Key key={key}>{key}</Key>)}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </Group>
      <Group title="More">
        <div className="flex flex-wrap gap-2">
          <Link to="/bin" className={buttonClass()}>Open the bin</Link>
          {server?.kind === "cloud" && <Button onClick={() => void hub.signOut().then(() => window.location.replace("/"))}>Sign out</Button>}
        </div>
      </Group>
    </Page>
  );
};
