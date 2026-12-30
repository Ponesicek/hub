import type { ServerInfo } from "@hub/contracts/rpc";
import { makeHub } from "@hub/client-runtime/Hub";
import type { Snapshot } from "@hub/client-runtime/HubStore";
import { indexedDbPersistence } from "@hub/client-runtime/Persistence";
import { dayOf } from "@hub/domain/days";
import type { HubState } from "@hub/domain/state";
import { useEffect, useState, useSyncExternalStore } from "react";

export const hub = makeHub({ origin: window.location.origin, persistence: indexedDbPersistence });

export const useSnapshot = (): Snapshot => useSyncExternalStore(hub.store.subscribe, hub.store.getSnapshot);
export const useHubState = (): HubState => useSyncExternalStore(hub.store.subscribe, () => hub.store.getSnapshot().state);

/** Today's date, updated when the day changes while the hub stays open. */
export const useToday = (): string => {
  const [today, setToday] = useState(() => dayOf(Date.now()));
  useEffect(() => {
    const update = () => setToday(dayOf(Date.now()));
    const timer = setInterval(update, 60_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return today;
};

let info: ServerInfo | undefined = (() => {
  try {
    const saved = localStorage.getItem("hub.server");
    return saved === null ? undefined : (JSON.parse(saved) as ServerInfo);
  } catch {
    return undefined;
  }
})();
const infoListeners = new Set<() => void>();
let asking = false;

/** Which server this is. Remembered, so the right buttons show while offline too. */
export const useServer = (): ServerInfo | undefined => {
  const { connection } = useSnapshot();
  useEffect(() => {
    if (connection !== "online" || asking) return;
    asking = true;
    hub
      .serverInfo()
      .then((value) => {
        info = value;
        localStorage.setItem("hub.server", JSON.stringify(value));
        for (const listener of infoListeners) listener();
      })
      .catch(() => (asking = false));
  }, [connection]);
  return useSyncExternalStore(
    (listener) => {
      infoListeners.add(listener);
      return () => infoListeners.delete(listener);
    },
    () => info,
  );
};

export const serverInfo = (): ServerInfo | undefined => info;
/** How this device signs the notes it writes. */
export const authorName = (): string => {
  const device = info?.deviceId == null ? undefined : hub.store.state.device.get(info.deviceId);
  return device?.name ?? (info?.kind === "device" ? info.name : "Browser");
};
