/**
 * Shared desktop bridge contracts (preload ⇄ renderer).
 * Dependency-free so the console's typed feature detection can mirror it.
 */

export type ViewportMode = "desktop" | "mobile" | "fullscreen";

export interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserViewState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  partition: string;
  visible: boolean;
  viewportMode: ViewportMode;
}

export interface BrowserEnsureInput {
  id: string;
  url?: string;
  partition?: string;
  viewportMode?: ViewportMode;
}

export interface BrowserNavigateInput {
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

/** Canonical app-level shortcut ids forwarded from native webContents. */
export type AppShortcut =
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

export interface NoodlecupDesktopApi {
  app: {
    info(): Promise<DesktopAppInfo>;
  };
  window: {
    onShortcut(callback: (shortcut: AppShortcut) => void): () => void;
    onOpenUrl(callback: (url: string) => void): () => void;
    openExternal(url: string): Promise<boolean>;
    /** Minimize the frameless main window (`window:minimize`). */
    minimize(): Promise<void>;
    /** Toggle maximize/fullscreen; resolves the post-toggle maximized state (`window:toggle-maximize`). */
    toggleMaximize(): Promise<boolean>;
    /** Close the main window (`window:close`). */
    close(): Promise<void>;
    /** Whether the main window is currently maximized/fullscreen (`window:is-maximized`). */
    isMaximized(): Promise<boolean>;
  };
  browser: {
    ensure(input: BrowserEnsureInput): Promise<BrowserViewState | null>;
    destroy(id: string): Promise<void>;
    navigate(id: string, input: BrowserNavigateInput): Promise<BrowserViewState | null>;
    setBounds(id: string, rect: DesktopRect | null): Promise<void>;
    setVisible(id: string, visible: boolean): Promise<void>;
    setViewportMode(id: string, mode: ViewportMode): Promise<BrowserViewState | null>;
    setFullscreen(id: string, fullscreen: boolean): Promise<void>;
    setPartition(id: string, partition: string): Promise<BrowserViewState | null>;
    clearPartition(partition: string): Promise<void>;
    toggleDevTools(id: string): Promise<boolean>;
    pickElement(id: string): Promise<unknown | null>;
    getState(id: string): Promise<BrowserViewState | null>;
    onState(callback: (state: BrowserViewState) => void): () => void;
  };
}
