import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app, BrowserWindow, nativeTheme, screen, session, shell, type Rectangle } from "electron";
import { join } from "node:path";

import { Backend } from "./Backend.ts";
import { Preferences } from "./Preferences.ts";

const CAPTURE = { width: 640, height: 118, maxHeight: 420 };

/** The main window and the capture box. Both stay loaded, so they appear at once. */
export class Windows extends Context.Service<
  Windows,
  {
    readonly showMain: Effect.Effect<void>;
    readonly toggleCapture: Effect.Effect<void>;
    readonly closeCapture: Effect.Effect<void>;
    readonly resizeCapture: (height: number) => Effect.Effect<void>;
    readonly main: BrowserWindow;
  }
>()("@hub/desktop/Windows") {}

const isWebLink = (url: string): boolean => /^https?:\/\//i.test(url);

const isOnScreen = (bounds: Rectangle): boolean => {
  const { workArea } = screen.getDisplayMatching(bounds);
  return (
    bounds.x < workArea.x + workArea.width - 80 &&
    bounds.x + bounds.width > workArea.x + 80 &&
    bounds.y >= workArea.y - 10 &&
    bounds.y < workArea.y + workArea.height - 40
  );
};

const make = Effect.gen(function* () {
  const { url } = yield* Backend;
  const preferences = yield* Preferences;
  const saved = yield* preferences.get;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const startsHidden = process.argv.includes("--hidden") || process.argv.includes("--capture");
  const background = () => (nativeTheme.shouldUseDarkColors ? "#0a1a18" : "#f3f8f4");

  session.defaultSession.setPermissionRequestHandler((_contents, permission, decide) => {
    decide(permission === "clipboard-sanitized-write" || permission === "notifications");
  });

  const webPreferences = {
    preload: join(__dirname, "preload.cjs"),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    // Reminders keep running while the window is hidden.
    backgroundThrottling: false,
  };

  /** Our own pages stay in the window. Everything else belongs in the browser. */
  const guard = (window: BrowserWindow) => {
    window.webContents.setWindowOpenHandler((details) => {
      if (isWebLink(details.url)) void shell.openExternal(details.url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event) => {
      if (URL.canParse(event.url) && new URL(event.url).origin === url) return;
      event.preventDefault();
      if (isWebLink(event.url)) void shell.openExternal(event.url);
    });
    // The server may still be restarting, for example after the computer slept.
    window.webContents.on("did-fail-load", (_event, code, _text, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) setTimeout(() => !window.isDestroyed() && window.webContents.reload(), 1000);
    });
  };

  const bounds = saved.bounds !== null && isOnScreen(saved.bounds) ? saved.bounds : { width: 1240, height: 820 };
  const main = new BrowserWindow({
    ...bounds,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "Hub",
    icon: join(__dirname, "icon.png"),
    backgroundColor: background(),
    autoHideMenuBar: true,
    webPreferences,
  });
  guard(main);
  if (saved.maximized && !startsHidden) main.maximize();

  let quitting = false;
  app.on("before-quit", () => (quitting = true));
  main.on("close", (event) => {
    runFork(preferences.update({ bounds: main.getNormalBounds(), maximized: main.isMaximized() }));
    if (quitting) return;
    // The shortcut and reminders need the app, so closing the window only hides it.
    event.preventDefault();
    main.hide();
  });
  main.once("ready-to-show", () => {
    if (!startsHidden) main.show();
  });

  const capture = new BrowserWindow({
    width: CAPTURE.width,
    height: CAPTURE.height,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: "Add to Hub",
    backgroundColor: background(),
    webPreferences,
  });
  guard(capture);
  capture.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    capture.hide();
  });
  capture.on("blur", () => capture.hide());

  yield* Effect.all([
    Effect.tryPromise(() => main.loadURL(url)).pipe(Effect.ignore),
    Effect.tryPromise(() => capture.loadURL(`${url}/capture`)).pipe(Effect.ignore),
  ], { concurrency: 2 });

  const closeCapture = Effect.sync(() => {
    capture.hide();
    // macOS otherwise brings our main window forward instead of the program you were in.
    if (process.platform === "darwin" && !main.isVisible()) app.hide();
  });

  const resizeCapture = (height: number) =>
    Effect.sync(() => {
      const wanted = Math.min(CAPTURE.maxHeight, Math.max(CAPTURE.height, Math.ceil(height)));
      const bounds = capture.getBounds();
      if (bounds.height !== wanted) capture.setBounds({ ...bounds, height: wanted });
    });

  const toggleCapture = Effect.sync(() => {
    if (capture.isVisible()) return capture.hide();
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    capture.setBounds({
      width: CAPTURE.width,
      height: capture.getBounds().height,
      x: Math.round(workArea.x + (workArea.width - CAPTURE.width) / 2),
      y: Math.round(workArea.y + workArea.height * 0.22),
    });
    capture.show();
    capture.focus();
  });

  const showMain = Effect.sync(() => {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  });

  return Windows.of({ showMain, toggleCapture, closeCapture, resizeCapture, main });
});

export const layer = Layer.effect(Windows, make);
