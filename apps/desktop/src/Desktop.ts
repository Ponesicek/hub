import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { app, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, shell, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";

import { ownAppImage } from "./appImage.ts";
import { Backend } from "./Backend.ts";
import { channels } from "./channels.ts";
import { quoteForExec } from "./desktopEntry.ts";
import { connectHyprland } from "./hyprland.ts";
import { Preferences } from "./Preferences.ts";
import { Updates } from "./Updates.ts";
import { CAPTURE_TITLE, Windows } from "./Windows.ts";

/** Your browser needs a port, and opening one can fail. */
const openInBrowser = (browserLink: Backend["Service"]["browserLink"]) =>
  browserLink.pipe(
    Effect.flatMap((link) => Effect.promise(() => shell.openExternal(link))),
    Effect.catch((error) => Effect.sync(() => dialog.showErrorBox("The hub couldn't open in your browser", error.message))),
    Effect.ignoreCause,
  );

const isText = Schema.is(Schema.String.check(Schema.isMaxLength(2000)));

/** Linux has no setting for this in Electron; desktops read this folder instead. */
const linuxAutostart = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(app.getPath("appData"), "autostart");
  const file = path.join(folder, "hub.desktop");
  const program = ownAppImage() ?? process.execPath;
  return {
    get: Effect.orElseSucceed(fs.exists(file), () => false),
    set: (on: boolean) =>
      (on
        ? Effect.andThen(
            fs.makeDirectory(folder, { recursive: true }),
            fs.writeFileString(file, `[Desktop Entry]\nType=Application\nName=Hub\nExec=${quoteForExec(program)} --hidden\n`),
          )
        : fs.remove(file, { force: true })
      ).pipe(Effect.catch((error) => Effect.logWarning("Couldn't change starting at login", error))),
  };
});

/** The tray, the global shortcut, and the few things the page may ask of the computer. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const windows = yield* Windows;
    const preferences = yield* Preferences;
    const { url, browserLink } = yield* Backend;
    const updates = yield* Updates;
    const autostart = yield* linuxAutostart;
    // An update can rename the AppImage, if its name has the version in it.
    if (ownAppImage() !== undefined && (yield* autostart.get)) yield* autostart.set(true);
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

    const registerWithElectron = (shortcut: string): boolean => {
      globalShortcut.unregisterAll();
      try {
        return globalShortcut.register(shortcut, () => runFork(windows.toggleCapture)) && globalShortcut.isRegistered(shortcut);
      } catch {
        // Electron throws for text that isn't a shortcut at all.
        return false;
      }
    };
    // Only for the installed app, or a development copy would take the key from it.
    const hyprland = ownAppImage() === undefined ? undefined : connectHyprland(app.getPath("userData"));
    if (hyprland !== undefined) {
      yield* Effect.promise(hyprland.prepare);
      registerWithElectron(hyprland.registers);
    }
    const register = (shortcut: string) =>
      hyprland === undefined
        ? Effect.sync(() => registerWithElectron(shortcut))
        : Effect.tryPromise(() => hyprland.bind(shortcut)).pipe(
            Effect.catch((error) => Effect.as(Effect.logWarning("Couldn't ask Hyprland for the shortcut", error), false)),
          );

    // One at a time, and whoever asks whether it works waits for the answer.
    const shortcutLock = yield* Semaphore.make(1);
    let shortcutWorks = false;
    const registerSaved = Effect.gen(function* () {
      if (hyprland !== undefined) {
        const keeps = yield* Effect.orElseSucceed(Effect.tryPromise(() => hyprland.keepFocus(CAPTURE_TITLE)), () => false);
        if (!keeps) yield* Effect.logWarning("Hyprland didn't take the rule that keeps the capture box open");
      }
      shortcutWorks = yield* register((yield* preferences.get).shortcut);
      if (!shortcutWorks) yield* Effect.logWarning("The capture shortcut doesn't work: another program may have it");
    }).pipe(Semaphore.withPermit(shortcutLock));
    yield* Effect.forkScoped(registerSaved);
    if (hyprland !== undefined) {
      yield* Effect.acquireRelease(
        Effect.sync(() => hyprland.onReload(() => runFork(registerSaved))),
        (stop) => Effect.andThen(Effect.sync(stop), Effect.ignore(Effect.tryPromise(hyprland.undo))),
      );
    }

    const isOurPage = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
      const from = event.senderFrame?.url ?? "";
      return URL.canParse(from) && new URL(from).origin === url;
    };
    const answer = (channel: string, run: (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>) =>
      ipcMain.handle(channel, (event, ...args: ReadonlyArray<unknown>) =>
        isOurPage(event) ? runPromise(run(...args)) : Promise.reject(new Error("Not allowed")),
      );
    const listen = (channel: string, run: (...args: ReadonlyArray<unknown>) => Effect.Effect<void>) =>
      ipcMain.on(channel, (event, ...args: ReadonlyArray<unknown>) => {
        if (isOurPage(event)) runFork(run(...args));
      });

    answer(channels.chooseFolder, () =>
      Effect.promise(async () => {
        const chosen = await dialog.showOpenDialog(windows.main, { properties: ["openDirectory", "createDirectory"] });
        return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
      }),
    );
    answer(channels.getShortcut, () => shortcutLock.withPermit(Effect.map(preferences.get, ({ shortcut }) => ({ shortcut, works: shortcutWorks }))));
    answer(channels.setShortcut, (shortcut) =>
      Effect.gen(function* () {
        if (!isText(shortcut)) return false;
        const { shortcut: before } = yield* preferences.get;
        if (!(yield* register(shortcut))) {
          shortcutWorks = yield* register(before);
          return false;
        }
        shortcutWorks = true;
        yield* preferences.update({ shortcut });
        return true;
      }).pipe(Semaphore.withPermit(shortcutLock)),
    );
    answer(channels.getOpensAtLogin, () =>
      process.platform === "linux" ? autostart.get : Effect.sync(() => app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin),
    );
    listen(channels.setOpensAtLogin, (value) =>
      process.platform === "linux"
        ? autostart.set(value === true)
        : Effect.sync(() => app.setLoginItemSettings({ openAtLogin: value === true, args: ["--hidden"] })),
    );
    listen(channels.openInBrowser, () => openInBrowser(browserLink));
    answer(channels.getUpdate, () => updates.get);
    listen(channels.checkForUpdate, () => updates.check);
    listen(channels.installUpdate, () => updates.install);
    yield* updates.changes.pipe(
      Stream.runForEach((update) => Effect.sync(() => windows.main.webContents.send(channels.updateChanged, update))),
      Effect.forkScoped,
    );
    listen(channels.closeCapture, () => windows.closeCapture);
    listen(channels.resizeCapture, (height) =>
      typeof height === "number" && Number.isFinite(height) ? windows.resizeCapture(height) : Effect.void,
    );
    listen(channels.notify, (title, body) =>
      Effect.sync(() => {
        if (!isText(title) || !isText(body) || !Notification.isSupported()) return;
        const notification = new Notification({ title, body });
        notification.on("click", () => runFork(windows.showMain));
        notification.show();
      }),
    );

    const tray = new Tray(nativeImage.createFromPath(join(__dirname, "tray.png")));
    tray.setToolTip("Hub");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Hub", click: () => runFork(windows.showMain) },
        { label: "Open in your browser", click: () => runFork(openInBrowser(browserLink)) },
        { label: "Add something", click: () => runFork(windows.toggleCapture) },
        { type: "separator" },
        { label: "Quit", click: () => app.quit() },
      ]),
    );
    tray.on("click", () => runFork(windows.showMain));

    app.on("second-instance", (_event, args) => runFork(args.includes("--capture") ? windows.toggleCapture : windows.showMain));
    app.on("activate", () => runFork(windows.showMain));
    if (process.argv.includes("--capture")) yield* windows.toggleCapture;

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        globalShortcut.unregisterAll();
        tray.destroy();
      }),
    );
  }),
);
