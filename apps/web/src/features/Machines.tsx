import { dayOf } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";

import { Button } from "~/components/ui/button.tsx";

import { hub, useHubState, useServer, useToday } from "../hub.ts";
import { useMachines } from "../machines.ts";
import { clockTime, relativeDay } from "../ui/format.ts";
import { Row } from "./SettingsRow.tsx";

/** Every computer that runs your hub, and whether it can work on something now. */
export const Machines = () => {
  const state = useHubState();
  const machines = useMachines();
  const server = useServer();
  const today = useToday();
  const devices = [...state.device.values()].sort((a, b) => a.name.localeCompare(b.name));
  const shown = devices.filter((device) => device.hiddenAt === null);
  const hidden = devices.filter((device) => device.hiddenAt !== null);
  const isHere = (id: string) => server?.deviceId === id;

  const describe = (id: string): string => {
    const machine = machines?.get(id);
    if (machines === null) return isHere(id) ? "On" : "Your hub can’t be reached, so nobody knows whether it’s on.";
    if (machine === undefined) return "It has an older version of Hub, which doesn’t say whether it’s on.";
    const day = dayOf(machine.seenAt);
    const on = machine.isOn || isHere(id) ? "On" : `Off since ${relativeDay(day, today)} at ${clockTime(machine.seenAt)}`;
    return `${on}, version ${machine.version}${machine.t3 ? "" : ", without T3 Code"}`;
  };

  return (
    <>
      {shown.map(({ id, name }) => (
        <Row key={id} label={name} hint={describe(id)}>
          {!isHere(id) && (
            <Button variant="outline" aria-label={`Hide ${name}`} onClick={() => hub.act(Rules.hideDevice(id, Date.now()), `Hid ${name}`)}>Hide</Button>
          )}
        </Row>
      ))}
      {hidden.map(({ id, name }) => (
        <Row key={id} label={name} hint="Hidden. Nothing is given to it.">
          <Button variant="ghost" aria-label={`Show ${name} again`} onClick={() => hub.act(Rules.hideDevice(id, null))}>Show again</Button>
        </Row>
      ))}
    </>
  );
};
