import { DeviceProblem } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as NodeChildProcess from "node:child_process";
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { DeviceConfig } from "./DeviceConfig.ts";
import * as Program from "./Program.ts";
import { Programs } from "./Programs.ts";

/**
 * Keeps the service running from login on. Without this it only runs while the desktop app does.
 * Either way it's the same program with `--background`; see `Service.ts`.
 */
export class Background extends Context.Service<
  Background,
  {
    readonly status: Effect.Effect<{ readonly supported: boolean; readonly on: boolean }>;
    readonly set: (on: boolean) => Effect.Effect<void, DeviceProblem>;
    /** Points what starts at login to this program, which may be a newer one or have moved. */
    readonly refresh: Effect.Effect<void, DeviceProblem>;
    /** Starts what starts at login. False when nothing does, so someone else has to start the service. */
    readonly start: Effect.Effect<boolean, DeviceProblem>;
  }
>()("@hub/server/Background") {}

/** Each data folder has its own, so that a hub for development never replaces the real one. */
export const nameFor = (directory: string): string => {
  const folder = NodePath.resolve(directory);
  return folder === NodePath.join(NodeOS.homedir(), ".hub")
    ? "hub-background"
    : `hub-background-${createHash("sha256").update(folder).digest("hex").slice(0, 8)}`;
};

/** What the service is started with, whoever starts it. */
export const serviceArgs = (directory: string, usualPort: number): ReadonlyArray<string> => [
  "--data",
  NodePath.resolve(directory),
  "--usual-port",
  String(usualPort),
  "--background",
];

const quote = (text: string) => `"${text.replace(/["\\]/g, "\\$&").replaceAll("%", "%%")}"`;

/** The systemd unit. In a command `$` starts a variable; in `Environment` it's an ordinary character. */
export const unitFor = ({ command, env }: Program.Launch): string =>
  [
    "# Written by Hub. Turn it off in Hub's settings.",
    "[Unit]",
    "Description=Hub",
    "StartLimitIntervalSec=0",
    "",
    "[Service]",
    `ExecStart=${command.map((part) => quote(part).replaceAll("$", "$$$$")).join(" ")}`,
    ...Object.entries(env).map(([key, value]) => `Environment=${quote(`${key}=${value}`)}`),
    "Restart=on-failure",
    "RestartSec=2",
    // An editor you opened from the hub stays open when the hub stops.
    "KillMode=process",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");

const pidFile = (directory: string) => NodePath.join(directory, "background.pid");

/** Asks the service to close. 0.3.4 and older listen to this too. */
export const endBackground = (directory: string): void => NodeFS.writeFileSync(pidFile(directory), "");

/** Ends the service once another one has started, or once someone asked it to. */
export const untilReplaced = (directory: string) =>
  Effect.sync(() => {
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(pidFile(directory), String(process.pid));
  }).pipe(
    Effect.andThen(
      Effect.sync(() => {
        try {
          return NodeFS.readFileSync(pidFile(directory), "utf8") !== String(process.pid);
        } catch {
          return true;
        }
      }).pipe(Effect.repeat({ schedule: Schedule.spaced("300 millis"), until: (replaced) => replaced })),
    ),
    Effect.asVoid,
  );

const RUN_KEY = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;

interface Options {
  /** Whether this process is the service itself. */
  readonly isBackground: boolean;
  readonly usualPort: number;
}

const make = Effect.fnUntraced(function* ({ isBackground, usualPort }: Options) {
  const { directory } = yield* DeviceConfig;
  const programs = yield* Programs;
  const name = nameFor(directory);
  const program = Program.launch();

  const attempt = <A>(message: string, run: () => A) =>
    Effect.try({ try: run, catch: () => new DeviceProblem({ reason: "command-failed", message }) });
  const call = Effect.fnUntraced(function* (command: string, ...args: ReadonlyArray<string>) {
    const output = yield* programs.run({ command, args, timeoutMs: 20_000 });
    if (output.code === 0) return output.stdout;
    return yield* new DeviceProblem({
      reason: "command-failed",
      message: `"${command}" said: ${(output.stderr.trim() || output.stdout.trim()).slice(0, 300)}`,
    });
  });
  const forget = Effect.sync(() => NodeFS.rmSync(pidFile(directory), { force: true }));
  const args = serviceArgs(directory, usualPort);

  const linux = (from: Program.Launch): Background["Service"] => {
    const folder = NodePath.join(process.env["XDG_CONFIG_HOME"] ?? NodePath.join(NodeOS.homedir(), ".config"), "systemd/user");
    const file = NodePath.join(folder, `${name}.service`);
    const systemctl = (...rest: ReadonlyArray<string>) => call("systemctl", "--user", ...rest);
    const isOn = Effect.sync(() => NodeFS.existsSync(file));
    // At login there's no terminal's PATH, which is often what finds `t3`. So keep the one from now.
    const mounted = process.env["APPDIR"];
    const path = (process.env["PATH"] ?? "")
      .split(":")
      .filter((entry) => mounted === undefined || !entry.startsWith(mounted))
      .join(":");
    const write = attempt("Couldn't write the file that starts the hub at login.", () => {
      NodeFS.mkdirSync(folder, { recursive: true });
      NodeFS.writeFileSync(file, unitFor({ command: [...from.command, ...args], env: { ...from.env, PATH: path } }));
    });
    const start = isBackground ? Effect.void : Effect.asVoid(systemctl("restart", name));
    const renew = write.pipe(Effect.andThen(systemctl("daemon-reload")), Effect.andThen(systemctl("enable", name)));
    const enable = Effect.andThen(renew, start);
    const disable = systemctl("disable", ...(isBackground ? [] : ["--now"]), name).pipe(
      Effect.andThen(Effect.sync(() => NodeFS.rmSync(file, { force: true }))),
      Effect.andThen(systemctl("daemon-reload")),
      // Stopping this very process would close the hub you're looking at. It ends with the app, or when you log out.
      Effect.andThen(isBackground ? Effect.void : forget),
    );
    return {
      status: Effect.all({
        supported: systemctl("show-environment").pipe(Effect.as(true), Effect.orElseSucceed(() => false)),
        on: isOn,
      }),
      set: (on) => (on ? enable : Effect.asVoid(disable)),
      refresh: Effect.flatMap(isOn, (on) => (on ? Effect.asVoid(renew) : Effect.void)),
      start: Effect.flatMap(isOn, (on) => (on ? renew.pipe(Effect.andThen(systemctl("restart", name)), Effect.as(true)) : Effect.succeed(false))).pipe(
        // Without systemd it can still run by itself.
        Effect.catch((error) => Effect.as(Effect.logWarning("systemd didn't start the hub", error), false)),
      ),
    };
  };

  /** Windows has no user services. The app starts at login instead, starts the hub without a window, and closes. */
  const windows = (from: Program.Launch): Background["Service"] => {
    const isOn = programs.run({ command: "reg.exe", args: ["query", RUN_KEY, "/v", name] }).pipe(
      Effect.map((output) => output.code === 0),
      Effect.orElseSucceed(() => false),
    );
    const value = [`"${process.execPath}"`, ...args.map((arg) => (/^[\w-]+$/.test(arg) ? arg : `"${arg}"`))].join(" ");
    const start = attempt("Couldn't start the hub in the background.", () => {
      const [file = "", ...first] = from.command;
      NodeChildProcess.spawn(file, [...first, ...args], {
        env: { ...process.env, ...from.env },
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    });
    const renew = call("reg.exe", "add", RUN_KEY, "/v", name, "/t", "REG_SZ", "/d", value, "/f");
    const enable = Effect.andThen(renew, isBackground ? Effect.void : start);
    return {
      status: Effect.map(isOn, (on) => ({ supported: true, on })),
      set: (on) =>
        on ? enable : call("reg.exe", "delete", RUN_KEY, "/v", name, "/f").pipe(Effect.andThen(isBackground ? Effect.void : forget)),
      refresh: Effect.flatMap(isOn, (on) => (on ? Effect.asVoid(renew) : Effect.void)),
      start: Effect.flatMap(isOn, (on) => (on ? Effect.as(Effect.andThen(renew, start), true) : Effect.succeed(false))),
    };
  };

  // `electron.exe` of a checkout doesn't know which app to start, so on Windows only the installed one can.
  const isInstalled = Program.script()?.startsWith(NodePath.join(NodePath.dirname(process.execPath), "resources")) === true;
  if (program !== undefined && process.platform === "linux") return Background.of(linux(program));
  if (program !== undefined && process.platform === "win32" && isInstalled) return Background.of(windows(program));
  return Background.of({
    status: Effect.succeed({ supported: false, on: false }),
    set: () =>
      Effect.fail(new DeviceProblem({ reason: "command-failed", message: "This hub can't start by itself on this computer." })),
    refresh: Effect.void,
    start: Effect.succeed(false),
  });
});

export const layer = (options: Options) => Layer.effect(Background, make(options));
