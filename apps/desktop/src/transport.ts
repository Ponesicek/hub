import { net } from "electron";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import * as Endpoint from "../../server/src/Endpoint.ts";

export interface Target {
  readonly endpoint: Endpoint.Endpoint;
  /** The value of the hub's cookie. The page can't see it, and nor can anything that listens on a port. */
  readonly session: string;
}

const PASSED_ON = ["accept", "content-type", "range", "if-none-match", "b3", "traceparent"];
/** How long the service may take to start again before the page hears that it's gone. */
const PATIENCE_MS = 5000;
const WITHOUT_BODY = new Set([204, 205, 304]);

/**
 * Answers the app's own address from the service's socket. The address is the one that the windows
 * always had, so what they keep there stays: drafts, the theme and the copy of the data.
 *
 * Electron leaves out what browsers add to keep sites apart: a request has no `Origin` here, and a
 * frame of another site may send any. Only the page it comes from is known, and a site can't claim to
 * be another one there. So only our own page gets the cookie, and an origin for the service to check.
 */
export const answerFrom = (url: string, target: () => Target, signInAgain: (refused: string) => Promise<boolean>) => {
  const own = new URL(url);
  return async (request: Request): Promise<Response> => {
    const asked = new URL(request.url);
    // Such as a picture from elsewhere in a document.
    if (asked.origin !== own.origin) return net.fetch(request, { bypassCustomProtocolHandlers: true });
    const headers: Record<string, string> = { host: own.host };
    const isOwnPage = URL.canParse(request.referrer) && new URL(request.referrer).origin === own.origin;
    if (isOwnPage) headers["origin"] = own.origin;
    for (const name of PASSED_ON) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const body = hasBody ? new Uint8Array(await request.arrayBuffer()) : undefined;
    let session = "";
    const ask = () => {
      const { endpoint } = target();
      ({ session } = target());
      const cookie = isOwnPage ? { cookie: `hub_session=${session}` } : {};
      return Endpoint.open(endpoint, { path: asked.pathname + asked.search, method: request.method, headers: { ...headers, ...cookie }, body });
    };
    /** Only for reading: whether something was written before the service went away, nobody knows. */
    const askAgain = async (until: number): Promise<Awaited<ReturnType<typeof ask>>> => {
      try {
        return await ask();
      } catch (error) {
        if (hasBody || Date.now() > until) throw error;
        await sleep(200);
        return askAgain(until);
      }
    };
    try {
      let answer = await askAgain(Date.now() + PATIENCE_MS);
      // It was refused before anything happened, so asking again is safe for writing too.
      if (answer.statusCode === 401 && isOwnPage && (await signInAgain(session))) {
        answer.resume();
        answer = await askAgain(Date.now() + PATIENCE_MS);
      }
      const status = answer.statusCode ?? 502;
      const given = new Headers();
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value !== undefined && name !== "set-cookie") given.set(name, String(value));
      }
      // The service asks for none at all, and then our own page couldn't be told from others.
      given.set("referrer-policy", "same-origin");
      if (WITHOUT_BODY.has(status)) answer.resume();
      return new Response(WITHOUT_BODY.has(status) ? null : (Readable.toWeb(answer) as ReadableStream), { status, headers: given });
    } catch {
      // It's just starting again. The page sees that as being offline, and tries again by itself.
      return Response.error();
    }
  };
};
