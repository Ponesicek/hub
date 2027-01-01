import type { Machine } from "@hub/contracts/rpc";
import { useEffect } from "react";

import { hub } from "./hub.ts";
import { makeCell } from "./ui/store.ts";

/** What the home hub last said about each machine. Null while nobody can say. */
const known = makeCell<ReadonlyMap<string, Machine> | null>(null);

export const askForMachines = (): Promise<void> =>
  hub
    .call((rpc) => rpc.ListMachines())
    .then((found) => known.set(new Map(found.map((machine) => [machine.id, machine]))))
    .catch(() => known.set(null));

/** Undefined when it can't be known: the home hub is out of reach, or that machine has an older hub, which doesn't say. */
export const isOn = (deviceId: string): boolean | undefined => known.get()?.get(deviceId)?.isOn;
/** Machines with an older hub don't ask before they start a task, so it can't be taken away from them. */
export const canMoveFrom = (deviceId: string): boolean => known.get()?.has(deviceId) === true;
export const useMachines = known.use;

/** Keeps the answer fresh while someone looks. */
export const useFreshMachines = (): void => {
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState === "visible" && hub.store.getSnapshot().connection !== "signed-out") void askForMachines();
    };
    ask();
    const timer = setInterval(ask, 60_000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, []);
};
