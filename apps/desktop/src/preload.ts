import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AppShortcut, DesktopAppInfo, NoodlecupDesktopApi } from "./desktop-types.js";

type DesktopD1Api = Pick<NoodlecupDesktopApi, "app" | "window">;

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: DesktopD1Api = {
  app: {
    info: () => ipcRenderer.invoke("desktop:app-info") as Promise<DesktopAppInfo>,
  },
  window: {
    onShortcut: (callback: (shortcut: AppShortcut) => void) =>
      subscribe<AppShortcut>("desktop:shortcut", callback),
    onOpenUrl: (callback: (url: string) => void) => subscribe<string>("desktop:open-url", callback),
    openExternal: (url: string) => ipcRenderer.invoke("desktop:open-external", url) as Promise<boolean>,
  },
};

contextBridge.exposeInMainWorld("noodlecupDesktop", api);
