import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { app, dialog, Menu } from "electron";
import { spawn } from "node:child_process";
import { join } from "node:path";

import * as Backend from "./Backend.ts";
import * as Desktop from "./Desktop.ts";
import { installDesktopEntry } from "./desktopEntry.ts";
import * as Preferences from "./Preferences.ts";
import * as Updates from "./Updates.ts";
import * as Windows from "./Windows.ts";

const layer = Desktop.layer.pipe(
  Layer.provide(Windows.layer),
  Layer.provide(Backend.layer),
  Layer.provide(Preferences.layer),
  Layer.provide(Updates.layer),
  Layer.provide(NodeServices.layer),
);

const start = async () => {
  await app.whenReady();
  // Copy, paste and undo work without a menu everywhere except on macOS.
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  const runtime = ManagedRuntime.make(layer);

  // Give the server time to close its database before the process ends.
  let closing = false;
  let closed = false;
  app.on("will-quit", (event) => {
    if (closed) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void runtime.dispose().finally(() => {
      closed = true;
      // Electron ignores this while it still handles the first one, which it does if closing was instant.
      setTimeout(Updates.quit);
    });
  });

  const exit = await runtime.runPromiseExit(Effect.void);
  // Quitting while it starts isn't a failure, and a message would keep the app open.
  if (Exit.isFailure(exit) && !closing) {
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

/**
 * On Windows this is what starts at login when the hub runs in the background: it starts the server
 * without a window and closes. `apps/server/src/Background.ts` writes the command.
 */
const startBackground = () => {
  const args = process.argv.slice(process.argv.indexOf("--data"));
  spawn(process.execPath, [join(process.resourcesPath, "server/bin.mjs"), ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
  app.exit(0);
};

if (process.argv.includes("--background")) startBackground();
else if (app.requestSingleInstanceLock()) {
  installDesktopEntry();
  void start();
} else app.quit();
