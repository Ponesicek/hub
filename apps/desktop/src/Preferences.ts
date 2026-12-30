import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { app } from "electron";

const Bounds = Schema.Struct({ x: Schema.Int, y: Schema.Int, width: Schema.Int, height: Schema.Int });

const Values = Schema.Struct({
  port: Schema.Int,
  shortcut: Schema.String,
  bounds: Schema.NullOr(Bounds),
  maximized: Schema.Boolean,
});
export type Values = typeof Values.Type;

/** `HUB_PORT` keeps a development copy away from the port of the installed app. */
const defaults: Values = { port: Number(process.env["HUB_PORT"] ?? 4790), shortcut: "Control+Shift+Space", bounds: null, maximized: false };

/** What the desktop app itself remembers. Everything else is in the hub. */
export class Preferences extends Context.Service<
  Preferences,
  { readonly get: Effect.Effect<Values>; readonly update: (change: Partial<Values>) => Effect.Effect<void> }
>()("@hub/desktop/Preferences") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(app.getPath("userData"), "desktop.json");
  const json = Schema.fromJsonString(Values);
  const saved = yield* fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeEffect(json)),
    Effect.orElseSucceed(() => defaults),
  );
  const values = yield* Ref.make(saved);
  return Preferences.of({
    get: Ref.get(values),
    update: Effect.fn("Preferences.update")(function* (change: Partial<Values>) {
      const next = yield* Ref.updateAndGet(values, (old) => ({ ...old, ...change }));
      yield* Schema.encodeEffect(json)(next).pipe(
        Effect.flatMap((text) => fs.writeFileString(file, text)),
        Effect.catch((error) => Effect.logWarning("Couldn't save the window settings", error)),
      );
    }),
  });
});

export const layer = Layer.effect(Preferences, make);
