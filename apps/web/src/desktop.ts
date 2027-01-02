import { useEffect, useState } from "react";

export interface Update {
  /** The version that runs now. */
  readonly version: string;
  /** "off" is a copy that can't replace itself, such as one from a checkout. */
  readonly state: "off" | "checking" | "current" | "downloading" | "ready" | "failed";
  /** The version that is being downloaded or is ready. */
  readonly next: string | null;
  readonly problem: string | null;
}

/**
 * What the desktop app adds to the page. Undefined in a normal browser. Don't pass these functions
 * to `onClick` themselves: they'd get React's event, which can't leave the page, and do nothing.
 */
export interface HubDesktop {
  readonly platform: string;
  readonly chooseFolder: () => Promise<string | null>;
  /** Closes the capture box and returns to the program that was in front. */
  readonly closeCapture: () => void;
  /** Fits the capture window around its content, for example after adding a picture. */
  readonly resizeCapture: (height: number) => void;
  readonly notify: (title: string, body: string) => void;
  readonly getShortcut: () => Promise<{ readonly shortcut: string; readonly works: boolean }>;
  readonly setShortcut: (shortcut: string) => Promise<boolean>;
  readonly getOpensAtLogin: () => Promise<boolean>;
  readonly setOpensAtLogin: (value: boolean) => void;
  /** Opens the hub in your normal browser, signed in. */
  readonly openInBrowser: () => void;
  readonly getUpdate: () => Promise<Update>;
  /** Calls the listener after every change, until you call what it returns. */
  readonly onUpdate: (listener: (update: Update) => void) => () => void;
  readonly checkForUpdate: () => void;
  /** Quits the app and starts it again as the new version. */
  readonly installUpdate: () => void;
}

declare global {
  interface Window {
    readonly hubDesktop?: HubDesktop;
  }
}

export const desktop: HubDesktop | undefined = window.hubDesktop;

/** Whether the hub has a window of its own. In a browser's tab some keys, such as Ctrl 1, are the browser's. */
export const hasOwnWindow = (): boolean => desktop !== undefined || window.matchMedia("(display-mode: standalone)").matches;

/** Null in a normal browser, and until the app has answered. */
export const useUpdate = (): Update | null => {
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => {
    void desktop?.getUpdate().then(setUpdate);
    return desktop?.onUpdate(setUpdate);
  }, []);
  return update;
};
