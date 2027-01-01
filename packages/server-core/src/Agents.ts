import { AgentProblem, type Agent, type AgentQuestion } from "@hub/contracts/rpc";
import { newId } from "@hub/domain/ids";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { Auth, sameText, toBase64Url } from "./Auth.ts";

const CODE_MS = 5 * 60_000;
const ACCESS_MS = 60 * 60_000;
/** A client whose connection broke during a renewal may use the token it had once more. */
const RENEWAL_GRACE_MS = 60_000;
/** How exact "last used" is. Writing it down for every call would be a waste. */
const USED_STEP_MS = 10 * 60_000;

/** OAuth's own word for what went wrong, for the client, and a sentence for whoever reads its log. */
export class TokenRefused extends Schema.TaggedError<TokenRefused>()("TokenRefused", {
  error: Schema.Literals(["invalid_request", "invalid_grant", "invalid_target", "unsupported_grant_type", "invalid_redirect_uri", "invalid_client_metadata"]),
  message: Schema.String,
}) {}

export interface Tokens {
  readonly access_token: string;
  readonly token_type: "Bearer";
  readonly expires_in: number;
  readonly refresh_token: string;
}

interface Row {
  readonly id: string;
  readonly name: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly refresh: string | null;
  readonly refreshBefore: string | null;
  readonly renewedAt: number;
  readonly createdAt: number;
  readonly usedAt: number;
}

const isLoopback = (url: URL): boolean => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
/** What a browser would run or open by itself, instead of handing it to another program. */
const unsafeSchemes = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "view-source:", "filesystem:", "ws:", "wss:", "ftp:"]);

/** Where a client may want its answer: a website, or a program on the same computer. */
const isReturnAddress = (text: string): boolean => {
  if (text.length > 1000 || !URL.canParse(text) || text.includes("#") || !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return false;
  const url = new URL(text);
  return url.username === "" && url.password === "" && !unsafeSchemes.has(url.protocol) && (url.protocol !== "http:" || isLoopback(url));
};

/** A program on this computer takes whatever port is free, so there the port may differ. */
const isSameAddress = (registered: string, given: string): boolean => {
  if (registered === given) return true;
  const [a, b] = [new URL(registered), new URL(given)];
  if (a.protocol !== "http:" || !isLoopback(a)) return false;
  a.port = b.port;
  return a.href === b.href;
};

/** What a person recognises: the website, or the program's own scheme. */
const placeOf = (address: string): string => {
  const url = new URL(address);
  return isLoopback(url) ? "a program on this computer" : url.protocol === "https:" ? url.host : `the program for ${url.protocol}//`;
};

const Client = Schema.fromJsonString(Schema.Struct({ name: Schema.String, returns: Schema.Array(Schema.String) }));

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Lets agents in without the key, with OAuth: the agent's client introduces itself, you say yes in the
 * hub, and it gets tokens that open `/mcp` and nothing else.
 */
export class Agents extends Context.Service<
  Agents,
  {
    /** Anyone may ask for this, so nothing is stored: the id that the client gets says it all. */
    readonly register: (client: { readonly name: string | undefined; readonly returns: ReadonlyArray<string> }) => Effect.Effect<string, TokenRefused>;
    readonly describe: (question: AgentQuestion) => Effect.Effect<{ readonly name: string; readonly place: string; readonly refuseUrl: string }, AgentProblem>;
    /** You said yes. Returns where the browser goes, with a code that the client trades for tokens. */
    readonly allow: (question: AgentQuestion) => Effect.Effect<string, AgentProblem | SqlError>;
    readonly exchange: (form: URLSearchParams, origin: string) => Effect.Effect<Tokens, TokenRefused | SqlError>;
    readonly revoke: (token: string) => Effect.Effect<void, SqlError>;
    readonly isToken: (token: string) => Effect.Effect<boolean, SqlError>;
    readonly list: Effect.Effect<ReadonlyArray<Agent>, SqlError>;
    readonly remove: (id: string) => Effect.Effect<void, SqlError>;
    /** Forgets every agent that came in with an older key. None of their tokens work any more. */
    readonly forgetOld: Effect.Effect<void, SqlError>;
  }
>()("@hub/server-core/Agents") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Made with the key, so changing the key ends every agent's access as well.
  const { digest } = yield* Auth;

  const readClient = (id: string | null): Option.Option<typeof Client.Type> => {
    try {
      const bytes = Uint8Array.from(atob((id ?? "").replaceAll("-", "+").replaceAll("_", "/")), (letter) => letter.charCodeAt(0));
      return Option.filter(Schema.decodeOption(Client)(decoder.decode(bytes)), ({ returns }) => returns.every(isReturnAddress));
    } catch {
      return Option.none();
    }
  };

  const register: Agents["Service"]["register"] = Effect.fnUntraced(function* ({ name, returns }) {
    if (returns.length === 0 || returns.length > 10 || !returns.every(isReturnAddress)) {
      return yield* new TokenRefused({ error: "invalid_redirect_uri", message: "Give 1 to 10 redirect_uris: https, or a program on the same computer." });
    }
    const shown = (name ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 80);
    return toBase64Url(encoder.encode(JSON.stringify({ name: shown === "" ? "An agent" : shown, returns })).buffer);
  });

  /** Checks everything a client asks for before any of it is shown or used. */
  const readQuestion = Effect.fnUntraced(function* ({ origin, query }: AgentQuestion) {
    const asked = new URLSearchParams(query);
    const clientId = asked.get("client_id") ?? "";
    const client = Option.getOrUndefined(readClient(clientId));
    if (client === undefined) return yield* new AgentProblem({ message: "The hub doesn't know this agent. Connect it again from its own settings." });
    const redirectUri = asked.get("redirect_uri") ?? (client.returns.length === 1 ? (client.returns[0] ?? "") : "");
    // Nothing is ever sent to an address that the client didn't name when it introduced itself.
    if (!isReturnAddress(redirectUri) || !client.returns.some((known) => isSameAddress(known, redirectUri))) {
      return yield* new AgentProblem({ message: "This agent wants its answer at an address that it didn't announce, so the hub refuses." });
    }
    const challenge = asked.get("code_challenge") ?? "";
    if (asked.get("response_type") !== "code" || asked.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge)) {
      return yield* new AgentProblem({ message: "This agent doesn't sign in the way the hub needs. It may need an update." });
    }
    const resource = asked.get("resource");
    if (resource !== null && !isOurs(resource, origin)) {
      return yield* new AgentProblem({ message: `This agent wants to use ${resource.slice(0, 200)}, and that isn't this hub.` });
    }
    const answer = (fields: Record<string, string>): string => {
      const url = new URL(redirectUri);
      const state = asked.get("state");
      for (const [name, value] of Object.entries({ ...fields, iss: origin, ...(state === null ? {} : { state }) })) url.searchParams.set(name, value);
      return url.href;
    };
    return { client, clientId, redirectUri, challenge, answer };
  });

  const describe: Agents["Service"]["describe"] = (question) =>
    Effect.map(readQuestion(question), ({ client, redirectUri, answer }) => ({
      name: client.name,
      place: placeOf(redirectUri),
      refuseUrl: answer({ error: "access_denied" }),
    }));

  const allow: Agents["Service"]["allow"] = Effect.fnUntraced(function* (question) {
    const { client, clientId, redirectUri, challenge, answer } = yield* readQuestion(question);
    const now = yield* Clock.currentTimeMillis;
    yield* sql`DELETE FROM agents WHERE refresh IS NULL AND codeUntil < ${now}`;
    const id = newId();
    const code = `${id}.${newId()}${newId()}`;
    yield* sql`INSERT INTO agents (id, name, clientId, redirectUri, challenge, code, codeUntil, codeUsed, renewedAt, createdAt, usedAt)
      VALUES (${id}, ${client.name}, ${clientId}, ${redirectUri}, ${challenge}, ${yield* digest(`agent-code:${code}`)}, ${now + CODE_MS}, 0, ${now}, ${now}, ${now})`;
    return answer({ code });
  });

  const remove = (id: string) => Effect.asVoid(sql`DELETE FROM agents WHERE id = ${id}`);

  /** New tokens for an agent, unless someone else has just renewed them. */
  const issue = Effect.fnUntraced(function* (id: string, before: { readonly refresh: string | null; readonly used: string | null }) {
    const now = yield* Clock.currentTimeMillis;
    const refresh = `${id}.${newId()}${newId()}`;
    const saved = yield* sql`UPDATE agents SET refresh = ${yield* digest(`agent-refresh:${refresh}`)}, refreshBefore = ${before.used}, renewedAt = ${now}, usedAt = ${now}
      WHERE id = ${id} AND refresh IS ${before.refresh} RETURNING id`;
    if (saved.length === 0) return yield* new TokenRefused({ error: "invalid_grant", message: "These tokens have just been renewed." });
    const until = now + ACCESS_MS;
    return {
      access_token: `${id}.${until}.${yield* digest(`agent-access:${id}:${until}`)}`,
      token_type: "Bearer",
      expires_in: ACCESS_MS / 1000,
      refresh_token: refresh,
    } satisfies Tokens;
  });

  const invalid = (message: string) => new TokenRefused({ error: "invalid_grant", message });

  const tradeCode = Effect.fnUntraced(function* (form: URLSearchParams) {
    const code = yield* digest(`agent-code:${form.get("code") ?? ""}`);
    const now = yield* Clock.currentTimeMillis;
    // Marking it and reading it in one step means that only one request can ever have it.
    const [row] = yield* sql<Row>`UPDATE agents SET codeUsed = 1 WHERE code = ${code} AND codeUsed = 0 AND codeUntil > ${now} RETURNING *`;
    if (row === undefined) {
      // Used twice, so somebody else saw it. What the first one got may be in the wrong hands.
      yield* sql`DELETE FROM agents WHERE code = ${code}`;
      return yield* invalid("This code is unknown, too old, or was used before.");
    }
    const verifier = form.get("code_verifier") ?? "";
    const proof = toBase64Url(yield* Effect.promise(() => crypto.subtle.digest("SHA-256", encoder.encode(verifier))));
    const redirectUri = form.get("redirect_uri");
    if (!sameText(proof, row.challenge) || form.get("client_id") !== row.clientId || (redirectUri !== null && redirectUri !== row.redirectUri)) {
      yield* remove(row.id);
      return yield* invalid("This code belongs to another client.");
    }
    return yield* issue(row.id, { refresh: null, used: null });
  });

  const renew = Effect.fnUntraced(function* (form: URLSearchParams) {
    const given = form.get("refresh_token") ?? "";
    const used = yield* digest(`agent-refresh:${given}`);
    const [row] = yield* sql<Row>`SELECT * FROM agents WHERE refresh = ${used} OR refreshBefore = ${used}`;
    if (row === undefined || form.get("client_id") !== row.clientId) return yield* invalid("This token isn't valid any more.");
    if (row.refresh !== used && row.renewedAt < (yield* Clock.currentTimeMillis) - RENEWAL_GRACE_MS) {
      yield* remove(row.id);
      return yield* invalid("This token was replaced long ago. To be safe, the agent has to be connected again.");
    }
    return yield* issue(row.id, { refresh: row.refresh, used });
  });

  const exchange: Agents["Service"]["exchange"] = Effect.fnUntraced(function* (form, origin) {
    const resource = form.get("resource");
    if (resource !== null && !isOurs(resource, origin)) return yield* new TokenRefused({ error: "invalid_target", message: "That isn't this hub." });
    if (form.get("grant_type") === "authorization_code") return yield* tradeCode(form);
    if (form.get("grant_type") === "refresh_token") return yield* renew(form);
    return yield* new TokenRefused({ error: "unsupported_grant_type", message: "Use authorization_code or refresh_token." });
  });

  /** The agent that an access token belongs to. Its signature is checked first, so a made-up one costs no reading. */
  const ownerOf = Effect.fnUntraced(function* (token: string) {
    const [, id = "", until = "", signature = ""] = /^([0-9a-z]{16})\.(\d{13,15})\.([\w-]{43})$/.exec(token) ?? [];
    return id !== "" && sameText(signature, yield* digest(`agent-access:${id}:${until}`)) && Number(until) > (yield* Clock.currentTimeMillis) ? id : undefined;
  });

  const isToken: Agents["Service"]["isToken"] = Effect.fnUntraced(function* (token) {
    const id = yield* ownerOf(token);
    if (id === undefined) return false;
    const [row] = yield* sql<Row>`SELECT * FROM agents WHERE id = ${id}`;
    if (row === undefined) return false;
    const now = yield* Clock.currentTimeMillis;
    if (row.usedAt < now - USED_STEP_MS) yield* sql`UPDATE agents SET usedAt = ${now} WHERE id = ${id}`;
    return true;
  });

  const revoke: Agents["Service"]["revoke"] = Effect.fnUntraced(function* (token) {
    const id = yield* ownerOf(token);
    const used = yield* digest(`agent-refresh:${token}`);
    yield* sql`DELETE FROM agents WHERE id = ${id ?? ""} OR refresh = ${used}`;
  });

  const list = sql<Row>`SELECT * FROM agents WHERE refresh IS NOT NULL ORDER BY createdAt DESC`.pipe(
    Effect.map((rows) => rows.map(({ id, name, redirectUri, createdAt, usedAt }) => ({ id, name, place: placeOf(redirectUri), createdAt, usedAt }))),
  );

  const forgetOld = Effect.gen(function* () {
    const mark = yield* digest("agents-v1");
    yield* sql`DELETE FROM agents WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = 'agents.key' AND value = ${mark})`;
    yield* sql`INSERT INTO meta (key, value) VALUES ('agents.key', ${mark}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  });
  // The key may have changed while the hub was off.
  yield* forgetOld;

  return Agents.of({ register, describe, allow, exchange, revoke, isToken, list, remove, forgetOld });
});

/** The address that tokens are for. Some clients leave out the path or add a slash. */
const isOurs = (resource: string, origin: string): boolean => [`${origin}/mcp`, origin].includes(resource.replace(/\/$/, ""));

export const layer = Layer.effect(Agents, make);
