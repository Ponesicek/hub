import { DeviceProblem, type Setup } from "@hub/contracts/rpc";
import { Records } from "@hub/server-core/Records";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { SqlError } from "effect/sql/SqlError";
import * as NodeOS from "node:os";

import { DeviceConfig } from "./DeviceConfig.ts";
import { Doors } from "./Doors.ts";
import { Programs } from "./Programs.ts";

/**
 * Hosts the hub on this computer for your other devices, through `tailscale serve`. That gives it an
 * address with HTTPS, which browsers ask for before they keep a page offline or show a picture you add.
 */
export class Tailnet extends Context.Service<
  Tailnet,
  {
    readonly status: Effect.Effect<Setup["hosting"], SqlError>;
    readonly set: (on: boolean) => Effect.Effect<void, DeviceProblem | SqlError>;
    readonly adjust: Effect.Effect<void, SqlError>;
  }
>()("@hub/server/Tailnet") {}

const SelfStatus = Schema.fromJsonString(
  Schema.Struct({
    BackendState: Schema.String,
    Self: Schema.optionalKey(Schema.Struct({ DNSName: Schema.optionalKey(Schema.String) })),
    CertDomains: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  }),
);
const Served = Schema.fromJsonString(
  Schema.Struct({
    TCP: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    Web: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Struct({ Handlers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ Proxy: Schema.optionalKey(Schema.String) }))) })),
    ),
  }),
);
const PORTS_TO_TRY = 10;
const problem = (message: string) => new DeviceProblem({ reason: "command-failed", message });

/** Turns what Tailscale says into what you can do about it. */
export const explain = (said: string): string => {
  if (/access denied|operator|must be root/i.test(said)) {
    return `Tailscale doesn't let the hub do this yet. Run this once in a terminal: sudo tailscale set --operator=${NodeOS.userInfo().username}`;
  }
  const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0];
  if (link !== undefined) return `Serving is off in your tailnet. Turn it on here, then try again: ${link}`;
  return `Tailscale said: ${said.trim().slice(0, 300)}`;
};

const make = Effect.fnUntraced(function* (command: string) {
  const records = yield* Records;
  const programs = yield* Programs;
  const doors = yield* Doors;
  const config = yield* DeviceConfig;
  const oneAtATime = yield* Semaphore.make(1);
  let trouble: string | null = null;

  const read = (key: string) => Effect.map(records.getMeta(key), Option.getOrElse(() => ""));
  const isOn = Effect.map(read("hosting.on"), (on) => on === "1");

  const run = Effect.fnUntraced(function* (...args: ReadonlyArray<string>) {
    const output = yield* programs.run({ command, args, timeoutMs: 20_000 }).pipe(
      Effect.mapError((error) =>
        error.reason === "command-missing"
          ? problem("This needs Tailscale. Install it on this computer and on your other devices, then try again.")
          : problem("Tailscale didn't answer. Serving may be off in your tailnet: run `tailscale serve 4790` once, and follow what it says."),
      ),
    );
    if (output.code === 0) return output.stdout;
    return yield* problem(explain(output.stderr || output.stdout));
  });
  const unreadable = () => problem("Tailscale gave an answer the hub doesn't understand.");

  const servedNow = Effect.suspend(() => run("serve", "status", "--json")).pipe(
    Effect.flatMap((text) => Effect.mapError(Schema.decodeEffect(Served)(text), unreadable)),
  );
  /** Takes away what we put there, and nothing that someone else put there since. */
  const unserve = Effect.gen(function* () {
    yield* records.setMeta("public.url", "");
    const port = yield* read("hosting.port");
    const target = yield* read("hosting.target");
    if (target === "") return;
    const isStillOurs = Object.entries((yield* servedNow).Web ?? {}).some(([at, { Handlers }]) => at.endsWith(`:${port}`) && Handlers?.["/"]?.Proxy === target);
    if (isStillOurs) yield* run("serve", `--https=${port}`, "off");
    yield* records.setMeta("hosting.target", "");
  });

  const serve = Effect.gen(function* () {
    const self = yield* run("status", "--json").pipe(Effect.flatMap((text) => Effect.mapError(Schema.decodeEffect(SelfStatus)(text), unreadable)));
    const name = self.Self?.DNSName?.replace(/\.$/, "") ?? "";
    if (self.BackendState !== "Running" || name === "") return yield* problem("Tailscale isn't connected. Open it and sign in, then try again.");
    if ((self.CertDomains ?? []).length === 0) {
      return yield* problem("Your tailnet has no HTTPS yet. Turn on HTTPS certificates on https://login.tailscale.com/admin/dns, then try again.");
    }
    // Whatever answers at the target gets what your devices send, so it has to be us.
    const local = yield* doors.ownPort;
    const target = `http://127.0.0.1:${local}`;
    const before = yield* read("hosting.target");
    const served = yield* servedNow;
    const proxy = (port: number) => served.Web?.[`${name}:${port}`]?.Handlers?.["/"]?.Proxy;
    const isOurs = (port: number) => proxy(port) === target || (before !== "" && String(port) === saved && proxy(port) === before);
    const isFree = (port: number) => served.TCP?.[String(port)] === undefined;
    const saved = yield* read("hosting.port");
    const first = Number(saved) || local;
    // Something else of yours may be served there already, and that one stays.
    const port = Array.from({ length: PORTS_TO_TRY }, (_, offset) => first + offset).find((at) => isOurs(at) || isFree(at));
    if (port === undefined) return yield* problem(`Tailscale already serves other things on port ${first} and the ones after it.`);
    if (proxy(port) !== target) yield* run("serve", "--bg", `--https=${port}`, target);
    yield* records.setMeta("hosting.target", target);
    yield* records.setMeta("hosting.port", String(port));
    yield* records.setMeta("public.url", `https://${name}:${port}`);
  });

  const adjust = oneAtATime.withPermit(
    Effect.gen(function* () {
      if (!(yield* isOn)) return;
      yield* serve.pipe(
        Effect.andThen(Effect.sync(() => (trouble = null))),
        Effect.catchIf(
          (error) => error._tag === "DeviceProblem",
          (error) => Effect.sync(() => (trouble = error.message)),
        ),
      );
    }),
  );

  const set = Effect.fn("Tailnet.set")(function* (on: boolean) {
    yield* oneAtATime.withPermit(
      Effect.gen(function* () {
        yield* records.setMeta("hosting.on", on ? "1" : "");
        trouble = null;
        if (on) return yield* serve.pipe(Effect.onError(() => Effect.ignore(Effect.andThen(records.setMeta("hosting.on", ""), doors.adjust))));
        yield* Effect.onExit(unserve, () => Effect.ignore(doors.adjust));
      }),
    );
  });

  const status = Effect.gen(function* () {
    const on = yield* isOn;
    const address = yield* read("public.url");
    return { on, address: on && address !== "" ? address : null, problem: trouble, key: on ? Redacted.value(config.accessKey) : null };
  });

  return Tailnet.of({ status, set, adjust });
});

export const layer = (command = "tailscale") => Layer.effect(Tailnet, make(command));

export const layerBackground = Layer.effectDiscard(
  Effect.gen(function* () {
    const tailnet = yield* Tailnet;
    yield* tailnet.adjust.pipe(
      Effect.catch((error) => Effect.logError("Hosting over Tailscale failed", error)),
      // Tailscale may not be connected yet when the computer starts.
      Effect.repeat(Schedule.spaced("60 seconds")),
      Effect.forkScoped,
    );
  }),
);
