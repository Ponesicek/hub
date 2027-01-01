import { DeviceProblem, type Address, type CloudflareAccount, type Zone } from "@hub/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";

import * as Cloudflare from "./Cloudflare.ts";
import { DeviceConfig, randomKey } from "./DeviceConfig.ts";

/** Kept in the data folder, for this user only. The token can change the Workers of the account. */
const Saved = Schema.fromJsonString(
  Schema.Struct({
    token: Schema.String,
    accountId: Schema.String,
    name: Schema.String,
    url: Schema.String,
    key: Schema.String,
    /** For your domains. It becomes the token once it has shown that it can change the hub too. */
    domainToken: Schema.optionalKey(Schema.String),
  }),
);
type Saved = typeof Saved.Type;

/** Puts the hub on your Cloudflare account, and new versions of it later. */
export class Hosting extends Context.Service<
  Hosting,
  {
    readonly accounts: (token: string) => Effect.Effect<ReadonlyArray<CloudflareAccount>, DeviceProblem>;
    /** With `current`, takes over updating the hub this computer is connected to, for example with a new token. */
    readonly setUp: (options: {
      readonly token: string;
      readonly accountId: string;
      readonly current: Option.Option<Address>;
    }) => Effect.Effect<Address, DeviceProblem>;
    /** Whether this computer can put new versions on the hub at this address. */
    readonly updates: (url: string) => Effect.Effect<boolean>;
    readonly update: (url: string) => Effect.Effect<void, DeviceProblem>;
    /** The domains in the account of the hub at `url`. With a token, uses that one for them from now on. */
    readonly domains: (url: string, token?: string) => Effect.Effect<ReadonlyArray<Zone>, DeviceProblem>;
    /** Leads a name in one of your domains to the hub at `url`, and returns its address. */
    readonly attach: (url: string, hostname: string, zone: Zone) => Effect.Effect<string, DeviceProblem>;
    readonly detach: (url: string, hostname: string) => Effect.Effect<void, DeviceProblem>;
    /** Remembers the hub's new key, in case the hub has to be put there again from nothing. */
    readonly keepKey: (url: string, key: string) => Effect.Effect<void, DeviceProblem>;
    /** Deletes the token, unless it's for the hub at this address. */
    readonly forget: (except?: string) => Effect.Effect<void>;
  }
>()("@hub/server/Hosting") {}

export interface Options {
  readonly endpoints: Cloudflare.Endpoints;
  /** Null when the hub runs from its source. */
  readonly built: Cloudflare.Built | null;
}

const NAMES = ["hub", "my-hub", "hub-2", "hub-3", "hub-4"];
const cloudflareProblem = (message: string) => new DeviceProblem({ reason: "cloudflare", message });

const toProblem = (error: Cloudflare.CloudflareError): DeviceProblem => {
  if (error.status === 0) return new DeviceProblem({ reason: "unreachable", message: "Couldn't reach Cloudflare. Try again." });
  // It answers 400 to text that can't be a token at all.
  if (error.status === 401 || error.status === 403 || (error.status === 400 && [6003, 6111].includes(error.code))) {
    return cloudflareProblem("Cloudflare didn't accept this token. Make a new one with the link, and don't change its permissions.");
  }
  return cloudflareProblem(`Cloudflare said: ${error.message}`);
};

const make = Effect.fnUntraced(function* ({ endpoints, built }: Options) {
  const http = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { directory } = yield* DeviceConfig;
  const file = path.join(directory, "cloudflare.json");
  const oneAtATime = yield* Semaphore.make(1);

  const clientFor = (token: string) => Cloudflare.make({ http, api: endpoints.api, token });
  const saved = fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeEffect(Saved)), Effect.option);
  const save = (value: Saved) =>
    Schema.encodeEffect(Saved)(value).pipe(
      Effect.flatMap((text) => fs.writeFileString(file, text, { mode: 0o600 })),
      Effect.mapError(() => cloudflareProblem("Couldn't save the token on this computer.")),
    );

  const isHub = (url: string) =>
    http.get(`${url}/api/health`).pipe(
      Effect.flatMap((response) => response.json),
      Effect.map((body) => typeof body === "object" && body !== null && "app" in body && body["app"] === "hub"),
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => false),
      Effect.scoped,
    );

  const deploy = Effect.fnUntraced(function* ({ token, accountId, name, key }: Saved) {
    if (built === null) return yield* cloudflareProblem("This hub runs from its source. Run `pnpm build`, and start the built one.");
    yield* clientFor(token).deploy(accountId, name, key, built).pipe(Effect.mapError(toProblem));
  });

  const accounts = Effect.fn("Hosting.accounts")(function* (token: string) {
    const found = yield* clientFor(token.trim()).accounts.pipe(Effect.mapError(toProblem));
    if (found.length > 0) return found;
    return yield* cloudflareProblem("This token opens no account. Make a new one with the link, and don't change its permissions.");
  });

  const setUp = Effect.fn("Hosting.setUp")(function* (options: Parameters<Hosting["Service"]["setUp"]>[0]) {
    const { accountId, current } = options;
    const token = options.token.trim();
    const cloudflare = clientFor(token);
    const taken = new Set((yield* cloudflare.scripts(accountId).pipe(Effect.mapError(toProblem))).map(({ id }) => id));
    const letters = Buffer.from(crypto.getRandomValues(new Uint8Array(4))).toString("hex");
    const subdomain = yield* cloudflare.subdomain(accountId, `my-${letters}`).pipe(Effect.mapError(toProblem));
    const urlOf = (name: string) => endpoints.hubAt(name, subdomain);

    const choose = Effect.gen(function* () {
      if (Option.isSome(current)) {
        const { url, key } = current.value;
        const name = [...taken].find((script) => urlOf(script) === url);
        if (name === undefined) return yield* cloudflareProblem(`This account doesn't have the hub at ${url}.`);
        return { name, url, key };
      }
      // Setting it up stopped halfway before, so go on with the same one.
      const before = yield* saved;
      if (Option.isSome(before) && before.value.accountId === accountId) {
        return { name: before.value.name, url: urlOf(before.value.name), key: before.value.key };
      }
      for (const name of NAMES) {
        const url = urlOf(name);
        if (!taken.has(name)) return { name, url, key: randomKey() };
        if (yield* isHub(url)) {
          return yield* cloudflareProblem(`This account already has a hub, at ${url}. Connect to it with its key instead.`);
        }
      }
      return yield* cloudflareProblem("This account has other Workers with every name the hub would use.");
    });
    const { name, url, key } = yield* choose;
    const next = { token, accountId, name, url, key };
    // A new hub's key is saved first, so that it isn't lost if this stops halfway. A new token for a
    // hub that runs has to work before it replaces the old one.
    if (Option.isNone(current)) yield* save(next);
    yield* deploy(next);
    if (Option.isSome(current)) yield* save(next);
    return { url, key };
  });

  const savedFor = (url: string) => Effect.map(saved, Option.filter((value) => value.url === url));

  const withToken = Effect.fnUntraced(function* (url: string) {
    const found = yield* savedFor(url);
    if (Option.isNone(found)) return yield* cloudflareProblem("Only the computer with the hub's Cloudflare token can do this. Choose “Do it from here” first.");
    return found.value;
  });

  const domains = Effect.fn("Hosting.domains")(function* (url: string, given?: string) {
    const known = yield* withToken(url);
    const token = given?.trim() ?? known.domainToken ?? known.token;
    const cloudflare = clientFor(token);
    const zones = yield* cloudflare.zones(known.accountId).pipe(Effect.mapError(toProblem));
    if (given !== undefined) {
      // It has to do everything that the old one did.
      const scripts = yield* cloudflare.scripts(known.accountId).pipe(Effect.mapError(toProblem));
      if (!scripts.some(({ id }) => id === known.name)) return yield* cloudflareProblem("This token is for another account than the one with your hub.");
      if (zones.length > 0) yield* save({ ...known, domainToken: token });
    }
    return zones;
  });

  const attach = Effect.fn("Hosting.attach")(function* (url: string, hostname: string, zone: Zone) {
    const name = hostname.trim().toLowerCase();
    if (!(name === zone.name || name.endsWith(`.${zone.name}`)) || !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$/.test(name)) {
      return yield* cloudflareProblem(`Use a name that ends in ${zone.name}, such as hub.${zone.name}.`);
    }
    const { domainToken, ...known } = yield* withToken(url);
    const { accountId, name: script } = known;
    const token = domainToken ?? known.token;
    const cloudflare = clientFor(token);
    const [taken] = yield* cloudflare.domains(accountId, name).pipe(Effect.mapError(toProblem));
    if (taken !== undefined && taken.service !== script) return yield* cloudflareProblem(`${name} leads to another Worker of yours. Choose another name.`);
    if (taken === undefined) {
      yield* cloudflare.attach(accountId, script, name, zone).pipe(Effect.mapError(toProblem));
      // Only a token that may change the hub can do that.
      if (domainToken !== undefined) yield* save({ ...known, token });
    }
    return endpoints.domainAt(name);
  });

  const detach = Effect.fn("Hosting.detach")(function* (url: string, hostname: string) {
    const { token, domainToken, accountId, name } = yield* withToken(url);
    const cloudflare = clientFor(domainToken ?? token);
    for (const domain of yield* cloudflare.domains(accountId, hostname).pipe(Effect.mapError(toProblem))) {
      if (domain.service === name) yield* cloudflare.detach(accountId, domain.id).pipe(Effect.mapError(toProblem));
    }
  });

  return Hosting.of({
    domains,
    attach: (url, hostname, zone) => oneAtATime.withPermit(attach(url, hostname, zone)),
    detach: (url, hostname) => oneAtATime.withPermit(detach(url, hostname)),
    accounts,
    setUp: (options) => oneAtATime.withPermit(setUp(options)),
    updates: (url) => Effect.map(savedFor(url), (found) => built !== null && Option.isSome(found)),
    update: (url) =>
      oneAtATime.withPermit(
        Effect.flatMap(
          savedFor(url),
          Option.match({
            onNone: () => Effect.fail(cloudflareProblem("This computer has no token for your hub on Cloudflare.")),
            onSome: deploy,
          }),
        ),
      ),
    keepKey: (url, key) =>
      oneAtATime.withPermit(Effect.flatMap(savedFor(url), (found) => (Option.isSome(found) ? save({ ...found.value, key }) : Effect.void))),
    forget: (except) =>
      Effect.flatMap(saved, (value) =>
        Option.isSome(value) && value.value.url === except ? Effect.void : Effect.ignore(fs.remove(file, { force: true })),
      ),
  });
});

export const layer = (options: Options) => Layer.effect(Hosting, make(options));
