import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

/** What differs between the hosts, decided once at startup. */
export class Server extends Context.Service<
  Server,
  {
    readonly kind: "device" | "cloud";
    readonly deviceId: string | null;
    readonly name: Effect.Effect<string>;
    /** The one secret that lets a browser or device in. */
    readonly accessKey: Redacted.Redacted<string>;
  }
>()("@hub/server-core/Server") {}

/** Tells connected clients that there's something new to pull. */
export class Announcer extends Context.Service<
  Announcer,
  { readonly announce: (head: number) => Effect.Effect<void> }
>()("@hub/server-core/Announcer") {}
