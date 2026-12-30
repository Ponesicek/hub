import type { Env } from "./Env.ts";
import { Hub, keyIsSafe } from "./Hub.ts";

export { Hub };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Without a proper key anyone could guess their way in, so don't start at all.
    if (!keyIsSafe(env.HUB_KEY)) {
      return Response.json({ error: "Set HUB_KEY to at least 24 random characters." }, { status: 503 });
    }
    return env.HUB.getByName("hub").fetch(request);
  },
};
