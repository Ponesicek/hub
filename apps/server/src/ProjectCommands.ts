import { DeviceProblem } from "@hub/contracts/rpc";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as NodePath from "node:path";

import * as Endpoint from "./Endpoint.ts";
import * as HubClient from "./HubClient.ts";
import * as Service from "./Service.ts";

const connect = Effect.fnUntraced(function* (directory: string) {
  const found = yield* Service.find(directory);
  if (found === undefined || !(yield* Effect.promise(() => Endpoint.hasKey(found.endpoint, found.key)))) {
    return yield* new DeviceProblem({ reason: "unreachable", message: "The hub isn't running on this computer. Start it with `hub start`." });
  }
  return yield* HubClient.connect(found);
});

/** `hub project add`. */
export const add = Effect.fnUntraced(function* (directory: string, folder: string, name: string | undefined) {
  const hub = yield* connect(directory);
  const path = NodePath.resolve(folder);
  const added = yield* hub.AddFolder({ path, ...(name === undefined ? {} : { name }) });
  const said = {
    added: `Added the project "${added.name}", with the folder ${path}.`,
    linked: `"${added.name}" has the folder ${path} on this computer now.`,
    known: `"${added.name}" already has the folder ${path} on this computer.`,
  };
  yield* Console.log(said[added.outcome]);
}, Effect.scoped);

/** `hub project import`. */
export const importT3 = Effect.fnUntraced(function* (directory: string, auto: "on" | "off" | undefined) {
  const hub = yield* connect(directory);
  if (auto === "off") {
    yield* hub.FollowT3({ on: false });
    return yield* Console.log("New projects in T3 Code stay there from now on.");
  }
  const { added, linked } = yield* hub.ImportT3Projects();
  for (const name of added) yield* Console.log(`Added the project "${name}".`);
  for (const name of linked) yield* Console.log(`"${name}" has its folder on this computer now.`);
  if (added.length + linked.length === 0) yield* Console.log("T3 Code has no projects that are new here.");
  if (auto === undefined) return;
  yield* hub.FollowT3({ on: true });
  yield* Console.log("New projects in T3 Code come here by themselves from now on.");
}, Effect.scoped);
