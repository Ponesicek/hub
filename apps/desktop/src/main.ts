import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { app, dialog, Menu } from "electron";

import * as Backend from "./Backend.ts";
import * as Desktop from "./Desktop.ts";
import * as Preferences from "./Preferences.ts";
import * as Windows from "./Windows.ts";

const layer = Desktop.layer.pipe(
  Layer.provide(Windows.layer),
  Layer.provide(Backend.layer),
  Layer.provide(Preferences.layer),
  Layer.provide(NodeServices.layer),
);

const start = async () => {
  await app.whenReady();
  // Copy, paste and undo work without a menu everywhere except on macOS.
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  const runtime = ManagedRuntime.make(layer);

  // Give the server time to close its database before the process ends.
  let closed = false;
  app.on("will-quit", (event) => {
    if (closed) return;
    event.preventDefault();
    void runtime.dispose().finally(() => {
      closed = true;
      app.quit();
    });
  });

  const exit = await runtime.runPromiseExit(Effect.void);
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause);
    const log = error instanceof Backend.BackendError ? error.log : "";
    dialog.showErrorBox("The hub couldn't start", `${error instanceof Error ? error.message : String(error)}\n\n${log}`);
    app.quit();
  }
};

app.setAppUserModelId("dev.ponesicek.hub");
// Lets the shortcut work under Wayland, where programs have to ask the desktop for one.
if (process.platform === "linux") app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
// The windows only hide, so the app keeps running until you choose Quit.
app.on("window-all-closed", () => undefined);

if (app.requestSingleInstanceLock()) void start();
else app.quit();
