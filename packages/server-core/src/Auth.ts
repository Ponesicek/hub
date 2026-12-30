import { SESSION_COOKIE } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import { Server } from "./Server.ts";

const encoder = new TextEncoder();

const toBase64Url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** Compares without stopping at the first difference, so timing doesn't reveal a correct start. */
const sameText = (a: string, b: string): boolean => {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return difference === 0;
};

/** Browsers share cookies between all ports of a host, so each port has a cookie of its own. */
export const sessionCookieName = (host: string | undefined): string => {
  const port = /:(\d+)$/.exec(host ?? "")?.[1];
  return port === undefined ? SESSION_COOKIE : `${SESSION_COOKIE}_${port}`;
};

/** The second name is what every port used before. It keeps those browsers signed in. */
export const sessionFrom = (cookies: Readonly<Record<string, string | undefined>>, host: string | undefined): string | undefined =>
  cookies[sessionCookieName(host)] ?? cookies[SESSION_COOKIE];

export interface Credentials {
  readonly method: string;
  readonly host: string | undefined;
  readonly origin: string | undefined;
  readonly authorization: string | undefined;
  readonly cookie: string | undefined;
}

const hostOf = (origin: string): string | undefined => (URL.canParse(origin) ? new URL(origin).host : undefined);

/**
 * One person, one key. A device sends the key itself. A browser trades it once for a cookie that
 * scripts can't read; the cookie is derived from the key, so changing the key signs everyone out.
 */
export class Auth extends Context.Service<
  Auth,
  {
    readonly isKey: (key: string) => Effect.Effect<boolean>;
    readonly sessionCookie: Effect.Effect<string>;
    readonly isAllowed: (credentials: Credentials) => Effect.Effect<boolean>;
  }
>()("@hub/server-core/Auth") {}

const make = Effect.gen(function* () {
  const server = yield* Server;
  const digest = (text: string) =>
    Effect.promise(async () => {
      const secret = encoder.encode(Redacted.value(server.accessKey));
      const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return toBase64Url(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
    });
  const session = yield* digest("hub-session-v1");
  const keyDigest = yield* digest(Redacted.value(server.accessKey));

  // Comparing digests hides the key's length too.
  const isKey = (key: string) => Effect.map(digest(key), (value) => sameText(value, keyDigest));

  const isAllowed = Effect.fnUntraced(function* (credentials: Credentials) {
    const bearer = credentials.authorization?.startsWith("Bearer ")
      ? credentials.authorization.slice("Bearer ".length)
      : undefined;
    if (bearer !== undefined) return yield* isKey(bearer);
    if (credentials.cookie === undefined || !sameText(credentials.cookie, session)) return false;
    // Browsers attach the cookie by themselves, so another site's page must not be able to use it.
    return credentials.origin === undefined
      ? credentials.method === "GET" || credentials.method === "HEAD"
      : hostOf(credentials.origin) === credentials.host;
  });

  return Auth.of({ isKey, sessionCookie: Effect.succeed(session), isAllowed });
});

export const layer = Layer.effect(Auth, make);
