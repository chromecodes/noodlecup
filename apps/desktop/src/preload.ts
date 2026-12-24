import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  AppShortcut,
  BrowserEnsureInput,
  BrowserNavigateInput,
  BrowserViewState,
  DesktopAppInfo,
  DesktopRect,
  NoodlecupDesktopApi,
  ViewportMode,
} from "./desktop-types.js";

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: NoodlecupDesktopApi = {
  app: {
    info: () => ipcRenderer.invoke("desktop:app-info") as Promise<DesktopAppInfo>,
  },
  window: {
    onShortcut: (callback: (shortcut: AppShortcut) => void) =>
      subscribe<AppShortcut>("desktop:shortcut", callback),
    onOpenUrl: (callback: (url: string) => void) => subscribe<string>("desktop:open-url", callback),
    openExternal: (url: string) => ipcRenderer.invoke("desktop:open-external", url) as Promise<boolean>,
    minimize: () => ipcRenderer.invoke("window:minimize") as Promise<void>,
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize") as Promise<boolean>,
    close: () => ipcRenderer.invoke("window:close") as Promise<void>,
    isMaximized: () => ipcRenderer.invoke("window:is-maximized") as Promise<boolean>,
  },
  browser: {
    ensure: (input: BrowserEnsureInput) =>
      ipcRenderer.invoke("desktop:browser-ensure", input) as Promise<BrowserViewState | null>,
    destroy: (id: string) => ipcRenderer.invoke("desktop:browser-destroy", id) as Promise<void>,
    navigate: (id: string, input: BrowserNavigateInput) =>
      ipcRenderer.invoke("desktop:browser-navigate", id, input) as Promise<BrowserViewState | null>,
    setBounds: (id: string, rect: DesktopRect | null) =>
      ipcRenderer.invoke("desktop:browser-set-bounds", id, rect) as Promise<void>,
    setVisible: (id: string, visible: boolean) =>
      ipcRenderer.invoke("desktop:browser-set-visible", id, visible) as Promise<void>,
    setViewportMode: (id: string, mode: ViewportMode) =>
      ipcRenderer.invoke("desktop:browser-set-viewport", id, mode) as Promise<BrowserViewState | null>,
    setFullscreen: (id: string, fullscreen: boolean) =>
      ipcRenderer.invoke("desktop:browser-set-fullscreen", id, fullscreen) as Promise<void>,
    setPartition: (id: string, partition: string) =>
      ipcRenderer.invoke("desktop:browser-set-partition", id, partition) as Promise<BrowserViewState | null>,
    clearPartition: (partition: string) =>
      ipcRenderer.invoke("desktop:browser-clear-partition", partition) as Promise<void>,
    toggleDevTools: (id: string) =>
      ipcRenderer.invoke("desktop:browser-toggle-devtools", id) as Promise<boolean>,
    pickElement: (id: string) =>
      ipcRenderer.invoke("desktop:browser-pick-element", id) as Promise<unknown | null>,
    getState: (id: string) =>
      ipcRenderer.invoke("desktop:browser-get-state", id) as Promise<BrowserViewState | null>,
    onState: (callback: (state: BrowserViewState) => void) =>
      subscribe<BrowserViewState>("desktop:browser-state", callback),
  },
};

contextBridge.exposeInMainWorld("noodlecupDesktop", api);
