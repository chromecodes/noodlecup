import { app, BrowserWindow, ipcMain, shell } from "electron";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, type RunningServer } from "@noodlecup/server";
import { guardNavigationUrl, matchAppShortcut } from "./browser-host-core.js";
import type { DesktopAppInfo } from "./desktop-types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_SERVER_PORT = 4317;
const DEFAULT_DEV_URL = "http://127.0.0.1:5173";

let mainWindow: BrowserWindow | null = null;
let runningServer: RunningServer | null = null;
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

function forwardShortcut(input: Parameters<typeof matchAppShortcut>[0]): boolean {
  const shortcut = matchAppShortcut(input);
  if (!shortcut) return false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("desktop:shortcut", shortcut);
  }
  return true;
}

function wireWindowSecurity(win: BrowserWindow): void {
  const contents = win.webContents;
  // Never spawn bare Electron windows: http(s) links go to the OS browser.
  contents.setWindowOpenHandler(({ url }) => {
    void openExternalSafe(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    const devUrl = resolveDevUrl();
    const serverUrl = runningServer?.url ?? null;
    // Allow the app's own dev/server origin + any URL passing the policy guard
    // (e.g. auth redirects) — block dangerous schemes and metadata endpoints.
    const own = (candidate: string) => {
      try {
        const parsed = new URL(candidate);
        const base = new URL(devUrl ?? serverUrl ?? "http://127.0.0.1");
        return parsed.origin === base.origin;
      } catch {
        return false;
      }
    };
    if (own(url)) return;
    const verdict = guardNavigationUrl(url);
    if (!verdict.ok && !/^https?:\/\//i.test(url)) {
      event.preventDefault();
    }
  });
  contents.on("before-input-event", (event, input) => {
    if (forwardShortcut(input)) event.preventDefault();
  });
}

function buildAppInfo(): DesktopAppInfo {
  return {
    platform: process.platform,
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    cdpPort: null,
    cdpUrl: null,
    serverUrl: runningServer?.url ?? `http://127.0.0.1:${DEFAULT_SERVER_PORT}`,
    devUrl: resolveDevUrl(),
    staticDir: resolveStaticDir(),
    serverAttached: runningServer?.attached ?? false,
  };
}

function registerIpc(): void {
  ipcMain.handle("desktop:app-info", () => buildAppInfo());
  ipcMain.handle("desktop:open-external", (_event, url: unknown) =>
    typeof url === "string" ? openExternalSafe(url) : false,
  );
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

async function createMainWindow(): Promise<void> {
  const devUrl = resolveDevUrl();
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    show: false,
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
  wireWindowSecurity(win);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  const target = devUrl ?? runningServer?.url ?? `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;
  await win.loadURL(target);
}

async function boot(): Promise<void> {
  registerIpc();
  await startBackend();
  servicesReady = true;
  await createMainWindow();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    const candidate = argv.find((arg) => /^https?:\/\//i.test(arg));
    if (candidate) {
      if (mainWindow) void mainWindow.loadURL(candidate);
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
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
      } catch {
        /* best-effort window teardown */
      }
      try {
        await runningServer?.close();
      } catch {
        /* best-effort server + SQLite WAL checkpoint */
      }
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
