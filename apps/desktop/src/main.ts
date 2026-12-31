import { app, BrowserWindow, ipcMain, Menu, shell } from "electron";
import { existsSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, type RunningServer } from "@noodlecup/server";
import { BrowserHost } from "./browser-host.js";
import { matchAppShortcut } from "./browser-host-core.js";
import { waitForDevToolsActivePort, type DevToolsActivePort } from "./cdp-port.js";
import type {
  AppShortcut,
  BrowserEnsureInput,
  BrowserNavigateInput,
  DesktopAppInfo,
  DesktopRect,
  ViewportMode,
} from "./desktop-types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_SERVER_PORT = 4317;
const DEFAULT_DEV_URL = "http://127.0.0.1:5173";

// Loopback-only ephemeral Chromium CDP endpoint (blueprint §4 rule 1). Must be
// configured before app ready; the actual port is parsed from DevToolsActivePort.
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
app.commandLine.appendSwitch("remote-debugging-port", "0");
// Playwright/connectOverCDP websocket clients are rejected by Chromium unless
// their origin is allowed; the listener itself is loopback-only.
app.commandLine.appendSwitch("remote-allow-origins", "*");
// On Linux Electron, Chromium disables the speech-dispatcher bridge unless
// explicitly enabled before app.whenReady().
if (process.platform === "linux") {
  app.commandLine.appendSwitch("enable-speech-dispatcher");
}

let mainWindow: BrowserWindow | null = null;
let browserHost: BrowserHost | null = null;
let runningServer: RunningServer | null = null;
let cdpInfo: DevToolsActivePort | null = null;
let cdpInfoFile: string | null = null;
let servicesReady = false;

function resolveDevUrl(): string | null {
  if (process.env.NOODLECUP_DEV_URL) return process.env.NOODLECUP_DEV_URL;
  if (!app.isPackaged) return DEFAULT_DEV_URL;
  return null;
}

function resolveStaticDir(): string | null {
  if (process.env.NOODLECUP_STATIC_DIR) {
    return existsSync(process.env.NOODLECUP_STATIC_DIR) ? resolve(process.env.NOODLECUP_STATIC_DIR) : null;
  }
  if (app.isPackaged) {
    const packaged = join(process.resourcesPath, "console");
    return existsSync(packaged) ? packaged : null;
  }
  // Development single-port fallback when Vite is not used.
  const local = resolve(__dirname, "../../console/dist");
  return existsSync(local) ? local : null;
}

/** Only http(s) URLs may ever be handed to the OS browser. */
function safeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function openExternalSafe(raw: string): Promise<boolean> {
  const url = safeExternalUrl(raw);
  if (!url) return false;
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
}

function sendShortcut(shortcut: AppShortcut): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("desktop:shortcut", shortcut);
  }
}

/** Frameless-window actions bound to keyboard in `before-input-event` (no clickable buttons by design). */
type WindowAction = "minimize" | "toggle-maximize" | "close";

interface WindowShortcutInputLike {
  type?: string;
  key?: string;
  control?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/**
 * Keyboard-first window controls chosen to avoid Arch/Omarchy/Hyprland
 * `Super+Q` / `Super+F` conflicts: `Ctrl+Shift+M` minimize, `F11` toggle
 * maximize/fullscreen, `Ctrl+Shift+Q` close. Everything else passes through.
 */
function matchWindowShortcut(input: WindowShortcutInputLike): WindowAction | null {
  if (!input || input.type !== "keyDown" || input.alt || input.meta) return null;
  const key = (input.key ?? "").toLowerCase();
  if (key === "f11") return "toggle-maximize";
  if (!input.control || !input.shift) return null;
  if (key === "m") return "minimize";
  if (key === "q") return "close";
  return null;
}

/** Toggle maximized ⇄ windowed (leaving fullscreen first); returns the post-toggle state. */
function toggleWindowMaximized(win: BrowserWindow): boolean {
  if (win.isFullScreen()) {
    win.setFullScreen(false);
    return win.isMaximized();
  }
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
}

/** Apply a frameless-window action to the main window; toggle resolves the maximized state. */
function applyWindowAction(action: WindowAction): boolean {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return false;
  switch (action) {
    case "minimize":
      win.minimize();
      return win.isMaximized();
    case "toggle-maximize":
      return toggleWindowMaximized(win);
    case "close":
      win.close();
      return false;
  }
}

function isOwnOrigin(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    const base = new URL(resolveDevUrl() ?? runningServer?.url ?? `http://127.0.0.1:${DEFAULT_SERVER_PORT}`);
    return parsed.origin === base.origin;
  } catch {
    return false;
  }
}

function wireWindowSecurity(win: BrowserWindow): void {
  const contents = win.webContents;
  // Never spawn bare Electron windows: http(s) links go to the OS browser.
  contents.setWindowOpenHandler(({ url }) => {
    void openExternalSafe(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isOwnOrigin(url)) return;
    event.preventDefault();
    void openExternalSafe(url);
  });
  contents.on("before-input-event", (event, input) => {
    const shortcut = matchAppShortcut(input);
    if (shortcut) {
      event.preventDefault();
      sendShortcut(shortcut);
      return;
    }
    // With the native menu removed, keep dev reload + DevTools on keys.
    if (input.type === "keyDown" && !app.isPackaged && input.control && input.shift && input.key.toLowerCase() === "r") {
      event.preventDefault();
      void win.webContents.reload();
      return;
    }
    if (
      input.type === "keyDown" &&
      (input.key === "F12" || ((input.control || input.meta) && input.shift && input.key.toLowerCase() === "i"))
    ) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    }
  });
}

function buildAppInfo(): DesktopAppInfo {
  return {
    platform: process.platform,
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    cdpPort: cdpInfo?.port ?? null,
    cdpUrl: cdpInfo?.httpUrl ?? null,
    serverUrl: runningServer?.url ?? `http://127.0.0.1:${DEFAULT_SERVER_PORT}`,
    devUrl: resolveDevUrl(),
    staticDir: resolveStaticDir(),
    serverAttached: runningServer?.attached ?? false,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function registerIpc(): void {
  ipcMain.handle("desktop:app-info", () => buildAppInfo());
  ipcMain.handle("desktop:open-external", (_event, url: unknown) =>
    typeof url === "string" ? openExternalSafe(url) : false,
  );

  // ---- Frameless window controls (keyboard-first; buttons deferred) ----
  ipcMain.handle("window:minimize", () => {
    applyWindowAction("minimize");
  });
  ipcMain.handle("window:toggle-maximize", () => applyWindowAction("toggle-maximize"));
  ipcMain.handle("window:close", () => {
    applyWindowAction("close");
  });
  ipcMain.handle("window:is-maximized", () =>
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow.isMaximized() || mainWindow.isFullScreen()
      : false,
  );

  // ---- Native BrowserHost bridge (Phase D2) ----
  ipcMain.handle("desktop:browser-ensure", (_event, raw: unknown) => {
    const input = asRecord(raw);
    if (!browserHost || !input || typeof input.id !== "string") return null;
    return browserHost.ensure(input as unknown as BrowserEnsureInput);
  });
  ipcMain.handle("desktop:browser-destroy", (_event, id: unknown) => {
    if (browserHost && typeof id === "string") browserHost.destroy(id);
  });
  ipcMain.handle("desktop:browser-navigate", (_event, id: unknown, raw: unknown) => {
    const input = asRecord(raw);
    if (!browserHost || typeof id !== "string" || !input) return null;
    return browserHost.navigate(id, input as unknown as BrowserNavigateInput);
  });
  ipcMain.handle("desktop:browser-set-bounds", (_event, id: unknown, rect: unknown) => {
    if (!browserHost || typeof id !== "string") return;
    const r = asRecord(rect);
    const sanitized: DesktopRect | null = r
      ? {
          x: typeof r.x === "number" ? r.x : 0,
          y: typeof r.y === "number" ? r.y : 0,
          width: typeof r.width === "number" ? r.width : 0,
          height: typeof r.height === "number" ? r.height : 0,
        }
      : null;
    return browserHost.setBounds(id, sanitized);
  });
  ipcMain.handle("desktop:browser-set-visible", (_event, id: unknown, visible: unknown) => {
    if (!browserHost || typeof id !== "string") return;
    return browserHost.setVisible(id, visible === true);
  });
  ipcMain.handle("desktop:browser-set-viewport", (_event, id: unknown, mode: unknown) => {
    if (!browserHost || typeof id !== "string") return null;
    return browserHost.setViewportMode(id, mode as ViewportMode);
  });
  ipcMain.handle("desktop:browser-set-fullscreen", (_event, id: unknown, fullscreen: unknown) => {
    if (!browserHost || typeof id !== "string") return null;
    return browserHost.setFullscreen(id, fullscreen === true);
  });
  ipcMain.handle("desktop:browser-set-partition", (_event, id: unknown, partition: unknown) => {
    if (!browserHost || typeof id !== "string" || typeof partition !== "string") return null;
    return browserHost.setPartition(id, partition);
  });
  ipcMain.handle("desktop:browser-clear-partition", (_event, partition: unknown) => {
    if (!browserHost || typeof partition !== "string") return;
    return browserHost.clearPartition(partition);
  });
  ipcMain.handle("desktop:browser-toggle-devtools", (_event, id: unknown) => {
    if (!browserHost || typeof id !== "string") return false;
    return browserHost.toggleDevTools(id);
  });
  ipcMain.handle("desktop:browser-pick-element", (_event, id: unknown) => {
    if (!browserHost || typeof id !== "string") return null;
    return browserHost.pickElement(id);
  });
  ipcMain.handle("desktop:browser-get-state", (_event, id: unknown) => {
    if (!browserHost || typeof id !== "string") return null;
    return browserHost.getState(id);
  });
}

async function startBackend(): Promise<void> {
  const port = Number(process.env.NOODLECUP_PORT ?? DEFAULT_SERVER_PORT) || DEFAULT_SERVER_PORT;
  const staticDir = resolveStaticDir();
  runningServer = await startServer({
    port,
    host: "127.0.0.1",
    logger: false,
    ...(staticDir ? { staticDir } : {}),
  });
  if (runningServer.attached) {
    // eslint-disable-next-line no-console
    console.log(`[desktop] attached to existing server at ${runningServer.url}`);
  }
}

async function awaitCdpEndpoint(): Promise<void> {
  const parsed = await waitForDevToolsActivePort(app.getPath("userData"), { timeoutMs: 4000 });
  if (!parsed) return;
  cdpInfo = parsed;
  // Server + MCP CLI inherit this; ManagedCdpDriver connects over CDP to the
  // same Electron Chromium (shared cookies/logins, zero duplicate browser).
  process.env.NOODLECUP_CDP_URL = parsed.httpUrl;
  // Discovery file bridge for an externally-started dev server (pnpm dev) and
  // its MCP subprocesses when this Electron process attached to it: they read
  // the same loopback endpoint from `$NOODLECUP_HOME/desktop-cdp.json`.
  try {
    const home = process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    await mkdir(home, { recursive: true });
    const file = join(home, "desktop-cdp.json");
    await writeFile(
      file,
      JSON.stringify({ httpUrl: parsed.httpUrl, port: parsed.port, pid: process.pid, updatedAt: Date.now() }),
      { mode: 0o600 },
    );
    cdpInfoFile = file;
  } catch {
    /* discovery file is best-effort */
  }
}

async function removeCdpDiscoveryFile(): Promise<void> {
  const file = cdpInfoFile;
  cdpInfoFile = null;
  if (!file) return;
  try {
    await unlink(file);
  } catch {
    /* already removed */
  }
}

async function createMainWindow(): Promise<void> {
  const devUrl = resolveDevUrl();
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    // Frameless: the 4-column shell's fixed h-10 top bars are the drag surface
    // (`.nc-drag-region`); window control is keyboard-only (Ctrl+Shift+M/F11/Ctrl+Shift+Q).
    frame: false,
    show: false,
    autoHideMenuBar: true,
    title: "Noodlecup",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.setMenuBarVisibility(false);
  wireWindowSecurity(win);
  const host = new BrowserHost({
    window: win,
    openExternal: (url) => {
      void openExternalSafe(url);
    },
    onShortcut: (shortcut) => sendShortcut(shortcut),
    onState: (state) => {
      if (!win.isDestroyed()) win.webContents.send("desktop:browser-state", state);
    },
  });
  browserHost = host;
  // Offscreen hidden-worker pool for scraping/deep research shares this host's
  // persistent login partitions (max 4 concurrent, auto-destroyed on finish).
  runningServer?.built?.browserService.setOffscreenExecutor((opts) => host.scrapeOffscreen(opts));
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    host.destroyAll();
    if (browserHost === host) browserHost = null;
    runningServer?.built?.browserService.setOffscreenExecutor(null);
    if (mainWindow === win) mainWindow = null;
  });
  const target = devUrl ?? runningServer?.url ?? `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;
  await win.loadURL(target);
}

async function boot(): Promise<void> {
  // No native File/Edit/View/Window menu bar: the 4-column shell owns navigation.
  Menu.setApplicationMenu(null);
  registerIpc();
  await startBackend();
  await awaitCdpEndpoint();
  servicesReady = true;
  await createMainWindow();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // Frameless-window keyboard controls on EVERY webContents (main window and
  // native WebContentsViews alike): focus inside a BrowserTab view must not
  // strand Ctrl+Shift+M / F11 / Ctrl+Shift+Q. App shortcuts (B/J/1-9) keep
  // flowing through the existing per-contents handlers — keys never overlap.
  app.on("web-contents-created", (_event, contents) => {
    contents.on("context-menu", (_ctxEvent, params) => {
      const hasSelection = params.selectionText.trim().length > 0;
      const flags = params.editFlags;
      const items: Electron.MenuItemConstructorOptions[] = params.isEditable
        ? [
            { role: "undo", enabled: flags.canUndo },
            { role: "redo", enabled: flags.canRedo },
            { type: "separator" },
            { role: "cut", enabled: flags.canCut },
            { role: "copy", enabled: flags.canCopy },
            { role: "paste", enabled: flags.canPaste },
            { type: "separator" },
            { role: "selectAll", enabled: flags.canSelectAll },
          ]
        : hasSelection
          ? [
              { role: "copy", enabled: flags.canCopy },
              { type: "separator" },
              { role: "selectAll", enabled: flags.canSelectAll },
            ]
          : [];
      if (items.length === 0) return;
      const win = BrowserWindow.fromWebContents(contents) ?? mainWindow ?? undefined;
      Menu.buildFromTemplate(items).popup(win ? { window: win } : undefined);
    });
    contents.on("before-input-event", (event, input) => {
      const action = matchWindowShortcut(input);
      if (!action) return;
      event.preventDefault();
      applyWindowAction(action);
    });
  });

  app.on("second-instance", (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    const candidate = argv.find((arg) => /^https?:\/\//i.test(arg));
    if (candidate) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:open-url", candidate);
      else void openExternalSafe(candidate);
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("activate", () => {
    if (servicesReady && BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });

  let cleanedUp = false;
  app.on("before-quit", (event) => {
    if (cleanedUp) return;
    event.preventDefault();
    cleanedUp = true;
    void (async () => {
      try {
        browserHost?.destroyAll();
        browserHost = null;
      } catch {
        /* best-effort browser view teardown */
      }
      try {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
      } catch {
        /* best-effort window teardown */
      }
      try {
        await runningServer?.close();
      } catch {
        /* best-effort server + SQLite WAL checkpoint */
      }
      await removeCdpDiscoveryFile();
      runningServer = null;
      app.quit();
    })();
  });

  void app.whenReady().then(() => boot()).catch((error) => {
    // eslint-disable-next-line no-console
    console.error("[desktop] failed to start:", error);
    app.quit();
  });
}
