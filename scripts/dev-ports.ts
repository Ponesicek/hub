/** The ports a checkout develops on. Each git worktree has its own, so that many can run at once. */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

export interface DevPorts {
  readonly server: number;
  readonly web: number;
}

/** The checkout this file is in. */
export const checkout = resolve(import.meta.dirname, "..");

const MAIN: DevPorts = { server: 4780, web: 5190 };

// Worktrees take three ports each from 20000 to 29999: clear of the ones above, of the installed
// hub's, of those browsers refuse to open and of those the system hands out by itself.
const FIRST = 20_000;
const WORKTREES = 3333;

/** Whether `directory` is a linked worktree, whose `.git` is a file that names its real place. */
export const isLinkedWorktree = (directory: string): boolean => {
  try {
    return /^gitdir:.*[\\/]worktrees[\\/][^\\/]+\s*$/m.test(readFileSync(join(directory, ".git"), "utf8"));
  } catch {
    return false;
  }
};

/** The first of a worktree's three ports. It follows from the path, so it is the same every time. */
const firstPort = (directory: string): number =>
  FIRST + (createHash("sha256").update(realpathSync(directory)).digest().readUInt32BE() % WORKTREES) * 3;

const portFrom = (env: NodeJS.ProcessEnv, name: string): number | undefined => {
  const text = env[name]?.trim();
  if (text === undefined || text === "") return undefined;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name} must be a port from 1 to 65535, not "${text}".`);
  }
  return port;
};

/** What `pnpm dev` listens on. `HUB_DEV_PORT` and `HUB_DEV_WEB_PORT` choose other ports. */
export const devPorts = (directory = checkout, env = process.env): DevPorts => {
  const first = isLinkedWorktree(directory) ? firstPort(directory) : undefined;
  const own = first === undefined ? MAIN : { server: first, web: first + 1 };
  return {
    server: portFrom(env, "HUB_DEV_PORT") ?? own.server,
    web: portFrom(env, "HUB_DEV_WEB_PORT") ?? own.web,
  };
};

/** Where the desktop app starts looking for a port in a worktree. Elsewhere it chooses by itself. */
export const desktopPort = (directory = checkout): number | undefined =>
  isLinkedWorktree(directory) ? firstPort(directory) + 2 : undefined;

/** Looks at both loopback addresses, because Vite may listen on either. */
export const isFree = async (port: number): Promise<boolean> => {
  const canListen = (host: string) =>
    new Promise<boolean>((done) => {
      const probe = createServer();
      // Without IPv6 nothing else can be listening there either.
      probe.once("error", (error: NodeJS.ErrnoException) => done(error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT"));
      probe.listen({ host, port, exclusive: true }, () => probe.close(() => done(true)));
    });
  return (await canListen("127.0.0.1")) && (await canListen("::1"));
};
