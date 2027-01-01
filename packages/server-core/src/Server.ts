import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import type * as Redacted from "effect/Redacted";

/** What differs between the hosts, decided once at startup. */
export class Server extends Context.Service<
  Server,
  {
    readonly kind: "device" | "cloud";
    readonly deviceId: string | null;
    readonly name: Effect.Effect<string>;
    /** The one secret that lets a browser or device in, as it was at the start. `Auth` knows the one that counts now. */
    readonly accessKey: Redacted.Redacted<string>;
    /** Keeps a new one for the next start. A host that can't do that leaves it out, and the database has it then. */
    readonly saveKey?: (key: string) => Effect.Effect<void, PlatformError.PlatformError>;
  }
>()("@hub/server-core/Server") {}

/** Tells connected clients that there's something new to pull. */
export class Announcer extends Context.Service<
  Announcer,
  {
    readonly announce: (head: number) => Effect.Effect<void>;
    /** Ends every connection that waits for news. Whoever may still come in connects again. */
    readonly hangUp: Effect.Effect<void>;
  }
>()("@hub/server-core/Announcer") {}
