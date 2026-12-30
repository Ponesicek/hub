import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import { SESSION_COOKIE } from "@hub/contracts/rpc";
import * as App from "@hub/server-core/App";
import { Auth } from "@hub/server-core/Auth";
import * as Handlers from "@hub/server-core/Handlers";
import { Maintenance } from "@hub/server-core/Maintenance";
import { Records } from "@hub/server-core/Records";
import { Announcer, Server } from "@hub/server-core/Server";
import { DurableObject } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import type { Env } from "./Env.ts";
import * as R2ObjectStore from "./R2ObjectStore.ts";

const MIN_KEY_LENGTH = 24;
const NIGHTLY_HOUR_UTC = 3;

const nextNight = (now: number): number => {
  const next = new Date(now);
  next.setUTCHours(NIGHTLY_HOUR_UTC, 0, 0, 0);
  return next.getTime() > now ? next.getTime() : next.getTime() + 86_400_000;
};

const cookieFrom = (header: string | null): string | undefined =>
  header
    ?.split(";")
    .map((part) => part.trim().split("="))
    .find(([name]) => name === SESSION_COOKIE)?.[1];

/**
 * The whole backend for one person lives in one object: its SQLite, its connected browsers and its
 * nightly alarm. The sockets hibernate, so an open tab costs nothing while nothing changes.
 */
export class Hub extends DurableObject<Env> {
  readonly #runtime;
  readonly #web;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const host = Layer.mergeAll(
      SqliteClient.layer({ storage: ctx.storage }),
      R2ObjectStore.layer(env.OBJECTS),
      FetchHttpClient.layer,
      Layer.succeed(Server, {
        kind: "cloud",
        deviceId: null,
        name: Effect.succeed("Cloud"),
        accessKey: Redacted.make(env.HUB_KEY),
      }),
      Layer.succeed(Announcer, {
        announce: (head) =>
          Effect.sync(() => {
            for (const socket of ctx.getWebSockets()) {
              // A socket that is just closing refuses messages, and its browser reconnects anyway.
              try {
                socket.send(JSON.stringify({ head }));
              } catch {}
            }
          }),
      }),
    );
    const services = App.layerServices.pipe(Layer.provideMerge(host));
    const memoMap = Layer.makeMemoMapUnsafe();
    this.#runtime = ManagedRuntime.make(services, { memoMap });
    this.#web = HttpRouter.toWebHandler(
      App.layerRoutes.pipe(
        Layer.provide(Handlers.layerNoDevice),
        Layer.provide(services),
        Layer.provideMerge(HttpServer.layerServices),
      ),
      { memoMap, disableLogger: true },
    );
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(nextNight(Date.now()));
    });
  }

  override async fetch(request: Request): Promise<Response> {
    return new URL(request.url).pathname === "/api/live" ? this.#openSocket(request) : this.#web.handler(request);
  }

  async #openSocket(request: Request): Promise<Response> {
    const { headers } = request;
    const allowed = await this.#runtime.runPromise(
      Effect.flatMap(Auth, (auth) =>
        auth.isAllowed({
          method: request.method,
          host: headers.get("host") ?? undefined,
          origin: headers.get("origin") ?? undefined,
          authorization: headers.get("authorization") ?? undefined,
          cookie: cookieFrom(headers.get("cookie")),
        }),
      ),
    );
    if (!allowed) return Response.json({ error: "signed-out" }, { status: 401 });
    if (headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const head = await this.#runtime.runPromise(Effect.flatMap(Records, (records) => records.head));
    server.send(JSON.stringify({ head }));
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(): void {
    // Browsers only listen here.
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    // 1005 and 1006 describe a close; they can't be sent as one.
    socket.close(code === 1005 || code === 1006 ? 1000 : code);
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.setAlarm(nextNight(Date.now()));
    await this.#runtime.runPromise(Effect.flatMap(Maintenance, (maintenance) => maintenance.nightly));
  }
}

export const keyIsSafe = (key: string | undefined): boolean => (key?.length ?? 0) >= MIN_KEY_LENGTH;
