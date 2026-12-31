/** What the desktop app adds to the page. Undefined in a normal browser. */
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
}

declare global {
  interface Window {
    readonly hubDesktop?: HubDesktop;
  }
}

export const desktop: HubDesktop | undefined = window.hubDesktop;
