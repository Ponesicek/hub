import { contextBridge, ipcRenderer } from "electron";

import { channels } from "./channels.ts";

// The page gets these few functions and nothing else from Electron. Their types are in `apps/web/src/desktop.ts`.
contextBridge.exposeInMainWorld("hubDesktop", {
  platform: process.platform,
  chooseFolder: () => ipcRenderer.invoke(channels.chooseFolder),
  closeCapture: () => ipcRenderer.send(channels.closeCapture),
  resizeCapture: (height: number) => ipcRenderer.send(channels.resizeCapture, height),
  notify: (title: string, body: string) => ipcRenderer.send(channels.notify, title, body),
  getShortcut: () => ipcRenderer.invoke(channels.getShortcut),
  setShortcut: (shortcut: string) => ipcRenderer.invoke(channels.setShortcut, shortcut),
  getOpensAtLogin: () => ipcRenderer.invoke(channels.getOpensAtLogin),
  setOpensAtLogin: (value: boolean) => ipcRenderer.send(channels.setOpensAtLogin, value),
  openInBrowser: () => ipcRenderer.send(channels.openInBrowser),
  getUpdate: () => ipcRenderer.invoke(channels.getUpdate),
  onUpdate: (listener: (update: unknown) => void) => {
    const listen = (_event: unknown, update: unknown) => listener(update);
    ipcRenderer.on(channels.updateChanged, listen);
    return () => void ipcRenderer.off(channels.updateChanged, listen);
  },
  checkForUpdate: () => ipcRenderer.send(channels.checkForUpdate),
  installUpdate: () => ipcRenderer.send(channels.installUpdate),
});
