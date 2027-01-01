import { SESSION_COOKIE } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import type { SqlError } from "effect/sql/SqlError";

import { Records } from "./Records.ts";
import { Server } from "./Server.ts";

const encoder = new TextEncoder();

export const toBase64Url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** What a server signs with the key to show that it has it. The name in it is the one it was asked under. */
export const proofText = (host: string, nonce: string): string => `hub-proof-v1\n${host}\n${nonce}`;

export const signWith = async (key: string, text: string): Promise<string> => {
  const secret = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64Url(await crypto.subtle.sign("HMAC", secret, encoder.encode(text)));
};

/** Whether a server's answer to `/api/prove` shows that it has this key, under the name we asked for. */
export const isProof = async (key: string, host: string, nonce: string, proof: unknown): Promise<boolean> =>
  typeof proof === "string" && sameText(proof, await signWith(key, proofText(host, nonce)));

/** Compares without stopping at the first difference, so timing doesn't reveal a correct start. */
export const sameText = (a: string, b: string): boolean => {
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

export const credentialsOf = (request: HttpServerRequest): Credentials => ({
  method: request.method,
  host: request.headers["host"],
  origin: request.headers["origin"],
  authorization: request.headers["authorization"],
  cookie: sessionFrom(request.cookies, request.headers["host"]),
});

const hostOf = (origin: string): string | undefined => (URL.canParse(origin) ? new URL(origin).host : undefined);

/**
 * One person, one key. A device sends the key itself. A browser trades it once for a cookie that
 * scripts can't read; the cookie is derived from the key, so changing the key signs everyone out.
 */
export class Auth extends Context.Service<
  Auth,
  {
    /** The key that counts now. */
    readonly key: Effect.Effect<string>;
    /** From now on only this key counts, and every cookie and token from before is worth nothing. */
    readonly replaceKey: (key: string) => Effect.Effect<void, PlatformError.PlatformError | SqlError>;
    readonly isKey: (key: string) => Effect.Effect<boolean>;
    readonly sessionCookie: Effect.Effect<string>;
    readonly isAllowed: (credentials: Credentials) => Effect.Effect<boolean>;
    readonly isRequestAllowed: (request: HttpServerRequest) => Effect.Effect<boolean>;
    /** A fingerprint that only someone with the key can make. Begin the text with what it's for. */
    readonly digest: (text: string) => Effect.Effect<string>;
  }
>()("@hub/server-core/Auth") {}

/** A key that took the place of the host's, for a host that can't change its own. */
const REPLACEMENT = "auth.key";
interface Replacement {
  readonly key: string;
  /** Which key of the host it replaced. Another one there was set later, by whoever has the host, so that one counts. */
  readonly instead: string;
}

const make = Effect.gen(function* () {
  const server = yield* Server;
  const records = yield* Records;

  const prepare = async (key: string) => ({ key, session: await signWith(key, "hub-session-v1"), keyDigest: await signWith(key, key) });
  const given = Redacted.value(server.accessKey);
  const instead = yield* Effect.promise(() => signWith(given, "hub-key-v1"));
  const startKey = Effect.gen(function* () {
    if (server.saveKey !== undefined) return given;
    const saved = Option.getOrElse(yield* records.getMeta(REPLACEMENT), () => "");
    if (saved === "") return given;
    const replacement = JSON.parse(saved) as Replacement;
    if (replacement.instead === instead) return replacement.key;
    yield* records.setMeta(REPLACEMENT, "");
    return given;
  });
  const firstKey = yield* startKey;
  let current = yield* Effect.promise(() => prepare(firstKey));

  const digest = (text: string) => Effect.promise(() => signWith(current.key, text));
  const replaceKey = Effect.fn("Auth.replaceKey")(function* (key: string) {
    const next = yield* Effect.promise(() => prepare(key));
    yield* server.saveKey === undefined ? records.setMeta(REPLACEMENT, JSON.stringify({ key, instead } satisfies Replacement)) : server.saveKey(key);
    current = next;
  }, Effect.uninterruptible);

  // Comparing digests hides the key's length too.
  const isKey = (key: string) => Effect.map(digest(key), (value) => sameText(value, current.keyDigest));

  const isAllowed = Effect.fnUntraced(function* (credentials: Credentials) {
    const bearer = credentials.authorization?.startsWith("Bearer ")
      ? credentials.authorization.slice("Bearer ".length)
      : undefined;
    if (bearer !== undefined) return yield* isKey(bearer);
    if (credentials.cookie === undefined || !sameText(credentials.cookie, current.session)) return false;
    // Browsers attach the cookie by themselves, so another site's page must not be able to use it.
    return credentials.origin === undefined
      ? credentials.method === "GET" || credentials.method === "HEAD"
      : hostOf(credentials.origin) === credentials.host;
  });

  return Auth.of({
    key: Effect.sync(() => current.key),
    replaceKey,
    isKey,
    sessionCookie: Effect.sync(() => current.session),
    isAllowed,
    isRequestAllowed: (request) => isAllowed(credentialsOf(request)),
    digest,
  });
});

export const layer = Layer.effect(Auth, make);
