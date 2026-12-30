import type { DurableObjectNamespace, R2Bucket } from "@cloudflare/workers-types";

import type { Hub } from "./Hub.ts";

export interface Env {
  readonly HUB: DurableObjectNamespace<Hub>;
  readonly OBJECTS: R2Bucket;
  /** The key that lets you in. Set it with `wrangler secret put HUB_KEY`. */
  readonly HUB_KEY: string;
}
