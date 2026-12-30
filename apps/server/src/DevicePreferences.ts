import type { DeviceSettings } from "@hub/contracts/rpc";
import { Records } from "@hub/server-core/Records";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";

import { DeviceConfig } from "./DeviceConfig.ts";

/** Settings that only make sense on this computer, so they never sync. */
export class DevicePreferences extends Context.Service<
  DevicePreferences,
  {
    readonly get: Effect.Effect<DeviceSettings, SqlError>;
    readonly save: (settings: DeviceSettings) => Effect.Effect<void, SqlError>;
    /** Lets other devices know this one exists and what it's called. */
    readonly introduce: Effect.Effect<void, SqlError>;
  }
>()("@hub/server/DevicePreferences") {}

const make = Effect.gen(function* () {
  const records = yield* Records;
  const config = yield* DeviceConfig;
  const read = (key: string, fallback: string) =>
    Effect.map(records.getMeta(key), Option.getOrElse(() => fallback));

  const get = Effect.gen(function* () {
    return {
      name: yield* read("device.name", config.defaultName),
      editorCommand: yield* read("device.editorCommand", "code"),
      t3Command: yield* read("device.t3Command", "t3"),
      t3Model: yield* read("device.t3Model", ""),
    };
  });
  const introduce = Effect.gen(function* () {
    const { name } = yield* get;
    const now = yield* Clock.currentTimeMillis;
    yield* records.act(["device"], () => [{ kind: "device", id: config.deviceId, fields: { name, lastSeenAt: now } }]);
  });
  const save = Effect.fn("DevicePreferences.save")(function* (settings: DeviceSettings) {
    yield* records.setMeta("device.name", settings.name);
    yield* records.setMeta("device.editorCommand", settings.editorCommand);
    yield* records.setMeta("device.t3Command", settings.t3Command);
    yield* records.setMeta("device.t3Model", settings.t3Model);
    yield* introduce;
  });
  return DevicePreferences.of({ get, save, introduce });
});

export const layer = Layer.effect(DevicePreferences, make);
