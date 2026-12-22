/**
 * Chrome/Edge MV3 action executor for the BrowserDriver RPC methods.
 * Uses chrome.tabs, chrome.scripting and chrome.debugger. There is intentionally
 * no cookie/credential-reading RPC in this module or in the protocol.
 */

import { BRIDGE_ERROR_CODES, BridgeRpcError, isBridgeRpcMethod, type BridgeRpcMethod } from "./protocol.js";
import type {
  BrowserTabInfo,
  ExtractResult,
  MarkdownResult,
  ScreenshotResult,
  SnapshotResult,
  TakeoverEvent,
  TakeoverReason,
  WaitResult,
} from "../../../packages/browser/src/types.js";
import { detectTakeoverGate } from "../../../packages/browser/src/policy.js";
import {
  MAX_WAIT_MS,
  applyRefsInPage,
  clampSnapshotLimits,
  collectPageTreeInPage,
  extractFromPageHtml,
  markdownFromPageHtml,
  planSnapshot,
  refToSelector,
  type RawDomNode,
} from "./dom-helpers.js";

export interface CdpActionsOptions {
  /** Restrict every action to the active tab (default true). */
  activeTabOnly?: boolean;
  /** Called when requestTakeover fires (background shows a notification). */
  onTakeover?: (event: TakeoverEvent) => void | Promise<void>;
}

const TAKEOVER_REASONS: readonly TakeoverReason[] = ["login", "captcha", "2fa", "verification", "manual"];

function isTakeoverReason(value: unknown): value is TakeoverReason {
  return typeof value === "string" && (TAKEOVER_REASONS as readonly string[]).includes(value);
}

function defaultTakeoverMessage(reason: TakeoverReason): string {
  switch (reason) {
    case "captcha":
      return "A CAPTCHA or anti-bot challenge needs to be completed directly in the browser tab.";
    case "2fa":
      return "Two-factor or verification code entry needs the user in the browser tab.";
    case "login":
      return "Sign-in is required. Please complete the login directly in the browser tab.";
    case "verification":
      return "Additional verification needs the user in the browser tab.";
    case "manual":
      return "User takeover requested for the browser tab.";
  }
}

function invalidParams(message: string): BridgeRpcError {
  return new BridgeRpcError(BRIDGE_ERROR_CODES.invalidParams, message);
}

function asRecord(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) throw invalidParams("params must be an object");
  return params as Record<string, unknown>;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalidParams(`${key} must be a string`);
  return value;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw invalidParams(`${key} is required`);
  return value;
}

function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw invalidParams(`${key} must be a boolean`);
  return value;
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidParams(`${key} must be a finite number`);
  return value;
}

function requiredNumber(record: Record<string, unknown>, key: string): number {
  const value = optionalNumber(record, key);
  if (value === undefined) throw invalidParams(`${key} is required`);
  return value;
}

function assertHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw invalidParams("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalidParams(`Only http(s) URLs are allowed (got ${parsed.protocol.replace(/:$/, "")})`);
  }
  return parsed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const KEY_DEFINITIONS: Readonly<Record<string, KeyDefinition>> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
};

export function keyDefinition(key: string): KeyDefinition {
  const normalized = key.trim().toLowerCase();
  const known = KEY_DEFINITIONS[normalized];
  if (known) return known;
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const code = /^[a-z]$/i.test(key)
      ? `Key${upper}`
      : /^[0-9]$/.test(key)
        ? `Digit${key}`
        : key;
    return { key, code, keyCode: upper.charCodeAt(0), text: key };
  }
  return { key, code: key, keyCode: 0 };
}

/* ------------------------------------------------------------------ */
/* Self-contained page functions (injected via chrome.scripting)      */
/* ------------------------------------------------------------------ */

function collectReadableInPage(): { html: string; title: string; url: string } {
  const main = document.querySelector("main, article, [role='main']") ?? document.body;
  return {
    html: main?.outerHTML ?? "",
    title: document.title,
    url: location.href,
  };
}

function collectTableHtmlInPage(selector: string | null): string {
  if (selector) {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`Element not found: ${selector}`);
    return el.outerHTML;
  }
  const main = document.querySelector("main, article, [role='main']") ?? document.body;
  return main?.outerHTML ?? "";
}

function clickInPage(selector: string): boolean {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  el.scrollIntoView({ block: "center", inline: "center" });
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.focus === "function") htmlEl.focus();
  if (typeof htmlEl.click === "function") htmlEl.click();
  else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  return true;
}

function typeInPage(selector: string, text: string, submit: boolean): boolean {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  el.scrollIntoView({ block: "center", inline: "center" });
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.focus === "function") htmlEl.focus();
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea") {
    const proto = tag === "input" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, text);
    else (el as HTMLInputElement).value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (htmlEl.isContentEditable) {
    htmlEl.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  } else {
    throw new Error("Element is not an input, textarea, or contenteditable");
  }
  if (submit) {
    const keyDown = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
    });
    const notPrevented = el.dispatchEvent(keyDown);
    el.dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    if (notPrevented && (tag === "input" || tag === "textarea")) {
      const form = (el as HTMLInputElement).form;
      if (form) form.requestSubmit();
    }
  }
  return true;
}

function selectInPage(selector: string, value: string): boolean {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  if (el.tagName.toLowerCase() !== "select") throw new Error("Element is not a <select>");
  const select = el as HTMLSelectElement;
  const options = Array.from(select.options);
  const match = options.find(
    (option) => option.value === value || option.label === value || (option.textContent ?? "").trim() === value,
  );
  if (!match) throw new Error(`Option not found: ${value}`);
  select.focus();
  select.value = match.value;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

function scrollToElementInPage(selector: string): boolean {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  el.scrollIntoView({ block: "center", inline: "center" });
  return true;
}

function scrollByInPage(deltaX: number, deltaY: number): boolean {
  window.scrollBy(deltaX, deltaY);
  return true;
}

function waitCheckInPage(selector: string | null, text: string | null): boolean {
  if (selector && !document.querySelector(selector)) return false;
  if (text && !(document.body?.innerText ?? "").includes(text)) return false;
  return true;
}

function readBodyTextInPage(): string {
  return (document.body?.innerText ?? "").slice(0, 4000);
}

/* ------------------------------------------------------------------ */

export class CdpActions {
  private activeTabOnly: boolean;
  private readonly options: CdpActionsOptions;
  /** Attached tab id -> number of in-flight operations relying on that attachment. */
  private readonly attachedTabs = new Map<number, number>();
  private readonly attachPromises = new Map<number, Promise<void>>();
  private detachEpoch = 0;

  constructor(options: CdpActionsOptions = {}) {
    this.options = options;
    this.activeTabOnly = options.activeTabOnly ?? true;
  }

  get isActiveTabOnly(): boolean {
    return this.activeTabOnly;
  }

  setActiveTabOnly(value: boolean): void {
    this.activeTabOnly = value;
  }

  /** Detach every attached chrome.debugger target (disconnect / pause / close). */
  async detachAll(): Promise<void> {
    this.detachEpoch += 1;
    const ids = Array.from(this.attachedTabs.keys());
    this.attachedTabs.clear();
    this.attachPromises.clear();
    await Promise.allSettled(
      ids.map(async (tabId) => {
        try {
          await chrome.debugger.detach({ tabId });
        } catch {
          /* target may already be gone */
        }
      }),
    );
  }

  async close(): Promise<void> {
    await this.detachAll();
  }

  private async attachDebugger(tabId: number): Promise<void> {
    const existingCount = this.attachedTabs.get(tabId);
    if (existingCount !== undefined) {
      this.attachedTabs.set(tabId, existingCount + 1);
      return;
    }
    const pending = this.attachPromises.get(tabId);
    if (pending) {
      await pending;
      const count = this.attachedTabs.get(tabId) ?? 0;
      this.attachedTabs.set(tabId, count + 1);
      return;
    }
    const epoch = this.detachEpoch;
    const attach = (async () => {
      try {
        try {
          await chrome.debugger.attach({ tabId }, "1.3");
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/already attached/i.test(message)) {
            throw new Error(`Failed to attach debugger to tab ${tabId}: ${message}`);
          }
        }
        if (epoch !== this.detachEpoch) {
          // A pause/disconnect happened while attach was in flight; undo it.
          try {
            await chrome.debugger.detach({ tabId });
          } catch {
            /* target may already be gone */
          }
          throw new Error("Debugger attachment was cancelled");
        }
        this.attachedTabs.set(tabId, 1);
      } finally {
        this.attachPromises.delete(tabId);
      }
    })();
    this.attachPromises.set(tabId, attach);
    return attach;
  }

  private async detachDebugger(tabId: number): Promise<void> {
    const count = this.attachedTabs.get(tabId);
    if (count === undefined) return;
    if (count > 1) {
      this.attachedTabs.set(tabId, count - 1);
      return;
    }
    this.attachedTabs.delete(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      /* already detached */
    }
  }

  /** Caller must already hold a debugger attachment (via withDebugger/attachDebugger). */
  private async sendDebuggerCommand<T = any>(
    tabId: number,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
  }

  private async getActiveTab(): Promise<ChromeExt.Tab | null> {
    let activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTabs.length === 0) activeTabs = await chrome.tabs.query({ active: true });
    const active = activeTabs[0];
    return active && active.id !== undefined ? active : null;
  }

  private parseTabId(tabId: string): number {
    const numeric = Number(tabId);
    if (!Number.isInteger(numeric) || numeric <= 0) throw invalidParams(`Invalid tabId: ${tabId}`);
    return numeric;
  }

  private async resolveTab(tabId?: string): Promise<ChromeExt.Tab> {
    if (tabId !== undefined && tabId.length > 0) {
      const numeric = this.parseTabId(tabId);
      let tab: ChromeExt.Tab;
      try {
        tab = await chrome.tabs.get(numeric);
      } catch {
        throw invalidParams(`Unknown browser tab: ${tabId}`);
      }
      if (tab.id === undefined) throw invalidParams(`Unknown browser tab: ${tabId}`);
      if (this.activeTabOnly && !tab.active) {
        throw new BridgeRpcError(
          BRIDGE_ERROR_CODES.invalidParams,
          "Tab is not allowed by the active-tab-only setting; activate the tab or disable Active tab only in the popup",
        );
      }
      return tab;
    }
    const active = await this.getActiveTab();
    if (!active || active.id === undefined) {
      throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "No active browser tab found");
    }
    return active;
  }

  private tabInfo(tab: ChromeExt.Tab): BrowserTabInfo {
    if (tab.id === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    return {
      id: String(tab.id),
      url: tab.url ?? tab.pendingUrl ?? "",
      title: tab.title ?? "",
      active: tab.active === true,
      ...(tab.status === "loading" ? { loading: true } : {}),
    };
  }

  private async refreshTabInfo(tab: ChromeExt.Tab): Promise<BrowserTabInfo> {
    if (tab.id === undefined) return this.tabInfo(tab);
    try {
      return this.tabInfo(await chrome.tabs.get(tab.id));
    } catch {
      return this.tabInfo(tab);
    }
  }

  private async waitForTabComplete(tabId: number, timeoutMs = 15_000): Promise<void> {
    await new Promise<void>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      };
      const listener = (updatedId: number, changeInfo: { status?: string }) => {
        if (updatedId === tabId && changeInfo.status === "complete") finish();
      };
      chrome.tabs.onUpdated.addListener(listener);
      timer = setTimeout(finish, timeoutMs);
      chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab.status === "complete") setTimeout(finish, 50);
        })
        .catch(() => {});
    });
  }

  private async runInTab<T>(
    tabId: number,
    func: (...args: any[]) => unknown,
    args: unknown[] = [],
  ): Promise<T> {
    try {
      const results = await chrome.scripting.executeScript<T>({
        target: { tabId },
        func,
        args,
      });
      const first = results[0];
      if (!first) throw new Error("Script injection returned no result");
      return first.result as T;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        /cannot access|host permission|extension manifest must request permission|extensions gallery cannot be scripted|chrome:\/\/|edge:\/\//i.test(
          message,
        )
      ) {
        return this.runInTabViaDebugger<T>(tabId, func, args);
      }
      throw error;
    }
  }

  private runInTabViaDebugger<T>(
    tabId: number,
    func: (...args: any[]) => unknown,
    args: unknown[],
  ): Promise<T> {
    const expression = `(${func.toString()})(...${JSON.stringify(args)})`;
    return this.withDebugger(tabId, async () => {
      const response = await this.sendDebuggerCommand<any>(tabId, "Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (response?.exceptionDetails) {
        const description =
          response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          "Page script failed";
        throw new Error(String(description));
      }
      return response?.result?.value as T;
    });
  }

  private async withDebugger<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    await this.attachDebugger(tabId);
    try {
      return await fn();
    } finally {
      await this.detachDebugger(tabId);
    }
  }

  async tabs(): Promise<BrowserTabInfo[]> {
    if (this.activeTabOnly) {
      const active = await this.getActiveTab();
      return active ? [this.tabInfo(active)] : [];
    }
    const tabs = await chrome.tabs.query({});
    return tabs.filter((tab) => tab.id !== undefined).map((tab) => this.tabInfo(tab));
  }

  async open(url: string, opts: { newTab?: boolean } = {}): Promise<BrowserTabInfo> {
    const target = assertHttpUrl(url);
    let tab: ChromeExt.Tab;
    if (opts.newTab === true) {
      tab = await chrome.tabs.create({ url: target.toString(), active: true });
    } else {
      const active = await this.getActiveTab();
      if (active && active.id !== undefined) {
        tab = await chrome.tabs.update(active.id, { url: target.toString() });
      } else {
        tab = await chrome.tabs.create({ url: target.toString(), active: true });
      }
    }
    if (tab.id !== undefined) await this.waitForTabComplete(tab.id);
    return this.refreshTabInfo(tab);
  }

  async navigate(opts: {
    tabId?: string;
    url?: string;
    back?: boolean;
    forward?: boolean;
    reload?: boolean;
  }): Promise<BrowserTabInfo> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    if (opts.url !== undefined) {
      const target = assertHttpUrl(opts.url);
      await chrome.tabs.update(tabId, { url: target.toString() });
      await this.waitForTabComplete(tabId);
    } else if (opts.back) {
      await chrome.tabs.goBack(tabId);
      await this.waitForTabComplete(tabId);
    } else if (opts.forward) {
      await chrome.tabs.goForward(tabId);
      await this.waitForTabComplete(tabId);
    } else if (opts.reload) {
      await chrome.tabs.reload(tabId);
      await this.waitForTabComplete(tabId);
    }
    return this.refreshTabInfo(tab);
  }

  async closeTab(tabId?: string): Promise<void> {
    const tab = await this.resolveTab(tabId);
    if (tab.id !== undefined) await chrome.tabs.remove(tab.id);
  }

  async snapshot(opts: { tabId?: string; maxNodes?: number; maxDepth?: number } = {}): Promise<SnapshotResult> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const { maxDepth } = clampSnapshotLimits(opts);
    const tree = await this.runInTab<RawDomNode>(tabId, collectPageTreeInPage, [maxDepth]);
    const plan = planSnapshot(tree ?? { tag: "#root", children: [] }, opts);
    await this.runInTab(tabId, applyRefsInPage, [plan.refs]);
    return {
      tab: await this.refreshTabInfo(tab),
      nodes: plan.nodes,
      text: plan.text,
    };
  }

  async screenshot(opts: { tabId?: string; fullPage?: boolean; format?: "png" | "jpeg"; quality?: number } = {}): Promise<ScreenshotResult> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    return this.withDebugger(tabId, async () => {
      const jpeg = opts.format === "jpeg";
      const params: Record<string, unknown> = { format: jpeg ? "jpeg" : "png" };
      if (jpeg) {
        const quality =
          typeof opts.quality === "number" && Number.isFinite(opts.quality)
            ? Math.min(100, Math.max(1, Math.round(opts.quality)))
            : 70;
        params.quality = quality;
      }
      if (opts.fullPage === true) {
        const metrics = await this.sendDebuggerCommand<any>(tabId, "Page.getLayoutMetrics", {});
        const size = metrics?.cssContentSize ?? metrics?.contentSize;
        if (size && typeof size.width === "number" && typeof size.height === "number") {
          params.captureBeyondViewport = true;
          params.clip = {
            x: 0,
            y: 0,
            width: Math.max(1, Math.ceil(size.width)),
            height: Math.max(1, Math.ceil(size.height)),
            scale: 1,
          };
        }
      }
      const shot = await this.sendDebuggerCommand<any>(tabId, "Page.captureScreenshot", params);
      if (typeof shot?.data !== "string" || shot.data.length === 0) {
        throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Screenshot capture returned no data");
      }
      return { data: shot.data, mimeType: jpeg ? ("image/jpeg" as const) : ("image/png" as const) };
    });
  }

  async readMarkdown(opts: { tabId?: string } = {}): Promise<MarkdownResult> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const content = await this.runInTab<{ html: string; title: string; url: string }>(
      tabId,
      collectReadableInPage,
      [],
    );
    return markdownFromPageHtml(content ?? { html: "", title: tab.title ?? "", url: tab.url ?? "" });
  }

  async extractTable(opts: { tabId?: string; selector?: string } = {}): Promise<ExtractResult> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const html = await this.runInTab<string>(tabId, collectTableHtmlInPage, [opts.selector ?? null]);
    return extractFromPageHtml(html ?? "", tab.title);
  }

  async click(refOrSelector: string, opts: { tabId?: string } = {}): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    if (tab.id === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    await this.runInTab(tab.id, clickInPage, [refToSelector(refOrSelector)]);
  }

  async clickAt(x: number, y: number, opts: { tabId?: string } = {}): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const cx = Math.max(0, Number.isFinite(x) ? x : 0);
    const cy = Math.max(0, Number.isFinite(y) ? y : 0);
    await this.withDebugger(tabId, async () => {
      await this.sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: cx,
        y: cy,
      });
      await this.sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: cx,
        y: cy,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await this.sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: cx,
        y: cy,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
    });
  }

  async wheelAt(
    x: number,
    y: number,
    deltaX: number,
    deltaY: number,
    opts: { tabId?: string } = {},
  ): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const cx = Math.max(0, Number.isFinite(x) ? x : 0);
    const cy = Math.max(0, Number.isFinite(y) ? y : 0);
    const dx = Number.isFinite(deltaX) ? deltaX : 0;
    const dy = Number.isFinite(deltaY) ? deltaY : 0;
    await this.withDebugger(tabId, async () => {
      await this.sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: cx,
        y: cy,
        deltaX: dx,
        deltaY: dy,
      });
    });
  }

  async typeText(text: string, opts: { tabId?: string } = {}): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    await this.withDebugger(tabId, async () => {
      // Insert into the focused element (keyboard capture typing).
      await this.sendDebuggerCommand(tabId, "Input.insertText", { text });
    });
  }

  async type(
    refOrSelector: string,
    text: string,
    opts: { tabId?: string; submit?: boolean } = {},
  ): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    if (tab.id === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    await this.runInTab(tab.id, typeInPage, [refToSelector(refOrSelector), text, opts.submit === true]);
  }

  async select(refOrSelector: string, value: string, opts: { tabId?: string } = {}): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    if (tab.id === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    await this.runInTab(tab.id, selectInPage, [refToSelector(refOrSelector), value]);
  }

  async scroll(opts: {
    tabId?: string;
    refOrSelector?: string;
    deltaX?: number;
    deltaY?: number;
  }): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    if (tab.id === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    if (opts.refOrSelector) {
      await this.runInTab(tab.id, scrollToElementInPage, [refToSelector(opts.refOrSelector)]);
      return;
    }
    await this.runInTab(tab.id, scrollByInPage, [opts.deltaX ?? 0, opts.deltaY ?? 600]);
  }

  async pressKey(key: string, opts: { tabId?: string } = {}): Promise<void> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const def = keyDefinition(key);
    await this.withDebugger(tabId, async () => {
      await this.sendDebuggerCommand(tabId, "Input.dispatchKeyEvent", {
        type: def.text ? "keyDown" : "rawKeyDown",
        key: def.key,
        code: def.code,
        windowsVirtualKeyCode: def.keyCode,
        nativeVirtualKeyCode: def.keyCode,
        ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
      });
      await this.sendDebuggerCommand(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        key: def.key,
        code: def.code,
        windowsVirtualKeyCode: def.keyCode,
        nativeVirtualKeyCode: def.keyCode,
      });
    });
  }

  async wait(opts: { tabId?: string; selector?: string; text?: string; timeoutMs?: number }): Promise<WaitResult> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    const requested = opts.timeoutMs ?? 5000;
    const timeout = Math.min(MAX_WAIT_MS, Math.max(1, Math.floor(Number.isFinite(requested) ? requested : 5000)));
    if (!opts.selector && !opts.text) {
      await sleep(timeout);
      return { matched: true };
    }
    const deadline = Date.now() + timeout;
    for (;;) {
      try {
        const matched = await this.runInTab<boolean>(tabId, waitCheckInPage, [
          opts.selector ?? null,
          opts.text ?? null,
        ]);
        if (matched === true) return { matched: true };
      } catch {
        /* page may be navigating; keep polling until the deadline */
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { matched: false };
      await sleep(Math.min(150, remaining));
    }
  }

  async evalJs(expression: string, opts: { tabId?: string } = {}): Promise<unknown> {
    const tab = await this.resolveTab(opts.tabId);
    const tabId = tab.id;
    if (tabId === undefined) throw new BridgeRpcError(BRIDGE_ERROR_CODES.internalError, "Tab has no id");
    return this.withDebugger(tabId, async () => {
      const response = await this.sendDebuggerCommand<any>(tabId, "Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (response?.exceptionDetails) {
        const description =
          response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          "Script execution failed";
        throw new Error(String(description));
      }
      return response?.result?.value;
    });
  }

  async requestTakeover(req: { reason?: string; message?: string; tabId?: string } = {}): Promise<TakeoverEvent> {
    let tab: ChromeExt.Tab | null = null;
    let tabId: string | undefined = req.tabId;
    if (req.tabId !== undefined) {
      tab = await this.resolveTab(req.tabId);
    } else {
      try {
        tab = await this.resolveTab(undefined);
      } catch {
        tab = null;
      }
    }
    if (tab?.id !== undefined) tabId = String(tab.id);
    let url = tab?.url ?? tab?.pendingUrl;
    let title = tab?.title;
    let pageText: string | undefined;
    if (tab?.id !== undefined) {
      try {
        pageText = await this.runInTab<string>(tab.id, readBodyTextInPage, []);
      } catch {
        pageText = undefined;
      }
    }
    const detected = detectTakeoverGate({ url, title, text: pageText });
    const reason: TakeoverReason = isTakeoverReason(req.reason) ? req.reason : (detected ?? "manual");
    const event: TakeoverEvent = {
      reason,
      message: req.message ?? defaultTakeoverMessage(reason),
      requestedAt: Date.now(),
      ...(tabId ? { tabId } : {}),
      ...(url ? { url } : {}),
      ...(title ? { title } : {}),
    };
    try {
      await this.options.onTakeover?.(event);
    } catch {
      /* notification failure must not fail the takeover response */
    }
    return event;
  }

  /** Dispatch a validated JSON-RPC method to the matching action. */
  async handleRpc(method: string, params: unknown): Promise<unknown> {
    if (!isBridgeRpcMethod(method)) {
      throw new BridgeRpcError(BRIDGE_ERROR_CODES.methodNotFound, `Unknown bridge method: ${method}`);
    }
    const record = asRecord(params);
    switch (method as BridgeRpcMethod) {
      case "browser/tabs":
        return this.tabs();
      case "browser/open": {
        const url = requiredString(record, "url");
        const newTab = optionalBoolean(record, "newTab");
        return this.open(url, newTab !== undefined ? { newTab } : {});
      }
      case "browser/navigate":
        return this.navigate({
          ...(optionalString(record, "tabId") !== undefined ? { tabId: optionalString(record, "tabId") } : {}),
          ...(optionalString(record, "url") !== undefined ? { url: optionalString(record, "url") } : {}),
          ...(optionalBoolean(record, "back") !== undefined ? { back: optionalBoolean(record, "back") } : {}),
          ...(optionalBoolean(record, "forward") !== undefined
            ? { forward: optionalBoolean(record, "forward") }
            : {}),
          ...(optionalBoolean(record, "reload") !== undefined ? { reload: optionalBoolean(record, "reload") } : {}),
        });
      case "browser/closeTab": {
        const tabId = optionalString(record, "tabId");
        return this.closeTab(tabId);
      }
      case "browser/snapshot":
        return this.snapshot({
          ...(optionalString(record, "tabId") !== undefined ? { tabId: optionalString(record, "tabId") } : {}),
          ...(optionalNumber(record, "maxNodes") !== undefined
            ? { maxNodes: optionalNumber(record, "maxNodes") }
            : {}),
          ...(optionalNumber(record, "maxDepth") !== undefined
            ? { maxDepth: optionalNumber(record, "maxDepth") }
            : {}),
        });
      case "browser/screenshot":
        return this.screenshot({
          ...(optionalString(record, "tabId") !== undefined ? { tabId: optionalString(record, "tabId") } : {}),
          ...(optionalBoolean(record, "fullPage") !== undefined
            ? { fullPage: optionalBoolean(record, "fullPage") }
            : {}),
        });
      case "browser/readMarkdown": {
        const tabId = optionalString(record, "tabId");
        return this.readMarkdown(tabId !== undefined ? { tabId } : {});
      }
      case "browser/extractTable": {
        const tabId = optionalString(record, "tabId");
        const selector = optionalString(record, "selector");
        return this.extractTable({
          ...(tabId !== undefined ? { tabId } : {}),
          ...(selector !== undefined ? { selector } : {}),
        });
      }
      case "browser/click": {
        const refOrSelector = requiredString(record, "refOrSelector");
        const tabId = optionalString(record, "tabId");
        return this.click(refOrSelector, tabId !== undefined ? { tabId } : {});
      }
      case "browser/clickAt": {
        const x = requiredNumber(record, "x");
        const y = requiredNumber(record, "y");
        const tabId = optionalString(record, "tabId");
        return this.clickAt(x, y, tabId !== undefined ? { tabId } : {});
      }
      case "browser/type": {
        const refOrSelector = requiredString(record, "refOrSelector");
        const text = requiredString(record, "text");
        const tabId = optionalString(record, "tabId");
        const submit = optionalBoolean(record, "submit");
        return this.type(refOrSelector, text, {
          ...(tabId !== undefined ? { tabId } : {}),
          ...(submit !== undefined ? { submit } : {}),
        });
      }
      case "browser/typeText": {
        const text = requiredString(record, "text");
        const tabId = optionalString(record, "tabId");
        return this.typeText(text, tabId !== undefined ? { tabId } : {});
      }
      case "browser/wheelAt": {
        const x = requiredNumber(record, "x");
        const y = requiredNumber(record, "y");
        const deltaX = optionalNumber(record, "deltaX");
        const deltaY = optionalNumber(record, "deltaY");
        const tabId = optionalString(record, "tabId");
        return this.wheelAt(x, y, deltaX ?? 0, deltaY ?? 0, tabId !== undefined ? { tabId } : {});
      }
      case "browser/select": {
        const refOrSelector = requiredString(record, "refOrSelector");
        const value = requiredString(record, "value");
        const tabId = optionalString(record, "tabId");
        return this.select(refOrSelector, value, tabId !== undefined ? { tabId } : {});
      }
      case "browser/scroll":
        return this.scroll({
          ...(optionalString(record, "tabId") !== undefined ? { tabId: optionalString(record, "tabId") } : {}),
          ...(optionalString(record, "refOrSelector") !== undefined
            ? { refOrSelector: optionalString(record, "refOrSelector") }
            : {}),
          ...(optionalNumber(record, "deltaX") !== undefined ? { deltaX: optionalNumber(record, "deltaX") } : {}),
          ...(optionalNumber(record, "deltaY") !== undefined ? { deltaY: optionalNumber(record, "deltaY") } : {}),
        });
      case "browser/pressKey": {
        const key = requiredString(record, "key");
        const tabId = optionalString(record, "tabId");
        return this.pressKey(key, tabId !== undefined ? { tabId } : {});
      }
      case "browser/wait": {
        const tabId = optionalString(record, "tabId");
        const selector = optionalString(record, "selector");
        const text = optionalString(record, "text");
        const timeoutMs = optionalNumber(record, "timeoutMs");
        return this.wait({
          ...(tabId !== undefined ? { tabId } : {}),
          ...(selector !== undefined ? { selector } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        });
      }
      case "browser/evalJs": {
        const expression = requiredString(record, "expression");
        const tabId = optionalString(record, "tabId");
        return this.evalJs(expression, tabId !== undefined ? { tabId } : {});
      }
      case "browser/requestTakeover": {
        const reason = optionalString(record, "reason");
        const message = optionalString(record, "message");
        const tabId = optionalString(record, "tabId");
        if (reason !== undefined && !isTakeoverReason(reason)) throw invalidParams(`Invalid takeover reason: ${reason}`);
        return this.requestTakeover({
          ...(reason !== undefined ? { reason } : {}),
          ...(message !== undefined ? { message } : {}),
          ...(tabId !== undefined ? { tabId } : {}),
        });
      }
    }
  }
}
