import { Home, LocalHome, type HomeService } from "@hub/server-core/Home";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Sync } from "./Sync.ts";

/** Asks the home hub this computer is connected to. Without one, this computer is the home hub. */
export const layer = Layer.effect(
  Home,
  Effect.gen(function* () {
    const sync = yield* Sync;
    const here = yield* LocalHome;
    return Home.of({
      checkIn: (machine) => sync.atHome((rpc) => rpc.CheckIn(machine), here.checkIn(machine)),
      machines: sync.atHome((rpc) => rpc.ListMachines(), here.machines),
      claim: (claim) => sync.atHome((rpc) => Effect.map(rpc.ClaimHandoff(claim), ({ granted }) => granted), here.claim(claim)),
      move: (claim) => sync.atHome((rpc) => rpc.MoveHandoff(claim), here.move(claim)),
      address: here.address,
      setAddress: (address) => sync.atHome((rpc) => rpc.SetPublicAddress(address), here.setAddress(address)),
      share: (noteId) => sync.atHome((rpc) => rpc.ShareNote({ noteId }), here.share(noteId)),
      unshare: (noteId) => sync.atHome((rpc) => rpc.UnshareNote({ noteId }), here.unshare(noteId)),
      shares: sync.atHome((rpc) => rpc.ListShares(), here.shares),
    } satisfies HomeService);
  }),
);
