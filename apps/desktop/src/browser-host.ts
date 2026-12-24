/**
 * Native Electron BrowserHost — one Chromium engine, lazy WebContentsView per
 * tab, persistent login partitions, LRU warm-view cap (6), viewport modes
 * (desktop / mobile 390×844 / fullscreen), DevTools toggle, external-link
 * policy, and visibility occlusion for HTML modals/popovers.
 *
 * Electron imports live only here so the pure helpers in browser-host-core.ts
 * stay unit-testable in plain Node (vitest never launches Electron).
 */
import { BrowserWindow, session, WebContentsView, type WebContents } from "electron";
import type { BrowserPolicy } from "@noodlecup/domain";
import {
  LruMap,
  MAX_WARM_VIEWS,
  computeViewBounds,
  matchAppShortcut,
  mobileEmulationParams,
  normalizePartition,
} from "./browser-host-core.js";
import { OffscreenPool } from "./offscreen-pool.js";
import { buildPickResultWithScreenshot, ELEMENT_PICKER_SCRIPT, type PickedElementBundle, type RawPickedElementPayload } from "./element-picker.js";
import { guardNavigationUrl } from "./policy.js";
import type {
  AppShortcut,
  BrowserEnsureInput,
  BrowserNavigateInput,
  BrowserViewState,
  DesktopRect,
  ViewportMode,
} from "./desktop-types.js";

export interface BrowserHostOptions {
  window: BrowserWindow;
  /** Maximum number of live warm WebContentsViews (default 6). */
  maxViews?: number;
  /** Navigation/domain policy applied on top of the desktop defaults. */
  policy?: BrowserPolicy;
  /** Called for validated http(s) window.open / external links. */
  openExternal?: (url: string) => void;
  /** Forwarded app shortcuts when keyboard focus is inside a native view. */
  onShortcut?: (shortcut: AppShortcut) => void;
  /** Emits state changes for one view (main forwards them to the renderer). */
  onState?: (state: BrowserViewState) => void;
}

interface HostedView {
  id: string;
  view: WebContentsView;
  partition: string;
  viewportMode: ViewportMode;
  visible: boolean;
  slot: DesktopRect | null;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  devtoolsOpen: boolean;
  destroyed: boolean;
}

const VIEWPORT_MODES: readonly ViewportMode[] = ["desktop", "mobile", "fullscreen"];

function isViewportMode(value: unknown): value is ViewportMode {
  return typeof value === "string" && (VIEWPORT_MODES as readonly string[]).includes(value);
}

function sanitizeId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!id || id.length > 200) return null;
  return id;
}

function sanitizeRect(raw: unknown): DesktopRect | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const x = typeof r.x === "number" && Number.isFinite(r.x) ? r.x : 0;
  const y = typeof r.y === "number" && Number.isFinite(r.y) ? r.y : 0;
  const width = typeof r.width === "number" && Number.isFinite(r.width) ? r.width : 0;
  const height = typeof r.height === "number" && Number.isFinite(r.height) ? r.height : 0;
  return { x, y, width, height };
}

export class BrowserHost {
  private readonly window: BrowserWindow;
  private readonly lru: LruMap<string, HostedView>;
  private readonly remembered = new Map<string, BrowserViewState>();
  private readonly policy: BrowserPolicy;
  private readonly openExternal: (url: string) => void;
  private readonly onShortcut: (shortcut: AppShortcut) => void;
  private readonly onState: (state: BrowserViewState) => void;
  private readonly offscreenPool = new OffscreenPool({ maxConcurrent: 4 });
  private readonly resizeHandler = () => this.syncBounds();
  private destroyed = false;

  constructor(options: BrowserHostOptions) {
    this.window = options.window;
    const max = options.maxViews ?? MAX_WARM_VIEWS;
    this.lru = new LruMap<string, HostedView>(Number.isInteger(max) && max > 0 ? max : MAX_WARM_VIEWS);
    this.policy = options.policy ?? {};
    this.openExternal = options.openExternal ?? (() => {});
    this.onShortcut = options.onShortcut ?? (() => {});
    this.onState = options.onState ?? (() => {});
    this.window.on("resize", this.resizeHandler);
    this.window.on("maximize", this.resizeHandler);
    this.window.on("unmaximize", this.resizeHandler);
    this.window.on("enter-full-screen", this.resizeHandler);
    this.window.on("leave-full-screen", this.resizeHandler);
  }

  // ---- Public API (called from main IPC handlers) ----

  /** Lazily create (or reuse) the native view for a tab id. */
  async ensure(input: BrowserEnsureInput): Promise<BrowserViewState | null> {
    if (this.destroyed || this.window.isDestroyed()) return null;
    const id = sanitizeId(input?.id);
    if (!id) return null;

    const existing = this.lru.get(id);
    if (existing && !existing.destroyed) {
      const requested = typeof input.url === "string" ? input.url.trim() : "";
      if (requested && requested !== existing.url && (requested !== "about:blank" || existing.url === "")) {
        const verdict = guardNavigationUrl(requested, this.policy);
        if (!verdict.ok || !verdict.url) return this.stateOf(existing);
        this.startNavigation(existing, verdict.url);
      } else if (requested) {
        // Touch recency even when only restoring the same remembered URL.
        existing.url = existing.url || requested;
      }
      if (typeof input.partition === "string" && input.partition.trim()) {
        const wanted = normalizePartition(input.partition);
        if (wanted !== existing.partition) {
          return this.setPartition(id, wanted);
        }
      }
      return this.stateOf(existing);
    }

    const remembered = this.remembered.get(id);
    const rawUrl = typeof input.url === "string" ? input.url.trim() : remembered?.url ?? "";
    if (!rawUrl) return remembered ?? null;
    const verdict = guardNavigationUrl(rawUrl, this.policy);
    if (!verdict.ok || !verdict.url) return null;

    const partition = normalizePartition(input.partition ?? remembered?.partition);
    const viewportMode = isViewportMode(input.viewportMode)
      ? input.viewportMode
      : remembered?.viewportMode ?? "desktop";
    const entry = this.createView(id, partition, viewportMode, verdict.url, remembered?.title ?? "");
    return this.stateOf(entry);
  }

  destroy(id: string): void {
    const cleanId = sanitizeId(id);
    if (!cleanId) return;
    const entry = this.lru.delete(cleanId);
    if (entry) {
      this.remembered.set(cleanId, this.stateOf(entry, { visible: false }));
      this.disposeView(entry);
    }
  }

  async navigate(id: string, input: BrowserNavigateInput): Promise<BrowserViewState | null> {
    const entry = this.getLive(id);
    if (!entry) return null;
    if (typeof input?.url === "string" && input.url.trim()) {
      const verdict = guardNavigationUrl(input.url, this.policy);
      if (!verdict.ok || !verdict.url) return this.stateOf(entry);
      this.startNavigation(entry, verdict.url);
      return this.stateOf(entry);
    }
    const wc = entry.view.webContents;
    try {
      if (input?.back) {
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      } else if (input?.forward) {
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      } else if (input?.reload) {
        wc.reload();
      }
    } catch {
      /* view destroyed concurrently */
    }
    this.refreshNavState(entry);
    this.emitState(entry);
    return this.stateOf(entry);
  }

  /** Sync the HTML slot rect (window-content CSS pixels) to the native view. */
  async setBounds(id: string, rawRect: DesktopRect | null): Promise<void> {
    const entry = this.getLive(id);
    if (!entry) return;
    entry.slot = sanitizeRect(rawRect);
    this.touch(entry);
    this.layout(entry);
  }

  /** Show/hide a native view (overlay occlusion, inactive tab, collapsed panel). */
  async setVisible(id: string, visible: boolean): Promise<void> {
    const entry = this.getLive(id);
    if (!entry) return;
    const next = visible === true;
    if (entry.visible === next) return;
    entry.visible = next;
    if (next) this.touch(entry);
    this.layout(entry);
    this.emitState(entry);
  }

  async setViewportMode(id: string, mode: ViewportMode): Promise<BrowserViewState | null> {
    const entry = this.getLive(id);
    if (!entry) return null;
    if (!isViewportMode(mode)) return this.stateOf(entry);
    entry.viewportMode = mode;
    entry.slot = entry.slot ?? this.defaultSlot();
    await this.applyViewportMode(entry);
    this.layout(entry);
    this.emitState(entry);
    return this.stateOf(entry);
  }

  async setFullscreen(id: string, fullscreen: boolean): Promise<BrowserViewState | null> {
    return this.setViewportMode(id, fullscreen ? "fullscreen" : "desktop");
  }

  async setPartition(id: string, partition: string): Promise<BrowserViewState | null> {
    const cleanId = sanitizeId(id);
    if (!cleanId) return null;
    const wanted = normalizePartition(partition);
    const entry = this.getLive(cleanId);
    if (!entry) {
      const remembered = this.remembered.get(cleanId);
      if (!remembered) return null;
      return this.ensure({ id: cleanId, url: remembered.url, partition: wanted });
    }
    if (entry.partition === wanted) return this.stateOf(entry);
    const previous = this.stateOf(entry);
    const url = entry.url;
    const title = entry.title;
    const viewportMode = entry.viewportMode;
    const slot = entry.slot;
    const visible = entry.visible;
    this.lru.delete(cleanId);
    this.disposeView(entry);
    if (!url) return null;
    const next = this.createView(cleanId, wanted, viewportMode, url, title);
    next.slot = slot;
    next.visible = visible;
    this.layout(next);
    this.emitState(next);
    return this.stateOf(next) ?? previous;
  }

  async clearPartition(partition: string): Promise<void> {
    const normalized = normalizePartition(partition);
    try {
      const partitionSession = session.fromPartition(normalized);
      await partitionSession.clearStorageData();
      await partitionSession.clearCache();
    } catch {
      /* best-effort clear */
    }
  }

  async toggleDevTools(id: string): Promise<boolean> {
    const entry = this.getLive(id);
    if (!entry) return false;
    const wc = entry.view.webContents;
    try {
      if (wc.isDevToolsOpened()) {
        wc.closeDevTools();
        entry.devtoolsOpen = false;
      } else {
        wc.openDevTools({ mode: "detach" });
        entry.devtoolsOpen = true;
      }
    } catch {
      /* devtools toggle must never crash the host */
    }
    this.emitState(entry);
    return entry.devtoolsOpen;
  }

  /**
   * Injects the isolated hover picker into one native WebContentsView and
   * returns a partial-safe UI context bundle (avoids T3 #10366/#29664/#23139).
   */
  async pickElement(id: string): Promise<PickedElementBundle | null> {
    const entry = this.lru.get(id);
    if (!entry || entry.destroyed) return null;
    const wc = entry.view.webContents;
    let raw: RawPickedElementPayload | null = null;
    try {
      raw = (await wc.executeJavaScript(ELEMENT_PICKER_SCRIPT, true)) as RawPickedElementPayload | null;
    } catch {
      return null;
    }
    if (!raw || typeof raw.selector !== "string") return null;
    const visible = entry.visible && !this.window.isDestroyed() && this.window.isVisible() && !this.window.isMinimized();
    return buildPickResultWithScreenshot(raw, {
      visible,
      timeoutMs: 4_000,
      captureFn: async () => {
        const img = await wc.capturePage(raw!.rect);
        return img.isEmpty() ? null : img.toDataURL();
      },
    });
  }

  getState(id: string): BrowserViewState | null {
    const cleanId = sanitizeId(id);
    if (!cleanId) return null;
    const entry = this.lru.peek(cleanId);
    if (entry && !entry.destroyed) return this.stateOf(entry);
    return this.remembered.get(cleanId) ?? null;
  }

  /** Recompute every visible view's bounds (window resize/maximize). */
  syncBounds(): void {
    if (this.destroyed) return;
    for (const key of this.lru.keys()) {
      const entry = this.lru.peek(key);
      if (entry) this.layout(entry);
    }
  }

  /**
   * Run a scraping/deep-research worker in a hidden, sandboxed BrowserWindow
   * sharing a persistent login partition. Concurrency is capped at 4 queued
   * workers; every worker is destroyed immediately on completion, timeout
   * (default 60s), or host shutdown, so idle RAM returns to zero.
   */
  async scrapeOffscreen(input: {
    url: string;
    partition?: string;
    timeoutMs?: number;
    includeHtml?: boolean;
    maxChars?: number;
  }): Promise<{ url: string; finalUrl: string; title: string; text: string; html?: string }> {
    if (this.destroyed || this.window.isDestroyed()) {
      throw new Error("desktop browser host is not available");
    }
    const verdict = guardNavigationUrl(input.url, this.policy);
    if (!verdict.ok || !verdict.url) throw new Error(verdict.error ?? "blocked URL");
    const url = verdict.url;
    const partition = normalizePartition(input.partition);
    const maxChars =
      typeof input.maxChars === "number" && input.maxChars > 0 ? Math.min(1_000_000, Math.floor(input.maxChars)) : 200_000;
    return this.offscreenPool.run(async (signal) => {
      if (signal.aborted) throw new Error("offscreen task aborted");
      session.fromPartition(partition);
      const worker = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          spellcheck: false,
          devTools: false,
        },
      });
      worker.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const destroy = () => {
        try {
          if (!worker.isDestroyed()) worker.destroy();
        } catch {
          /* already destroyed */
        }
      };
      const onAbort = () => destroy();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await worker.loadURL(url).catch((error) => {
          if (signal.aborted) throw new Error("offscreen task timed out");
          throw error;
        });
        if (signal.aborted || worker.isDestroyed()) throw new Error("offscreen task aborted");
        const extracted = (await worker.webContents.executeJavaScript(
          `(() => { const t = document.body ? document.body.innerText : ""; return { title: document.title || "", text: t, html: document.documentElement ? document.documentElement.outerHTML : "" }; })()`,
          true,
        )) as { title?: unknown; text?: unknown; html?: unknown };
        const text = typeof extracted?.text === "string" ? extracted.text.slice(0, maxChars) : "";
        const html = input.includeHtml && typeof extracted?.html === "string" ? extracted.html : undefined;
        return {
          url,
          finalUrl: worker.webContents.getURL() || url,
          title: typeof extracted?.title === "string" ? extracted.title : "",
          text,
          ...(html !== undefined ? { html } : {}),
        };
      } finally {
        signal.removeEventListener("abort", onAbort);
        destroy();
      }
    });
  }

  /** Tear down every view and listener (window close / app quit). */
  destroyAll(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    void this.offscreenPool.close();
    try {
      this.window.removeListener("resize", this.resizeHandler);
      this.window.removeListener("maximize", this.resizeHandler);
      this.window.removeListener("unmaximize", this.resizeHandler);
      this.window.removeListener("enter-full-screen", this.resizeHandler);
      this.window.removeListener("leave-full-screen", this.resizeHandler);
    } catch {
      /* window already gone */
    }
    const views = this.lru.clear();
    for (const entry of views) this.disposeView(entry);
    this.remembered.clear();
  }

  // ---- Internals ----

  private getLive(rawId: unknown): HostedView | null {
    if (this.destroyed || this.window.isDestroyed()) return null;
    const id = sanitizeId(rawId);
    if (!id) return null;
    const entry = this.lru.get(id);
    if (!entry || entry.destroyed) return null;
    return entry;
  }

  private touch(entry: HostedView): void {
    if (this.lru.has(entry.id)) this.lru.touch(entry.id);
  }

  private defaultSlot(): DesktopRect | null {
    if (this.window.isDestroyed()) return null;
    const { width, height } = this.window.getContentBounds();
    return { x: 0, y: 0, width, height };
  }

  private createView(
    id: string,
    partition: string,
    viewportMode: ViewportMode,
    initialUrl: string,
    title: string,
  ): HostedView {
    // Ensure the persistent partition session exists before the view attaches.
    session.fromPartition(partition);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        // Strict sandboxing for untrusted pages: no Node, no IPC, no preload.
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        devTools: true,
      },
    });
    const entry: HostedView = {
      id,
      view,
      partition,
      viewportMode,
      visible: false,
      slot: this.defaultSlot(),
      url: initialUrl,
      title,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      devtoolsOpen: false,
      destroyed: false,
    };

    this.window.contentView.addChildView(view);
    view.setVisible(false);
    this.wireView(entry);

    // LRU cap (default 6): evicted warm views preserve URL/partition/cookies in
    // `remembered` + the persistent partition and reopen lazily.
    const evicted = this.lru.set(id, entry);
    for (const [, old] of evicted) {
      if (old === entry) continue;
      this.remembered.set(old.id, this.stateOf(old, { visible: false }));
      this.disposeView(old);
    }

    void this.applyViewportMode(entry);
    this.startNavigation(entry, initialUrl);
    return entry;
  }

  private wireView(entry: HostedView): void {
    const wc = entry.view.webContents;

    // External / popup links: deny bare Electron windows; validated http(s)
    // URLs go to the OS browser through the host callback.
    wc.setWindowOpenHandler(({ url }) => {
      const verdict = guardNavigationUrl(url, this.policy);
      if (verdict.ok && verdict.url) {
        this.openExternal(verdict.url);
      }
      return { action: "deny" };
    });

    const blockInsecureNavigation = (event: { preventDefault: () => void }, url: string) => {
      if (url === "about:blank") return;
      const verdict = guardNavigationUrl(url, this.policy);
      if (!verdict.ok) event.preventDefault();
    };
    wc.on("will-navigate", (event, url) => blockInsecureNavigation(event, url));
    wc.on("will-redirect", (event, url) => blockInsecureNavigation(event, url));

    wc.on("did-start-loading", () => {
      entry.loading = true;
      this.emitState(entry);
    });
    wc.on("did-stop-loading", () => {
      entry.loading = false;
      entry.url = wc.getURL() || entry.url;
      this.refreshNavState(entry);
      this.emitState(entry);
    });
    wc.on("did-navigate", (_event, url) => {
      entry.url = url;
      this.refreshNavState(entry);
      this.emitState(entry);
    });
    wc.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      entry.url = url;
      this.refreshNavState(entry);
      this.emitState(entry);
    });
    wc.on("page-title-updated", (_event, title) => {
      entry.title = title;
      this.emitState(entry);
    });
    wc.on("dom-ready", () => {
      void this.applyViewportMode(entry);
    });
    wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // -3 = aborted navigation
      entry.loading = false;
      if (validatedURL) entry.url = validatedURL;
      if (!entry.title) entry.title = errorDescription;
      this.refreshNavState(entry);
      this.emitState(entry);
    });
    wc.on("devtools-closed", () => {
      entry.devtoolsOpen = false;
      void this.applyViewportMode(entry);
      this.emitState(entry);
    });
    wc.on("destroyed", () => {
      entry.destroyed = true;
      if (this.lru.peek(entry.id) === entry) this.lru.delete(entry.id);
    });

    wc.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape" && entry.viewportMode === "fullscreen") {
        event.preventDefault();
        void this.setViewportMode(entry.id, "desktop");
        return;
      }
      const shortcut = matchAppShortcut(input);
      if (shortcut) {
        event.preventDefault();
        this.onShortcut(shortcut);
      }
    });
  }

  private startNavigation(entry: HostedView, url: string): void {
    entry.url = url;
    entry.loading = true;
    entry.canGoBack = false;
    entry.canGoForward = false;
    try {
      if (url === "about:blank") {
        void entry.view.webContents.loadURL(url).catch(() => {});
      } else {
        void entry.view.webContents.loadURL(url).catch(() => {});
      }
    } catch {
      entry.loading = false;
    }
    this.emitState(entry);
  }

  private refreshNavState(entry: HostedView): void {
    try {
      const history = entry.view.webContents.navigationHistory;
      entry.canGoBack = history.canGoBack();
      entry.canGoForward = history.canGoForward();
    } catch {
      entry.canGoBack = false;
      entry.canGoForward = false;
    }
  }

  private async applyViewportMode(entry: HostedView): Promise<void> {
    if (entry.destroyed) return;
    const wc = entry.view.webContents;
    try {
      const dbg = wc.debugger;
      if (!dbg.isAttached()) dbg.attach("1.3");
      if (entry.viewportMode === "mobile") {
        await dbg.sendCommand("Emulation.setDeviceMetricsOverride", mobileEmulationParams());
        await dbg.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      } else {
        await dbg.sendCommand("Emulation.clearDeviceMetricsOverride");
        await dbg.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: false });
      }
    } catch {
      /* debugger can be unavailable before dom-ready or while DevTools attaches */
    }
  }

  private layout(entry: HostedView): void {
    if (entry.destroyed) return;
    const view = entry.view;
    if (!entry.visible || this.window.isDestroyed()) {
      try {
        view.setVisible(false);
      } catch {
        /* view destroyed */
      }
      return;
    }
    const { width, height } = this.window.getContentBounds();
    const bounds = computeViewBounds(entry.viewportMode, entry.slot, { width, height });
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
      try {
        view.setVisible(false);
      } catch {
        /* view destroyed */
      }
      return;
    }
    try {
      view.setBounds(bounds);
      view.setBorderRadius(entry.viewportMode === "mobile" ? 12 : 0);
      view.setVisible(true);
    } catch {
      /* view destroyed */
    }
  }

  private disposeView(entry: HostedView): void {
    if (entry.destroyed) return;
    entry.destroyed = true;
    try {
      this.window.contentView.removeChildView(entry.view);
    } catch {
      /* window already gone */
    }
    const wc: WebContents = entry.view.webContents;
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      /* already detached */
    }
    try {
      wc.close({ waitForBeforeUnload: false });
    } catch {
      /* already destroyed */
    }
  }

  private stateOf(entry: HostedView, overrides: Partial<BrowserViewState> = {}): BrowserViewState {
    return {
      id: entry.id,
      url: entry.url,
      title: entry.title,
      loading: entry.loading,
      canGoBack: entry.canGoBack,
      canGoForward: entry.canGoForward,
      partition: entry.partition,
      visible: entry.visible,
      viewportMode: entry.viewportMode,
      ...overrides,
    };
  }

  private emitState(entry: HostedView): void {
    if (entry.destroyed) return;
    try {
      this.onState(this.stateOf(entry));
    } catch {
      /* renderer gone */
    }
  }
}
