import { HomeProblem } from "@hub/contracts/rpc";
import { Home, LocalHome, type Claim, type HomeService } from "@hub/server-core/Home";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Sync } from "./Sync.ts";

/** Asks the home hub this computer is connected to. Without one, this computer is the home hub. */
export const layer = Layer.effect(
  Home,
  Effect.gen(function* () {
    const sync = yield* Sync;
    const here = yield* LocalHome;
    /** The home hub that a request was made for may still give it to another machine. Only that one can answer. */
    const ifOurs = <A, E>(claim: Claim, ask: Effect.Effect<A, E>, otherwise: Effect.Effect<A, E>) =>
      Effect.flatMap(sync.isFromElsewhere(claim), (elsewhere) => (elsewhere ? otherwise : ask));
    return Home.of({
      checkIn: (machine) => sync.atHome((rpc) => rpc.CheckIn(machine), here.checkIn(machine)),
      machines: sync.atHome((rpc) => rpc.ListMachines(), here.machines),
      claim: (claim) =>
        ifOurs(claim, sync.atHome((rpc) => Effect.map(rpc.ClaimHandoff(claim), ({ granted }) => granted), here.claim(claim)), Effect.succeed(false)),
      move: (claim) =>
        ifOurs(
          claim,
          sync.atHome((rpc) => rpc.MoveHandoff(claim), here.move(claim)),
          Effect.fail(new HomeProblem({ message: "Your hub before this one could still start it. Put the task back in Next first." })),
        ),
      address: here.address,
      setAddress: (address) => sync.atHome((rpc) => rpc.SetPublicAddress(address), here.setAddress(address)),
      share: (noteId) => sync.atHome((rpc) => rpc.ShareNote({ noteId }), here.share(noteId)),
      unshare: (noteId) => sync.atHome((rpc) => rpc.UnshareNote({ noteId }), here.unshare(noteId)),
      shares: sync.atHome((rpc) => rpc.ListShares(), here.shares),
      replaceKey: sync.replaceKey.pipe(
        Effect.catchTags({
          DeviceProblem: ({ reason, message }) =>
            Effect.fail(new HomeProblem({ message: reason === "wrong-key" ? "Your home hub has another key by now. Enter that one under “Your home hub” first." : message })),
        }),
      ),
    } satisfies HomeService);
  }),
);
