import type { DurableObjectNamespace } from "@cloudflare/workers-types";

import type { Hub } from "./Hub.ts";

export interface Env {
  readonly HUB: DurableObjectNamespace<Hub>;
  /** The key that lets you in. The app makes it when it puts the hub on Cloudflare. */
  readonly HUB_KEY: string;
}
