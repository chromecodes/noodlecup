import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BrowserDriver,
  type BrowserTabInfo,
  type EvalOptions,
  type ExtractOptions,
  type ExtractResult,
  type MarkdownOptions,
  type MarkdownResult,
  type NavigateOptions,
  type OffscreenScrapeOptions,
  type OpenOptions,
  type ScreencastHandle,
  type ScreencastOptions,
  type PressKeyOptions,
  type ScreenshotOptions,
  type ScreenshotResult,
  type ScrollOptions,
  type SelectOptions,
  type SnapshotOptions,
  type SnapshotResult,
  type TakeoverEvent,
  type TakeoverRequest,
  type TypeOptions,
  type WaitOptions,
  type WaitResult,
} from "@noodlecup/browser";
import {
  BrowserInputError,
  BrowserService,
  DEFAULT_BROWSER_SESSION,
  detectImageSize,
  normalizeSessionKey,
  readBrowserPolicy,
  writeBrowserPolicy,
  type BrowserServiceMessage,
} from "./browser-service.js";

/** Real 1×1 PNG payload — exercises detectImageSize frame dimensions. */
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
import { DEFAULT_BROWSER_POLICY } from "@noodlecup/domain";

/** In-memory driver: records every call so tests assert real forwarding. */
class FakeBrowserDriver implements BrowserDriver {
  closed = false;
  tabsList: BrowserTabInfo[] = [];
  opened: Array<{ url: string; opts: OpenOptions }> = [];
  navigated: NavigateOptions[] = [];
  closedTabs: Array<string | undefined> = [];
  clicks: string[] = [];
  clicksAt: Array<{ x: number; y: number }> = [];
  wheeled: Array<{ x: number; y: number; deltaX: number; deltaY: number }> = [];
  typed: Array<{ selector: string; text: string; submit?: boolean }> = [];
  typedText: string[] = [];
  scrolled: ScrollOptions[] = [];
  keys: string[] = [];
  screenshotCount = 0;
  private tabSeq = 0;

  async tabs(): Promise<BrowserTabInfo[]> {
    return [...this.tabsList];
  }
  async open(url: string, opts: OpenOptions = {}): Promise<BrowserTabInfo> {
    if (this.closed) throw new Error("driver closed");
    this.opened.push({ url, opts });
    const tab: BrowserTabInfo = { id: `tab-${++this.tabSeq}`, url, title: `Page ${this.tabSeq}`, active: true };
    this.tabsList = opts.newTab ? [...this.tabsList, tab] : [tab];
    return tab;
  }
  async navigate(opts: NavigateOptions): Promise<BrowserTabInfo> {
    if (this.closed) throw new Error("driver closed");
    this.navigated.push(opts);
    if (opts.url !== undefined) {
      const target = this.tabsList.find((t) => t.id === opts.tabId || t.active);
      if (!target) throw new Error("Unknown browser tab");
      target.url = opts.url;
      target.title = `Page ${target.url}`;
    }
    if (opts.tabId) {
      this.tabsList = this.tabsList.map((t) => ({ ...t, active: t.id === opts.tabId }));
    }
    const tab = this.tabsList.find((t) => t.active) ?? this.tabsList[0];
    if (!tab) throw new Error("no tab");
    return { ...tab };
  }
  async closeTab(tabId?: string): Promise<void> {
    this.closedTabs.push(tabId);
    if (tabId) {
      if (!this.tabsList.some((t) => t.id === tabId)) throw new Error(`Unknown browser tab: ${tabId}`);
      this.tabsList = this.tabsList.filter((t) => t.id !== tabId);
    } else {
      this.tabsList = this.tabsList.slice(0, -1);
    }
  }
  async snapshot(_opts?: SnapshotOptions): Promise<SnapshotResult> {
    throw new Error("unused");
  }
  async screenshot(_opts?: ScreenshotOptions): Promise<ScreenshotResult> {
    this.screenshotCount += 1;
    return { data: Buffer.from("fake-png").toString("base64"), mimeType: "image/png" };
  }
  async readMarkdown(_opts?: MarkdownOptions): Promise<MarkdownResult> {
    throw new Error("unused");
  }
  async extractTable(_opts?: ExtractOptions): Promise<ExtractResult> {
    throw new Error("unused");
  }
  async click(refOrSelector: string): Promise<void> {
    this.clicks.push(refOrSelector);
  }
  async clickAt(x: number, y: number): Promise<void> {
    this.clicksAt.push({ x, y });
  }
  async wheelAt(x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    this.wheeled.push({ x, y, deltaX, deltaY });
  }
  async typeText(text: string): Promise<void> {
    this.typedText.push(text);
  }
  async type(refOrSelector: string, text: string, opts?: TypeOptions): Promise<void> {
    this.typed.push({ selector: refOrSelector, text, ...(opts?.submit ? { submit: true } : {}) });
  }
  async select(_refOrSelector: string, _value: string, _opts?: SelectOptions): Promise<void> {
    throw new Error("unused");
  }
  async scroll(opts: ScrollOptions): Promise<void> {
    this.scrolled.push(opts);
  }
  async pressKey(key: string, _opts?: PressKeyOptions): Promise<void> {
    this.keys.push(key);
  }
  async wait(_opts: WaitOptions): Promise<WaitResult> {
    return { matched: true };
  }
  async evalJs(_expression: string, _opts?: EvalOptions): Promise<unknown> {
    throw new Error("unused");
  }
  async requestTakeover(req?: TakeoverRequest): Promise<TakeoverEvent> {
    return {
      reason: req?.reason ?? "manual",
      message: req?.message ?? "takeover requested",
      requestedAt: Date.now(),
      ...(req?.tabId ? { tabId: req.tabId } : {}),
    };
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, ms = 4000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error("waitFor timeout");
    await sleep(15);
  }
}

function makeService(opts: { created?: string[] } = {}) {
  const created = opts.created ?? [];
  // A fresh fake per creation: eviction + recreation must yield new drivers.
  const drivers: FakeBrowserDriver[] = [];
  const service = new BrowserService({
    home: mkdtempSync(join(tmpdir(), "nc-brt-")),
    frameIntervalMs: 20,
    idleTimeoutMs: 0,
    createDriver: (key) => {
      created.push(key);
      const driver = new FakeBrowserDriver();
      drivers.push(driver);
      return driver;
    },
  });
  const last = (): FakeBrowserDriver => drivers[drivers.length - 1]!;
  return { service, drivers, created, last };
}

describe("browser-service", () => {
  it("normalizeSessionKey sanitizes and defaults safely", () => {
    expect(normalizeSessionKey(undefined)).toBe(DEFAULT_BROWSER_SESSION);
    expect(normalizeSessionKey("")).toBe(DEFAULT_BROWSER_SESSION);
    expect(normalizeSessionKey(42)).toBe(DEFAULT_BROWSER_SESSION);
    expect(normalizeSessionKey("  proj-1 ")).toBe("proj-1");
    // Path separators are neutralized into safe profile segments.
    expect(normalizeSessionKey("../../etc/passwd")).not.toContain("/");
  });

  it("policy store round-trips and falls back to defaults", () => {
    const home = mkdtempSync(join(tmpdir(), "nc-pol-"));
    expect(readBrowserPolicy(home, "default")).toEqual(DEFAULT_BROWSER_POLICY);
    const saved = writeBrowserPolicy(home, "proj-1", { allowedDomains: ["example.com"], allowLoopback: true });
    expect(saved).toMatchObject({ allowedDomains: ["example.com"], allowLoopback: true });
    expect(readBrowserPolicy(home, "proj-1")).toEqual(saved);
    // Invalid stored content degrades to defaults, never throws.
    mkdirSync(join(home, "browser-policy"), { recursive: true });
    writeFileSync(join(home, "browser-policy", "broken.json"), "{not json");
    expect(readBrowserPolicy(home, "broken")).toEqual(DEFAULT_BROWSER_POLICY);
    // Empty domains are rejected.
    expect(() => writeBrowserPolicy(home, "x", { allowedDomains: [""] })).toThrow(BrowserInputError);
    rmSync(home, { recursive: true, force: true });
  });

  it("listTabs never launches a driver (no silent browser)", async () => {
    const { service, created } = makeService();
    expect(await service.listTabs("default")).toEqual([]);
    expect(await service.getState("default")).toMatchObject({ session: "default", tabs: [], paused: false, streaming: false });
    expect(created).toHaveLength(0);
  });

  it("open is policy-guarded: schemes, SSRF metadata, and loopback are blocked", async () => {
    const { service, drivers, created } = makeService();
    const blocked: Array<[string, string]> = [
      ["file:///etc/passwd", "blocked_scheme"],
      ["http://169.254.169.254/latest/meta-data", "blocked_ssrf"],
      ["http://localhost:3000/", "blocked_loopback"],
      ["http://192.168.1.10/", "blocked_private"],
      ["javascript:alert(1)", "blocked_scheme"],
    ];
    for (const [url, code] of blocked) {
      await expect(service.open("default", url)).rejects.toMatchObject({ name: "BrowserPolicyError", code });
    }
    expect(created).toHaveLength(0); // guards run before any driver creation
    expect(drivers).toHaveLength(0);

    const tab = await service.open("default", "https://example.com/");
    expect(tab.url).toBe("https://example.com/");
    expect(created).toEqual(["default"]);
    expect(drivers[0]?.opened[0]).toEqual({ url: "https://example.com/", opts: {} });
  });

  it("putPolicy persists, evicts the live driver, and re-guards with the new policy", async () => {
    const { service, created } = makeService();
    await service.open("default", "https://example.com/");
    expect(service.hasSession("default")).toBe(true);

    await service.putPolicy("default", { allowLoopback: true, deniedDomains: ["evil.example"] });
    expect(service.hasSession("default")).toBe(false); // evicted: policy is baked into drivers
    expect(service.getPolicy("default")).toMatchObject({ allowLoopback: true, deniedDomains: ["evil.example"] });

    const tab = await service.open("default", "http://localhost:3000/");
    expect(tab.url).toBe("http://localhost:3000/");
    expect(created).toHaveLength(2); // fresh driver with the new policy

    await expect(service.open("default", "https://evil.example/x")).rejects.toMatchObject({ code: "blocked_domain" });
  });

  it("navigate guards urls, rejects empty moves, and forwards back/forward/reload", async () => {
    const { service, last } = makeService();
    await service.open("default", "https://example.com/");
    await expect(service.navigate("default", {})).rejects.toThrow(BrowserInputError);
    await expect(service.navigate("default", { url: "file:///x" })).rejects.toMatchObject({ code: "blocked_scheme" });

    await service.navigate("default", { url: "https://example.com/next" });
    await service.navigate("default", { back: true });
    await service.navigate("default", { forward: true });
    await service.navigate("default", { reload: true });
    expect(last().navigated).toEqual([
      { url: "https://example.com/next" },
      { back: true },
      { forward: true },
      { reload: true },
    ]);
  });

  it("closeTab removes tabs; closing with no driver is a no-op", async () => {
    const { service, last, created } = makeService();
    await service.closeTab("default"); // nothing open
    expect(created).toHaveLength(0);

    const tab = await service.open("default", "https://example.com/");
    await service.closeTab("default", tab.id);
    expect(last().closedTabs).toEqual([tab.id]);
    expect(await service.listTabs("default")).toEqual([]);
    await expect(service.closeTab("default", "tab-999")).rejects.toThrow(/Unknown browser tab/);
  });

  it("applyInput forwards scroll/key/element clicks and types honestly", async () => {
    const { service, last } = makeService();
    await expect(service.applyInput("default", { kind: "scroll", deltaY: 120 })).rejects.toThrow(/no open browser session/);

    await service.open("default", "https://example.com/");
    await service.applyInput("default", { kind: "scroll", deltaX: 5, deltaY: 120 });
    await service.applyInput("default", { kind: "key", key: "Tab" });
    await service.applyInput("default", { kind: "click", refOrSelector: "e3" });
    await service.applyInput("default", { kind: "click", x: 10, y: 20 });
    await service.applyInput("default", { kind: "click", x: -5, y: 30 });
    await service.applyInput("default", { kind: "type", refOrSelector: "input[name=q]", text: "hi", submit: true });
    await service.applyInput("default", { kind: "type", text: "focused" });
    await service.applyInput("default", { kind: "wheel", x: 30, y: 40, deltaX: 0, deltaY: 120 });
    await service.applyInput("default", { kind: "wheel", deltaY: 80 });
    expect(last().scrolled).toEqual([{ deltaX: 5, deltaY: 120 }, { deltaX: 0, deltaY: 80 }]);
    expect(last().keys).toEqual(["Tab"]);
    expect(last().clicks).toEqual(["e3"]);
    expect(last().clicksAt).toEqual([{ x: 10, y: 20 }, { x: 0, y: 30 }]);
    expect(last().wheeled).toEqual([{ x: 30, y: 40, deltaX: 0, deltaY: 120 }]);
    expect(last().typed).toEqual([{ selector: "input[name=q]", text: "hi", submit: true }]);
    expect(last().typedText).toEqual(["focused"]);

    // Selector-less clicks are honest errors; selector-less typing falls back
    // to typeText, and only errors when the driver lacks it too.
    await expect(service.applyInput("default", { kind: "click" })).rejects.toThrow(/target element/);
    (last() as { typeText?: unknown }).typeText = undefined;
    await expect(service.applyInput("default", { kind: "type", text: "x" })).rejects.toThrow(/target element/);
  });

  it("normalizes bare URLs before policy evaluation (google.com, localhost:3000)", async () => {
    const { service, last } = makeService();
    await service.open("default", "  google.com  ");
    expect(last().opened[0]?.url).toBe("https://google.com");

    await service.putPolicy("default", { allowLoopback: true });
    await service.open("default", "localhost:3000");
    expect(last().opened.at(-1)?.url).toBe("http://localhost:3000");

    await service.navigate("default", { url: "github.com/noodlecup" });
    expect(last().navigated.at(-1)).toEqual({ url: "https://github.com/noodlecup" });

    // Dangerous schemes survive normalization and stay blocked.
    await expect(service.open("default", "javascript:alert(1)")).rejects.toMatchObject({ code: "blocked_scheme" });
  });

  it("detectImageSize reads PNG IHDR and JPEG SOF dimensions, rejecting junk", () => {
    expect(detectImageSize("image/png", TINY_PNG_B64)).toEqual({ width: 1, height: 1 });
    const jpegHeader = Buffer.concat([
      Buffer.from([0xff, 0xd8]), // SOI
      Buffer.from([0xff, 0xc0]), // SOF0
      Buffer.from([0x00, 0x11, 0x08]), // segment length, precision
      Buffer.from([0x01, 0x90]), // height 400
      Buffer.from([0x02, 0xd0]), // width 720
      Buffer.alloc(9),
    ]);
    expect(detectImageSize("image/jpeg", jpegHeader.toString("base64"))).toEqual({ width: 720, height: 400 });
    expect(detectImageSize("image/png", Buffer.from("fake-png").toString("base64"))).toBeNull();
    expect(detectImageSize("image/png", "")).toBeNull();
    expect(detectImageSize("image/gif", TINY_PNG_B64)).toBeNull();
  });

  it("browser_frame carries source frame dimensions and usage counts honestly", async () => {
    const { service, last } = makeService();
    const messages: BrowserServiceMessage[] = [];
    const unsub = service.addWatcher("default", (m) => messages.push(m));
    await service.open("default", "https://example.com/");
    // Swap in a driver whose screenshots are a real 1×1 PNG.
    last().screenshot = async () => ({ data: TINY_PNG_B64, mimeType: "image/png" as const });
    await waitFor(() =>
      messages.some((m) => m.type === "browser_frame" && (m as { width?: number }).width === 1),
    );
    const frame = messages.find((m) => m.type === "browser_frame") as Extract<
      BrowserServiceMessage,
      { type: "browser_frame" }
    >;
    expect(frame.width).toBe(1);
    expect(frame.height).toBe(1);

    const usage = service.getUsage();
    expect(usage.scope).toBe("since-server-start");
    expect(usage.toolCalls).toBeGreaterThanOrEqual(1);
    expect(usage.frames).toBeGreaterThanOrEqual(1);
    expect(usage.screenshots).toBeGreaterThanOrEqual(1);
    expect(usage.openSessions).toBe(1);
    expect(usage.bytesTransferred).toBeGreaterThan(0);
    unsub();
  });

  it("reports coordinate clicks as unsupported when the driver lacks clickAt", async () => {
    const { service, last } = makeService();
    await service.open("default", "https://example.com/");
    (last() as { clickAt?: unknown }).clickAt = undefined;
    await expect(service.applyInput("default", { kind: "click", x: 10, y: 20 })).rejects.toThrow(/coordinate clicks/);
  });

  it("watchers get an initial state, frames, and stop after unsubscribe", async () => {
    const { service } = makeService();
    const messages: BrowserServiceMessage[] = [];
    const unsub = service.addWatcher("default", (m) => messages.push(m));

    await waitFor(() => messages.some((m) => m.type === "browser_state"));
    expect(messages[0]).toMatchObject({ type: "browser_state", session: "default" });
    const firstState = messages.find((m) => m.type === "browser_state") as Extract<BrowserServiceMessage, { type: "browser_state" }>;
    expect(firstState.state).toMatchObject({ session: "default", tabs: [], streaming: true });

    // No frames while no browser is open (never launches silently).
    await sleep(80);
    expect(messages.filter((m) => m.type === "browser_frame")).toHaveLength(0);

    await service.open("default", "https://example.com/");
    await waitFor(() => messages.some((m) => m.type === "browser_frame"));
    const frame = messages.find((m) => m.type === "browser_frame") as Extract<BrowserServiceMessage, { type: "browser_frame" }>;
    expect(frame.mimeType).toBe("image/png");
    expect(frame.data).toBe(Buffer.from("fake-png").toString("base64"));
    await waitFor(() =>
      messages.some(
        (m) => m.type === "browser_state" && m.state.tabs.length === 1 && m.state.activeTabId === "tab-1",
      ),
    );

    const countBefore = messages.filter((m) => m.type === "browser_frame").length;
    unsub();
    await sleep(80);
    expect(messages.filter((m) => m.type === "browser_frame")).toHaveLength(countBefore);
  });

  it("takeover round-trips through applyInput and broadcasts browser_takeover", async () => {
    const { service } = makeService();
    const messages: BrowserServiceMessage[] = [];
    service.addWatcher("default", (m) => messages.push(m));
    await waitFor(() => messages.some((m) => m.type === "browser_state"));

    // Takeover without an open driver still produces an honest fallback event.
    await service.applyInput("default", { kind: "takeover", active: true, reason: "captcha" });
    await waitFor(() => messages.some((m) => m.type === "browser_takeover" && m.paused));
    const paused = messages.find((m) => m.type === "browser_takeover" && m.paused) as Extract<
      BrowserServiceMessage,
      { type: "browser_takeover" }
    >;
    expect(paused.request?.reason).toBe("captcha");
    const pausedState = [...messages].reverse().find((m) => m.type === "browser_state" && m.state.paused);
    expect(pausedState).toBeTruthy();

    await service.applyInput("default", { kind: "takeover", active: false });
    await waitFor(() => messages.some((m) => m.type === "browser_takeover" && !m.paused));
    const resumed = [...messages].reverse().find((m) => m.type === "browser_takeover" && !m.paused);
    expect(resumed).toBeTruthy();
    expect((await service.getState("default")).paused).toBe(false);
  });

  it("requestTakeover enriches from the driver when one exists", async () => {
    const { service } = makeService();
    await service.open("default", "https://example.com/login");
    const event = await service.requestTakeover("default", { reason: "login", message: "sign in" });
    expect(event).toMatchObject({ reason: "login", message: "sign in" });
    expect((await service.getState("default")).takeover).toMatchObject({ reason: "login" });
  });

  it("prefers event-driven CDP screencast and stops immediately at 0 watchers", async () => {
    let onFrame: (frame: { data: string; mimeType: "image/jpeg"; width?: number; height?: number }) => void = () => {};
    let started = 0;
    let stopped = 0;
    let stoppedResolve: (() => void) | null = null;
    const stoppedPromise = new Promise<void>((resolve) => {
      stoppedResolve = resolve;
    });
    class ScreencastDriver extends FakeBrowserDriver {
      async startScreencast(opts: ScreencastOptions): Promise<ScreencastHandle> {
        started += 1;
        onFrame = opts.onFrame;
        return {
          stop: async () => {
            stopped += 1;
            stoppedResolve?.();
          },
        };
      }
    }
    const driver = new ScreencastDriver();
    const service = new BrowserService({
      home: mkdtempSync(join(tmpdir(), "nc-scast-")),
      frameIntervalMs: 10,
      idleTimeoutMs: 0,
      createDriver: () => driver,
    });
    const messages: BrowserServiceMessage[] = [];
    const unsub = service.addWatcher("default", (m) => messages.push(m));
    await waitFor(() => messages.some((m) => m.type === "browser_state"));
    expect(stopped).toBe(0);

    await service.open("default", "https://example.com/");
    await waitFor(() => started === 1);
    onFrame({ data: "ZmFrZS1qcGVn", mimeType: "image/jpeg", width: 390, height: 844 });
    const frame = messages.find((m) => m.type === "browser_frame") as Extract<BrowserServiceMessage, { type: "browser_frame" }>;
    expect(frame).toMatchObject({ mimeType: "image/jpeg", data: "ZmFrZS1qcGVn", width: 390, height: 844 });

    // Event-driven mode must not also run the screenshot polling loop.
    await sleep(50);
    expect(driver.screenshotCount).toBe(0);

    // Last watcher leaves -> Page.stopScreencast immediately (0% idle CPU).
    unsub();
    await stoppedPromise;
    expect(stopped).toBe(1);
    const countBefore = messages.filter((m) => m.type === "browser_frame").length;
    onFrame({ data: "late", mimeType: "image/jpeg" });
    expect(messages.filter((m) => m.type === "browser_frame")).toHaveLength(countBefore);
  });

  it("forwards viewport presets and inspection helpers, gating Playwright by policy", async () => {
    const calls: Array<[string, unknown]> = [];
    class InspectionDriver extends FakeBrowserDriver {
      constructor(private readonly log: Array<[string, unknown]> = calls) {
        super();
      }
      async setViewport(opts: { mode: string; width?: number }): Promise<void> {
        this.log.push(["setViewport", opts]);
      }
      async consoleLogs() {
        return [{ level: "error", text: "boom", timestamp: 1 }];
      }
      async networkErrors() {
        return [{ url: "https://example.com/x", status: 500, timestamp: 2 }];
      }
      async computedStyles(selector: string, properties: string[]) {
        return { selector, styles: { [properties[0] ?? "color"]: "rgb(0, 0, 0)" } };
      }
      async runPlaywright(script: string) {
        this.log.push(["runPlaywright", script]);
        return { ok: true };
      }
    }
    const driver = new InspectionDriver();
    const service = new BrowserService({
      home: mkdtempSync(join(tmpdir(), "nc-inspect-")),
      frameIntervalMs: 50,
      idleTimeoutMs: 0,
      createDriver: () => driver,
    });
    await expect(service.setViewport("default", { mode: "mobile" })).rejects.toThrow(/no open browser session/);
    await expect(service.consoleLogs("default")).rejects.toThrow(/no open browser session/);

    await service.open("default", "https://example.com/");
    await service.setViewport("default", { mode: "mobile" });
    expect(calls[0]).toEqual(["setViewport", { mode: "mobile" }]);
    expect(await service.consoleLogs("default")).toEqual([{ level: "error", text: "boom", timestamp: 1 }]);
    expect(await service.networkErrors("default")).toMatchObject([{ status: 500 }]);
    expect(await service.computedStyles("default", ".card", ["color"])).toEqual({
      selector: ".card",
      styles: { color: "rgb(0, 0, 0)" },
    });
    // Playwright gated by eval policy, same as browser_eval_js.
    await expect(service.runPlaywright("default", "return 1")).rejects.toThrow(/gated/);

    const allowedHome = mkdtempSync(join(tmpdir(), "nc-inspect-allowed-"));
    writeBrowserPolicy(allowedHome, "default", { allowEvalJs: true });
    const allowedCalls: Array<[string, unknown]> = [];
    const allowedService = new BrowserService({
      home: allowedHome,
      idleTimeoutMs: 0,
      createDriver: () => new InspectionDriver(allowedCalls),
    });
    await allowedService.open("default", "https://example.com/");
    await expect(allowedService.runPlaywright("default", "return 1")).resolves.toEqual({ ok: true });
    expect(allowedCalls).toContainEqual(["runPlaywright", "return 1"]);
  });

  it("reports unsupported driver inspection methods honestly", async () => {
    const { service } = makeService();
    await service.open("default", "https://example.com/");
    await expect(service.setViewport("default", { mode: "mobile" })).rejects.toThrow(/not supported/);
    await expect(service.consoleLogs("default")).rejects.toThrow(/not supported/);
    await expect(service.networkErrors("default")).rejects.toThrow(/not supported/);
    await expect(service.computedStyles("default", "body")).rejects.toThrow(/not supported/);
    await expect(service.runPlaywright("default", "return 1")).rejects.toThrow(/gated/);
  });

  it("offscreen scrape requires desktop executor and enforces URL policy", async () => {
    const { service } = makeService();
    await expect(
      service.scrapeOffscreen("default", { url: "https://example.com/" }),
    ).rejects.toThrow(/desktop app/);
    await expect(
      service.scrapeOffscreen("default", { url: "http://169.254.169.254/latest/meta-data" }),
    ).rejects.toMatchObject({ code: "blocked_ssrf" });
    const seen: OffscreenScrapeOptions[] = [];
    service.setOffscreenExecutor(async (opts) => {
      seen.push(opts);
      return { url: opts.url, finalUrl: opts.url, title: "Example", text: "hello" };
    });
    expect(service.hasOffscreenExecutor()).toBe(true);
    const result = await service.scrapeOffscreen("default", { url: "example.com", includeHtml: true });
    expect(result).toMatchObject({ title: "Example", text: "hello" });
    expect(seen[0]?.url).toBe("https://example.com");
    expect(seen[0]?.includeHtml).toBe(true);
    service.setOffscreenExecutor(null);
    expect(service.hasOffscreenExecutor()).toBe(false);
  });

  it("closeAll closes every driver and stops polling", async () => {
    const { service, drivers } = makeService();
    const messages: BrowserServiceMessage[] = [];
    service.addWatcher("default", (m) => messages.push(m));
    await service.open("default", "https://example.com/");
    await waitFor(() => messages.some((m) => m.type === "browser_frame"));

    await service.closeAll();
    expect(drivers.every((d) => d.closed)).toBe(true);
    const count = messages.filter((m) => m.type === "browser_frame").length;
    await sleep(80);
    expect(messages.filter((m) => m.type === "browser_frame")).toHaveLength(count); // polling stopped
  });
});
