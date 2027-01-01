import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as NodeHttp from "node:http";

/**
 * How programs on this computer reach the service: the desktop app, the command line, and the
 * service itself when it looks for another one. Only Node in here, because the app bundles it too.
 */
export type Endpoint = { readonly socketPath: string } | { readonly port: number };

/** What `running.json` says, which only this user can read. 0.3.4 and older always have a port. */
export interface Running {
  readonly pid: number;
  readonly port?: number;
  readonly socket?: string;
  readonly background?: boolean;
  readonly build?: string;
}
export const endpointOf = ({ socket, port }: Running): Endpoint | undefined =>
  socket !== undefined ? { socketPath: socket } : port !== undefined ? { port } : undefined;

/** A socket has no name of its own, and a proof is always for a name. */
const SERVICE_HOST = "hub.service";
const hostOf = (endpoint: Endpoint): string => ("port" in endpoint ? `127.0.0.1:${endpoint.port}` : SERVICE_HOST);

export interface Question {
  readonly path: string;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array | undefined;
  readonly timeoutMs?: number;
}
export interface Answer {
  readonly status: number;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly text: string;
}

export const open = (endpoint: Endpoint, { path, method = "GET", headers = {}, body }: Question): Promise<NodeHttp.IncomingMessage> =>
  new Promise((resolve, reject) => {
    const to = "port" in endpoint ? { host: "127.0.0.1", port: endpoint.port } : { socketPath: endpoint.socketPath };
    const length = body === undefined ? {} : { "content-length": Buffer.byteLength(body) };
    const request = NodeHttp.request({ ...to, path, method, headers: { host: hostOf(endpoint), ...headers, ...length } }, resolve);
    request.once("error", reject);
    request.end(body);
  });

export const ask = async (endpoint: Endpoint, question: Question): Promise<Answer> => {
  const ask_ = async () => {
    const response = await open(endpoint, question);
    const chunks: Array<Buffer> = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    return { status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString("utf8") };
  };
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The hub didn't answer in time")), question.timeoutMs ?? 10_000);
  });
  return Promise.race([ask_(), tooLate]).finally(() => clearTimeout(timer));
};

export const isHub = (endpoint: Endpoint): Promise<boolean> =>
  ask(endpoint, { path: "/api/health", timeoutMs: 2000 }).then(
    ({ text }) => (JSON.parse(text) as { app?: string }).app === "hub",
    () => false,
  ).catch(() => false);

/** The same text as `proofText` in `server-core/Auth.ts`. */
const proofFor = (key: string, host: string, nonce: string): string =>
  createHmac("sha256", key).update(`hub-proof-v1\n${host}\n${nonce}`).digest("base64url");

/**
 * Whether what answers there has this hub's key. Ask before sending the key: on Windows another user
 * of the computer could have taken the pipe's name, and anything can listen on a port.
 */
export const hasKey = async (endpoint: Endpoint, key: string): Promise<boolean> => {
  const nonce = randomBytes(24).toString("base64url");
  try {
    const { text } = await ask(endpoint, { path: `/api/prove?nonce=${nonce}`, timeoutMs: 2000 });
    const given = Buffer.from(String((JSON.parse(text) as { proof?: string }).proof));
    const right = Buffer.from(proofFor(key, hostOf(endpoint), nonce));
    return given.length === right.length && timingSafeEqual(given, right);
  } catch {
    return false;
  }
};

/** One RPC without the client library, for the few that the desktop app needs. */
export const call = async <A>(endpoint: Endpoint, key: string, tag: string, payload: unknown = null): Promise<A> => {
  const { text } = await ask(endpoint, {
    path: "/api/rpc",
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify([{ _tag: "Request", id: "1", tag, payload, headers: [] }]),
  });
  const [answer] = JSON.parse(text) as ReadonlyArray<{ exit?: { _tag: string; value?: A; cause?: ReadonlyArray<{ error?: { message?: string } }> } }>;
  if (answer?.exit?._tag === "Success") return answer.exit.value as A;
  throw new Error(answer?.exit?.cause?.[0]?.error?.message ?? `The hub couldn't do this (${tag}).`);
};
