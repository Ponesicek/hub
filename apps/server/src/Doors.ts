import { DeviceProblem } from "@hub/contracts/rpc";
import { Agents } from "@hub/server-core/Agents";
import { Records } from "@hub/server-core/Records";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import type { SqlError } from "effect/sql/SqlError";
import * as HttpServer from "effect/http/HttpServer";
import * as NodeHttp from "node:http";
import type { Socket } from "node:net";
import * as NodeOS from "node:os";

import { DeviceConfig } from "./DeviceConfig.ts";
import { isPrivateHost } from "./Sync.ts";

/**
 * The ports that lead to the service. By itself it has none: it listens on a socket, which is enough
 * for the desktop app. One on this computer is for your browser and for agents. Those on the private
 * addresses let other devices in over plain HTTP; they can't be turned on any more, only off.
 */
export class Doors extends Context.Service<
  Doors,
  {
    readonly status: Effect.Effect<Status, SqlError>;
    /** Opens or closes the port on this computer. */
    readonly setLocal: (on: boolean) => Effect.Effect<void, DeviceProblem | SqlError>;
    readonly closePlain: Effect.Effect<void, DeviceProblem | SqlError>;
    /** The port on this computer that leads here for sure, and not to another program. Only while something needs it. */
    readonly ownPort: Effect.Effect<number, DeviceProblem | SqlError>;
    readonly adjust: Effect.Effect<void, SqlError>;
  }
>()("@hub/server/Doors") {}

export interface Status {
  readonly local: { readonly on: boolean; readonly port: number };
  readonly plain: { readonly on: boolean; readonly addresses: ReadonlyArray<string>; readonly key: string | null };
}

const isLoopback = (host: string) => host === "localhost" || host === "::1" || host.startsWith("127.");
const isTailscale = (host: string) => host.startsWith("100.");
const LOCAL = "127.0.0.1";
const PORTS_TO_TRY = 10;

type Interfaces = ReturnType<typeof NodeOS.networkInterfaces>;

/** Where other devices may find this computer. Tailscale first, because it works from everywhere. */
export const privateAddresses = (interfaces: Interfaces): ReadonlyArray<string> =>
  Object.entries(interfaces)
    // Networks between this computer and its own containers lead nowhere else.
    .filter(([name]) => !/^(docker|br-|veth|virbr|vEthernet|lxc|podman|cni)/.test(name))
    .flatMap(([, found]) => found ?? [])
    .filter((item) => item.family === "IPv4" && !item.internal && isPrivateHost(item.address))
    .map((item) => item.address)
    .sort((a, b) => Number(isTailscale(b)) - Number(isTailscale(a)));

export interface Options {
  readonly host: string;
  /** The port this computer's hub is known by. Browsers and agents keep what they have per address. */
  readonly usualPort: number;
  /** 0.3.4 and older started it with a port, so it opens one until the setting says something. */
  readonly opensPort: boolean;
  readonly server: () => NodeHttp.Server | undefined;
}

interface Door {
  readonly port: number;
  readonly close: () => void;
}

const make = Effect.fnUntraced(function* ({ host, usualPort, opensPort, server }: Options) {
  const records = yield* Records;
  const config = yield* DeviceConfig;
  const agents = yield* Agents;
  const { address } = yield* HttpServer.HttpServer;
  /** A hub that was started by hand listens on a port itself, so that one is always open. */
  const ownPort = address._tag === "UnixPathAddress" ? undefined : address.port;
  // Started with `--host`, so it answers other devices anyway.
  const always = ownPort !== undefined && !isLoopback(host);
  const oneAtATime = yield* Semaphore.make(1);
  const doors = new Map<string, Door>();

  const read = (key: string) => Effect.map(records.getMeta(key), Option.getOrElse(() => ""));
  // Whoever let an agent in before there was a switch needs the port, and so does a computer without
  // the desktop app, which has no other way in. A new hub starts without one.
  if (ownPort === undefined && (yield* read("local.on")) === "") {
    // Whatever starts it next time may not know this port.
    if (opensPort) yield* records.setMeta("local.port", String(usualPort));
    yield* records.setMeta("local.on", opensPort || (yield* agents.list).length > 0 ? "1" : "0");
  }
  const port = ownPort === undefined ? Effect.map(read("local.port"), (saved) => Number(saved) || usualPort) : Effect.succeed(ownPort);
  const isLocalOn = ownPort !== undefined ? Effect.succeed(true) : Effect.map(read("local.on"), (on) => on === "1");
  /** Tailscale hands everything to this port, and only root may give it a socket instead. */
  const isNeeded = Effect.map(read("hosting.on"), (on) => on === "1");
  const isPlainOn = always ? Effect.succeed(true) : Effect.map(read("sharing.on"), (on) => on === "1");

  /** Hands everything to the hub's own server, as if it had come in there. Undefined when it couldn't open. */
  const open = (at: string, on: number) =>
    Effect.callback<Door | undefined>((resume) => {
      const target = server();
      if (target === undefined) return resume(Effect.succeed(undefined));
      const sockets = new Set<Socket>();
      const door = NodeHttp.createServer((request, response) => void target.emit("request", request, response));
      door.on("upgrade", (request, socket, head) => void target.emit("upgrade", request, socket, head));
      door.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      const close = () => {
        door.close();
        for (const socket of sockets) socket.destroy();
      };
      door.once("error", (error) => resume(Effect.as(Effect.logWarning(`Couldn't listen on ${at}:${on}`, error), undefined)));
      door.listen({ host: at, port: on }, () => resume(Effect.succeed({ port: on, close })));
    });

  const adjustNow = Effect.gen(function* () {
    const on = yield* port;
    const wanted = new Set([
      ...(ownPort === undefined && ((yield* isLocalOn) || (yield* isNeeded)) ? [LOCAL] : []),
      ...(!always && (yield* isPlainOn) ? privateAddresses(NodeOS.networkInterfaces()) : []),
    ]);
    for (const [at, door] of doors) {
      if (wanted.has(at) && door.port === on) continue;
      door.close();
      doors.delete(at);
    }
    for (const at of wanted) {
      if (doors.has(at)) continue;
      const door = yield* open(at, on);
      if (door !== undefined) doors.set(at, door);
    }
  });
  const adjust = oneAtATime.withPermit(adjustNow);
  yield* Effect.addFinalizer(() => Effect.sync(() => doors.forEach((door) => door.close())));

  const status = Effect.gen(function* () {
    const on = yield* port;
    const isOpen = yield* isPlainOn;
    const reachable = always ? (host === "0.0.0.0" || host === "::" ? privateAddresses(NodeOS.networkInterfaces()) : [host]) : [...doors.keys()].filter((at) => at !== LOCAL);
    return {
      local: { on: yield* isLocalOn, port: on },
      plain: {
        on: isOpen,
        addresses: isOpen ? reachable.map((at) => `http://${at.includes(":") ? `[${at}]` : at}:${on}`) : [],
        key: isOpen ? Redacted.value(config.accessKey) : null,
      },
    };
  });

  const setLocal = Effect.fn("Doors.setLocal")(function* (on: boolean) {
    if (ownPort !== undefined) {
      if (on) return;
      return yield* new DeviceProblem({ reason: "command-failed", message: "The hub was started with a port. Start it without one to close it." });
    }
    yield* oneAtATime.withPermit(
      Effect.gen(function* () {
        yield* records.setMeta("local.on", on ? "1" : "0");
        yield* adjustNow;
        if (on) yield* Effect.onError(openNext, () => Effect.ignore(records.setMeta("local.on", "0")));
      }),
    );
  });

  /** When another program has the port, the next free one becomes the usual one, for next time too. */
  const openNext = Effect.gen(function* () {
    if (doors.has(LOCAL)) return;
    const first = yield* port;
    for (let next = first + 1; next < first + PORTS_TO_TRY; next += 1) {
      const door = yield* open(LOCAL, next);
      if (door === undefined) continue;
      doors.set(LOCAL, door);
      yield* records.setMeta("local.port", String(next));
      return yield* adjustNow;
    }
    return yield* new DeviceProblem({ reason: "command-failed", message: `Port ${first} and the ones after it are in use by other programs.` });
  });
  const ownPortNow = Effect.gen(function* () {
    if (ownPort !== undefined) {
      if (isLoopback(host) || host === "0.0.0.0" || host === "::") return ownPort;
      return yield* new DeviceProblem({ reason: "command-failed", message: `The hub was started with --host ${host}, where Tailscale can't reach it. Start it without that.` });
    }
    yield* adjustNow;
    yield* openNext;
    return yield* port;
  });

  const closePlain = Effect.gen(function* () {
    if (always) {
      return yield* new DeviceProblem({
        reason: "command-failed",
        message: "The hub was started with --host. Start it without that to close it to other devices.",
      });
    }
    yield* records.setMeta("sharing.on", "");
    yield* adjust;
  });

  return Doors.of({ status, setLocal, closePlain, adjust, ownPort: oneAtATime.withPermit(ownPortNow) });
});

export const layer = (options: Options) => Layer.effect(Doors, make(options));

export const layerBackground = Layer.effectDiscard(
  Effect.gen(function* () {
    const doors = yield* Doors;
    yield* doors.adjust.pipe(
      Effect.catch((error) => Effect.logError("Opening the hub's ports failed", error)),
      // The computer may change networks.
      Effect.repeat(Schedule.spaced("15 seconds")),
      Effect.forkScoped,
    );
  }),
);
