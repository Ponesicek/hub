import { dayOf } from "@hub/domain/days";
import * as Rules from "@hub/domain/rules";
import { useState } from "react";

import { Select } from "~/components/form.tsx";
import { Button } from "~/components/ui/button.tsx";

import { hub, useHubState, useServer, useToday } from "../hub.ts";
import { useMachines } from "../machines.ts";
import { clockTime, relativeDay } from "../ui/format.ts";
import { MachineProjects } from "./MachineProjects.tsx";
import { Row } from "./SettingsRow.tsx";

/** Every computer that runs your hub, and whether it can work on something now. */
export const Machines = () => {
  const state = useHubState();
  const machines = useMachines();
  const server = useServer();
  const today = useToday();
  const [openId, setOpenId] = useState<string | null>(null);
  const shown = Rules.shownDevices(state);
  const hidden = [...state.device.values()].filter((device) => device.hiddenAt !== null).sort((a, b) => a.name.localeCompare(b.name));
  const opened = shown.find(({ id }) => id === openId);
  const standard = shown.find(({ id }) => id === Rules.settingsOf(state).defaultDeviceId);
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
      {(shown.length > 1 || standard !== undefined) && (
        <Row wide label="Default computer" hint="Where T3 Code works when it has the project’s folder and is on. A project’s settings can name another one." htmlFor="default-computer">
          <Select id="default-computer" className="max-w-60 max-sm:w-full" value={standard?.id ?? ""} onChange={(event) => hub.act(Rules.editSettings(state, { defaultDeviceId: event.target.value || null }), "Changed the default computer")}>
            <option value="">The one I’m at</option>
            {shown.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Row>
      )}
      {shown.map(({ id, name }) => (
        <Row key={id} label={name} hint={describe(id)}>
          <Button variant="outline" aria-label={`Projects on ${name}`} onClick={() => setOpenId(id)}>Projects</Button>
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
      {opened !== undefined && <MachineProjects device={opened} onClose={() => setOpenId(null)} />}
    </>
  );
};
