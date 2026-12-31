import { DeviceProblem } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const MAX_OUTPUT = 32 * 1024 * 1024;

export interface Output {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Splits a command the user typed in settings. Quotes keep words together; nothing else is special. */
export const splitCommand = (command: string): ReadonlyArray<string> =>
  [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? "");

/**
 * How to start a program. Windows needs cmd.exe for `.cmd` files, and cmd.exe reads its command as one
 * line: the outer quotes are removed by `/s`, the inner ones keep a path with spaces together.
 */
export const commandFor = (isWindows: boolean, program: string, args: ReadonlyArray<string>) => {
  if (program === "" || !isWindows || /\.exe$/i.test(program)) return { program, args, verbatim: false };
  const parts = [program, ...args];
  const isPlain = (part: string) => /^[\w./:\\-]+$/.test(part);
  if (parts.every(isPlain)) return { program: "cmd.exe", args: ["/d", "/c", ...parts], verbatim: false };
  const line = parts.map((part) => (isPlain(part) ? part : `"${part}"`)).join(" ");
  return { program: "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
};

/**
 * Runs other programs without a shell. On Windows many commands are `.cmd` files, which only cmd.exe
 * can start, so folders and messages must never be arguments there: callers pass the folder as `cwd`
 * and text as `input`.
 */
export class Programs extends Context.Service<
  Programs,
  {
    readonly run: (options: {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly cwd?: string;
      readonly input?: string;
      readonly timeoutMs?: number;
    }) => Effect.Effect<Output, DeviceProblem>;
    /** Starts a program that stays open, such as an editor. */
    readonly open: (options: { readonly command: string; readonly cwd: string }) => Effect.Effect<void, DeviceProblem>;
  }
>()("@hub/server/Programs") {}

const missing = (name: string) =>
  new DeviceProblem({
    reason: "command-missing",
    message: `Couldn't find the program "${name}". Check its name in Settings.`,
  });

const make = Effect.sync(() => {
  const isWindows = process.platform === "win32";

  /** Apps started from a menu often miss the folders that a terminal adds. */
  const environment = (): NodeJS.ProcessEnv => {
    // These steer Electron and Node itself; another Electron app such as VS Code would misread them.
    const { ELECTRON_RUN_AS_NODE: _run, NODE_OPTIONS: _options, ...env } = process.env;
    if (isWindows) return env;
    const extra = [NodePath.join(NodeOS.homedir(), ".local/bin"), "/usr/local/bin", "/opt/homebrew/bin"];
    const known = (env["PATH"] ?? "/usr/bin:/bin").split(":");
    return { ...env, PATH: [...known, ...extra.filter((folder) => !known.includes(folder))].join(":") };
  };

  /** A hub that started at login may be older than the desktop, and then doesn't know its screen. */
  const screen = Effect.callback<NodeJS.ProcessEnv>((resume) => {
    const { DISPLAY: x11, WAYLAND_DISPLAY: wayland } = process.env;
    if (process.platform !== "linux" || x11 !== undefined || wayland !== undefined) return resume(Effect.succeed({}));
    NodeChildProcess.execFile("systemctl", ["--user", "show-environment"], { timeout: 5000 }, (_error, stdout) => {
      const wanted = /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE)=(\S+)$/gm;
      resume(Effect.succeed(Object.fromEntries([...stdout.matchAll(wanted)].map(([, name, value]) => [name, value]))));
    });
  });

  const prepare = (command: string, args: ReadonlyArray<string>) => {
    const [program = "", ...own] = splitCommand(command);
    return { name: program, ...commandFor(isWindows, program, [...own, ...args]) };
  };

  const run: Programs["Service"]["run"] = (options) =>
    Effect.callback<Output, DeviceProblem>((resume) => {
      const { program, args, name, verbatim } = prepare(options.command, options.args);
      if (program === "") {
        resume(Effect.fail(missing(name)));
        return undefined;
      }
      const child = NodeChildProcess.spawn(program, args, {
        cwd: options.cwd,
        env: environment(),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
      });
      const chunks = { stdout: [] as Array<Buffer>, stderr: [] as Array<Buffer> };
      let size = 0;
      const collect = (into: Array<Buffer>) => (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > MAX_OUTPUT) child.kill();
        else into.push(chunk);
      };
      child.stdout.on("data", collect(chunks.stdout));
      child.stderr.on("data", collect(chunks.stderr));
      child.on("error", () => resume(Effect.fail(missing(name))));
      child.on("close", (code) => {
        const stderr = Buffer.concat(chunks.stderr).toString("utf8");
        // cmd.exe itself starts fine and then reports the missing program this way.
        if (isWindows && code === 1 && stderr.includes("is not recognized")) resume(Effect.fail(missing(name)));
        else resume(Effect.succeed({ code: code ?? 1, stdout: Buffer.concat(chunks.stdout).toString("utf8"), stderr }));
      });
      // The program may exit without reading its input.
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.input ?? "");
      return Effect.sync(() => void child.kill());
    }).pipe(
      Effect.timeoutOrElse({
        duration: options.timeoutMs ?? 30_000,
        orElse: () =>
          Effect.fail(
            new DeviceProblem({ reason: "command-failed", message: `"${splitCommand(options.command)[0]}" didn't answer in time.` }),
          ),
      }),
    );

  const open: Programs["Service"]["open"] = Effect.fnUntraced(function* (options) {
    const env = { ...environment(), ...(yield* screen) };
    return yield* Effect.callback<void, DeviceProblem>((resume) => {
      const { program, args, name, verbatim } = prepare(options.command, ["."]);
      if (program === "") {
        resume(Effect.fail(missing(name)));
        return;
      }
      const child = NodeChildProcess.spawn(program, args, {
        cwd: options.cwd,
        env,
        stdio: "ignore",
        detached: !isWindows,
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
      });
      // An editor that is still running after a moment has started.
      const started = setTimeout(() => {
        child.unref();
        resume(Effect.void);
      }, 1500);
      child.on("error", () => {
        clearTimeout(started);
        resume(Effect.fail(missing(name)));
      });
      child.on("exit", (code) => {
        clearTimeout(started);
        resume(
          code === 0
            ? Effect.void
            : Effect.fail(new DeviceProblem({ reason: "command-failed", message: `"${name}" closed with an error.` })),
        );
      });
    });
  });

  return Programs.of({ run, open });
});

export const layer = Layer.effect(Programs, make);
