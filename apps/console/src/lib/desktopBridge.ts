/**
 * Typed renderer-side feature detection for the Electron preload bridge
 * (`window.noodlecupDesktop`). Dependency-free mirror of the preload contract
 * so the console degrades cleanly to the web screencast transport when the
 * bridge is absent (mobile/LAN/browser/CI).
 */

export type DesktopViewportMode = "desktop" | "mobile" | "fullscreen";

export interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopBrowserViewState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  partition: string;
  visible: boolean;
  viewportMode: DesktopViewportMode;
}

export interface DesktopBrowserEnsureInput {
  id: string;
  url?: string;
  partition?: string;
  viewportMode?: DesktopViewportMode;
}

export interface DesktopBrowserNavigateInput {
  url?: string;
  back?: boolean;
  forward?: boolean;
  reload?: boolean;
}

export interface DesktopAppInfo {
  platform: string;
  version: string;
  electronVersion: string;
  cdpPort: number | null;
  cdpUrl: string | null;
  serverUrl: string;
  devUrl: string | null;
  staticDir: string | null;
  serverAttached: boolean;
}

export type DesktopAppShortcut =
  | "toggle-sidebar"
  | "toggle-right-panel"
  | "module-1"
  | "module-2"
  | "module-3"
  | "module-4"
  | "module-5"
  | "module-6"
  | "module-7"
  | "module-8"
  | "module-9";

export interface DesktopBridge {
  app: {
    info(): Promise<DesktopAppInfo>;
  };
  window: {
    onShortcut(callback: (shortcut: DesktopAppShortcut) => void): () => void;
    onOpenUrl(callback: (url: string) => void): () => void;
    openExternal(url: string): Promise<boolean>;
  };
  browser: {
    ensure(input: DesktopBrowserEnsureInput): Promise<DesktopBrowserViewState | null>;
    destroy(id: string): Promise<void>;
    navigate(id: string, input: DesktopBrowserNavigateInput): Promise<DesktopBrowserViewState | null>;
    setBounds(id: string, rect: DesktopRect | null): Promise<void>;
    setVisible(id: string, visible: boolean): Promise<void>;
    setViewportMode(id: string, mode: DesktopViewportMode): Promise<DesktopBrowserViewState | null>;
    setFullscreen(id: string, fullscreen: boolean): Promise<void>;
    setPartition(id: string, partition: string): Promise<DesktopBrowserViewState | null>;
    clearPartition(partition: string): Promise<void>;
    toggleDevTools(id: string): Promise<boolean>;
    pickElement?(id: string): Promise<Record<string, unknown> | null>;
    getState(id: string): Promise<DesktopBrowserViewState | null>;
    onState(callback: (state: DesktopBrowserViewState) => void): () => void;
  };
}

/** Return the preload bridge when running inside the Noodlecup desktop shell. */
export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as Window & { noodlecupDesktop?: Partial<DesktopBridge> }).noodlecupDesktop;
  if (!candidate || typeof candidate !== "object") return null;
  return candidate.browser ? (candidate as DesktopBridge) : null;
}

export function hasDesktopBrowser(): boolean {
  return getDesktopBridge() !== null;
}

/**
 * Open an `https:` URL externally: desktop bridge first, then a safe
 * `window.open(..., "_blank", "noopener,noreferrer")` fallback. Non-https
 * or malformed URLs are refused (`false`) — never handed to the OS/browser.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    if (new URL(url).protocol !== "https:") return false;
  } catch {
    return false;
  }
  const bridge = getDesktopBridge();
  if (bridge?.window.openExternal) {
    try {
      if (await bridge.window.openExternal(url)) return true;
    } catch {
      /* fall through to the browser window */
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}
