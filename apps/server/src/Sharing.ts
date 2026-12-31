import { DeviceProblem } from "@hub/contracts/rpc";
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
 * Lets your other devices in. The hub itself only answers this computer; this adds a door for each
 * of its private addresses, and moves them when the computer changes networks.
 */
export class Sharing extends Context.Service<
  Sharing,
  {
    readonly status: Effect.Effect<
      { readonly on: boolean; readonly addresses: ReadonlyArray<string>; readonly key: string | null },
      SqlError
    >;
    readonly set: (on: boolean) => Effect.Effect<void, DeviceProblem | SqlError>;
    readonly adjust: Effect.Effect<void, SqlError>;
  }
>()("@hub/server/Sharing") {}

const isLoopback = (host: string) => host === "localhost" || host === "::1" || host.startsWith("127.");
const isTailscale = (host: string) => host.startsWith("100.");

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

interface Options {
  readonly host: string;
  readonly server: () => NodeHttp.Server | undefined;
}

const make = Effect.fnUntraced(function* ({ host, server }: Options) {
  const records = yield* Records;
  const config = yield* DeviceConfig;
  const { address } = yield* HttpServer.HttpServer;
  const port = address._tag === "UnixPathAddress" ? 0 : address.port;
  // Started with `--host`, so it answers other devices anyway.
  const always = !isLoopback(host);
  const oneAtATime = yield* Semaphore.make(1);
  const doors = new Map<string, () => void>();

  const isOn = always
    ? Effect.succeed(true)
    : Effect.map(records.getMeta("sharing.on"), (saved) => Option.getOrElse(saved, () => "") === "1");

  /** Hands everything to the hub's own server, as if it had come in there. */
  const open = (at: string) =>
    Effect.callback<void>((resume) => {
      const target = server();
      if (target === undefined) return resume(Effect.void);
      const sockets = new Set<Socket>();
      const door = NodeHttp.createServer((request, response) => void target.emit("request", request, response));
      door.on("upgrade", (request, socket, head) => void target.emit("upgrade", request, socket, head));
      door.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      door.once("error", (error) => {
        doors.delete(at);
        resume(Effect.logWarning(`Couldn't listen on ${at}`, error));
      });
      door.listen({ host: at, port }, () => {
        doors.set(at, () => {
          door.close();
          for (const socket of sockets) socket.destroy();
        });
        resume(Effect.void);
      });
    });

  const adjust = oneAtATime.withPermit(
    Effect.gen(function* () {
      const wanted = new Set(!always && (yield* isOn) ? privateAddresses(NodeOS.networkInterfaces()) : []);
      for (const [at, close] of doors) {
        if (wanted.has(at)) continue;
        close();
        doors.delete(at);
      }
      for (const at of wanted) if (!doors.has(at)) yield* open(at);
    }),
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => doors.forEach((close) => close())));

  const status = Effect.gen(function* () {
    if (!(yield* isOn)) return { on: false, addresses: [], key: null };
    const reachable = always ? (host === "0.0.0.0" || host === "::" ? privateAddresses(NodeOS.networkInterfaces()) : [host]) : [...doors.keys()];
    return {
      on: true,
      addresses: reachable.map((at) => `http://${at.includes(":") ? `[${at}]` : at}:${port}`),
      key: Redacted.value(config.accessKey),
    };
  });

  const set = Effect.fn("Sharing.set")(function* (on: boolean) {
    if (always && !on) {
      return yield* new DeviceProblem({
        reason: "command-failed",
        message: "The hub was started with --host. Start it without that to close it to other devices.",
      });
    }
    yield* records.setMeta("sharing.on", on ? "1" : "");
    yield* adjust;
  });

  return Sharing.of({ status, set, adjust });
});

export const layer = (options: Options) => Layer.effect(Sharing, make(options));

export const layerBackground = Layer.effectDiscard(
  Effect.gen(function* () {
    const sharing = yield* Sharing;
    yield* sharing.adjust.pipe(
      Effect.catch((error) => Effect.logError("Opening the hub to other devices failed", error)),
      Effect.repeat(Schedule.spaced("15 seconds")),
      Effect.forkScoped,
    );
  }),
);
