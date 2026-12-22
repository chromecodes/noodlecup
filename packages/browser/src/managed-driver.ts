import { chmod, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import type {
  BrowserDriver,
  BrowserPolicy,
  BrowserTabInfo,
  EvalOptions,
  ExtractOptions,
  ExtractResult,
  MarkdownOptions,
  MarkdownResult,
  NavigateOptions,
  OpenOptions,
  PressKeyOptions,
  ScreenshotOptions,
  ScreenshotResult,
  ScrollOptions,
  SelectOptions,
  SnapshotOptions,
  SnapshotResult,
  TakeoverEvent,
  TakeoverReason,
  TakeoverRequest,
  TypeOptions,
  WaitOptions,
  WaitResult,
} from "./types.js";
import { assertUrlAllowed, normalizeNavigationUrl } from "./policy.js";
import { detectChromePath, describeChromeSearch, isExecutableFile } from "./chrome-detect.js";
import { detectTakeoverGate } from "./policy.js";
import { htmlToMarkdown } from "./html.js";
import { extractHtml } from "./extract.js";

export const MAX_SNAPSHOT_NODES = 500;
export const MAX_SNAPSHOT_DEPTH = 20;
export const MAX_WAIT_MS = 15_000;

export interface ManagedDriverOptions {
  /** Session/profile key; used as the isolated browser profile directory name. */
  profileKey: string;
  /** Override the base profile directory (default ~/.noodlecup/browser-profiles). */
  baseDir?: string;
  /** Explicit profile directory (overrides baseDir/profileKey). */
  profileDir?: string;
  headless?: boolean;
  /** Explicit Chrome/Chromium executable; defaults to chrome-detect system search. */
  executablePath?: string;
  policy?: BrowserPolicy;
  args?: string[];
  viewport?: { width: number; height: number };
  launchTimeoutMs?: number;
  navigationTimeoutMs?: number;
}

/** Sanitize a profile/session key into a safe single path segment. */
export function sanitizeProfileKey(key: string): string {
  const cleaned = key
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");
  return cleaned.slice(0, 120) || "default";
}

export function resolveProfileDir(options: Pick<ManagedDriverOptions, "profileKey" | "baseDir" | "profileDir">): string {
  if (options.profileDir) return options.profileDir;
  const base = options.baseDir ?? join(homedir(), ".noodlecup", "browser-profiles");
  return join(base, sanitizeProfileKey(options.profileKey));
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Clamp a pointer coordinate to a finite non-negative number (0 for invalid). */
function clampCoord(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

/** Convert a snapshot ref (`e1` or `[e1]`) to a CSS selector; other values pass through. */
export function refToSelector(refOrSelector: string): string {
  const trimmed = refOrSelector.trim();
  const refMatch = /^\[?(e\d+)\]?$/.exec(trimmed);
  if (refMatch?.[1]) return `[data-noodlecup-ref="${refMatch[1]}"]`;
  return refOrSelector;
}

function takeoverMessage(reason: TakeoverReason): string {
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

/**
 * Self-contained page-context snapshot builder (passed to page.evaluate, so it
 * must not reference module-level symbols).
 */
function snapshotInPage(input: { maxNodes: number; maxDepth: number }): { nodes: any[]; text: string } {
  const previous = Array.from(document.querySelectorAll("[data-noodlecup-ref]"));
  for (const el of previous) el.removeAttribute("data-noodlecup-ref");

  const nodes: any[] = [];
  const lines: string[] = [];
  const skipTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD", "META", "LINK", "TITLE"]);
  const nameLimit = 120;

  const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();

  const roleOf = (el: Element): string => {
    const explicit = (el.getAttribute("role") ?? "").trim().toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    switch (tag) {
      case "a":
        return el.hasAttribute("href") ? "link" : "";
      case "button":
        return "button";
      case "input": {
        const type = ((el as HTMLInputElement).type || "text").toLowerCase();
        if (type === "hidden") return "";
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "submit" || type === "button" || type === "reset" || type === "image") return "button";
        if (type === "range") return "slider";
        if (type === "file") return "file";
        return "textbox";
      }
      case "textarea":
        return "textbox";
      case "select":
        return "combobox";
      case "img":
        return "img";
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return "heading";
      case "nav":
        return "navigation";
      case "main":
        return "main";
      case "header":
        return "banner";
      case "footer":
        return "contentinfo";
      case "section":
        return "region";
      case "article":
        return "article";
      case "form":
        return "form";
      case "table":
        return "table";
      case "ul":
      case "ol":
        return "list";
      case "summary":
        return "button";
      default:
        return "";
    }
  };

  const nameOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return collapse(aria).slice(0, nameLimit);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (collapse(text)) return collapse(text).slice(0, nameLimit);
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const labels = el.labels;
      if (labels && labels.length > 0) {
        const labelText = collapse(Array.from(labels).map((label) => label.textContent ?? "").join(" "));
        if (labelText) return labelText.slice(0, nameLimit);
      }
      const placeholder = el.getAttribute("placeholder") ?? el.getAttribute("title") ?? "";
      if (placeholder.trim()) return collapse(placeholder).slice(0, nameLimit);
    }
    if (el instanceof HTMLImageElement) {
      const alt = el.getAttribute("alt") ?? el.getAttribute("title") ?? "";
      if (alt.trim()) return collapse(alt).slice(0, nameLimit);
    }
    const text = collapse(el.textContent ?? "");
    if (text) return text.slice(0, nameLimit);
    const fallback = el.getAttribute("title") ?? el.getAttribute("placeholder") ?? "";
    return collapse(fallback).slice(0, nameLimit);
  };

  const valueOf = (el: Element): string | undefined => {
    if (el instanceof HTMLInputElement) {
      const type = (el.type || "text").toLowerCase();
      if (type === "password") return undefined;
      if (type === "checkbox" || type === "radio") return undefined;
      return el.value ? el.value.slice(0, nameLimit) : undefined;
    }
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      return el.value ? el.value.slice(0, nameLimit) : undefined;
    }
    return undefined;
  };

  const isDisabled = (el: Element): boolean =>
    (el instanceof HTMLButtonElement ||
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement) &&
    el.disabled;

  const visit = (el: Element, depth: number): void => {
    if (nodes.length >= input.maxNodes || depth > input.maxDepth) return;
    if (skipTags.has(el.tagName)) return;
    if (el.getAttribute("aria-hidden") === "true") return;
    if ((el as HTMLElement).hidden) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && ((el as HTMLInputElement).type || "").toLowerCase() === "hidden") return;

    const role = roleOf(el);
    if (role) {
      const ref = `e${nodes.length + 1}`;
      el.setAttribute("data-noodlecup-ref", ref);
      const name = nameOf(el);
      const value = valueOf(el);
      const checked =
        el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? el.checked : undefined;
      const disabled = isDisabled(el) ? true : undefined;
      const href = el instanceof HTMLAnchorElement ? el.getAttribute("href") ?? undefined : undefined;
      const node: any = {
        ref,
        role,
        depth,
        ...(name ? { name } : {}),
        ...(value !== undefined ? { value } : {}),
        ...(checked !== undefined ? { checked } : {}),
        ...(disabled ? { disabled: true } : {}),
        ...(href ? { href } : {}),
      };
      nodes.push(node);
      const parts = [`[${ref}] ${role}`];
      if (name) parts.push(`"${name}"`);
      if (value !== undefined) parts.push(`value="${value}"`);
      if (checked === true) parts.push("checked");
      if (disabled) parts.push("disabled");
      if (href) parts.push(`href=${href}`);
      lines.push(`${"  ".repeat(Math.min(depth, 8))}${parts.join(" ")}`);
      if (nodes.length >= input.maxNodes) return;
    }
    if (depth >= input.maxDepth) return;
    for (const child of Array.from(el.children)) {
      if (nodes.length >= input.maxNodes) return;
      visit(child, depth + 1);
    }
  };

  const root = document.body ?? document.documentElement;
  if (root) {
    for (const child of Array.from(root.children)) {
      if (nodes.length >= input.maxNodes) break;
      visit(child, 0);
    }
  }
  return { nodes, text: lines.join("\n") };
}

/**
 * Managed Chromium driver backed by playwright-core using a persistent,
 * isolated browser profile directory. Never downloads a browser and never
 * touches the user's personal Chrome profile.
 */
export class ManagedCdpDriver implements BrowserDriver {
  private context: BrowserContext | null = null;
  private launching: Promise<BrowserContext> | null = null;
  private activePage: Page | null = null;
  private readonly pages = new Map<string, Page>();
  private readonly pageIds = new WeakMap<Page, string>();
  private tabSeq = 0;
  private closed = false;
  readonly profileDir: string;

  constructor(private readonly options: ManagedDriverOptions) {
    this.profileDir = resolveProfileDir(options);
  }

  private get policy(): BrowserPolicy {
    return this.options.policy ?? {};
  }

  private async ensureContext(): Promise<BrowserContext> {
    if (this.closed) throw new Error("browser driver is closed");
    if (this.context) return this.context;
    if (this.launching) return this.launching;

    this.launching = (async () => {
      const executablePath = this.options.executablePath ?? detectChromePath();
      if (!executablePath) {
        throw new Error(`No Chrome/Chromium executable found. ${describeChromeSearch()}`);
      }
      if (!isExecutableFile(executablePath)) {
        throw new Error(`Browser executable is not executable: ${executablePath}`);
      }
      await mkdir(this.profileDir, { recursive: true, mode: 0o700 });
      try {
        await chmod(this.profileDir, 0o700);
      } catch {
        /* best-effort permission hardening */
      }
      const { chromium } = await import("playwright-core");
      const args = [
        "--disable-dev-shm-usage",
        "--disable-background-networking",
        "--no-first-run",
        "--no-default-browser-check",
        ...(this.options.args ?? []),
      ];
      if (process.env.NOODLECUP_BROWSER_NO_SANDBOX === "1" && !args.includes("--no-sandbox")) {
        args.push("--no-sandbox");
      }
      const context = await chromium.launchPersistentContext(this.profileDir, {
        headless: this.options.headless ?? true,
        executablePath,
        args,
        viewport: this.options.viewport ?? { width: 1280, height: 800 },
        ...(this.options.launchTimeoutMs ? { timeout: this.options.launchTimeoutMs } : {}),
      });
      if (this.closed) {
        await context.close().catch(() => {});
        throw new Error("browser driver is closed");
      }
      this.context = context;
      context.on("page", (page) => this.registerPage(page));
      for (const page of context.pages()) this.registerPage(page);
      if (!this.activePage) {
        const first = this.pages.values().next();
        this.activePage = first.done ? null : first.value;
      }
      return context;
    })();

    try {
      return await this.launching;
    } finally {
      this.launching = null;
    }
  }

  private registerPage(page: Page): void {
    if (this.pageIds.has(page)) return;
    const id = `tab-${++this.tabSeq}`;
    this.pageIds.set(page, id);
    this.pages.set(id, page);
    page.on("close", () => {
      this.pages.delete(id);
      if (this.activePage === page) {
        const last = Array.from(this.pages.values()).at(-1) ?? null;
        this.activePage = last;
      }
    });
  }

  private async requirePage(tabId?: string): Promise<Page> {
    const context = await this.ensureContext();
    if (tabId) {
      const page = this.pages.get(tabId);
      if (!page) throw new Error(`Unknown browser tab: ${tabId}`);
      return page;
    }
    if (!this.activePage) {
      const existing = context.pages();
      if (existing.length > 0) {
        const first = existing[0]!;
        this.registerPage(first);
        this.activePage = first;
      } else {
        const page = await context.newPage();
        this.registerPage(page);
        this.activePage = page;
      }
    }
    return this.activePage!;
  }

  private async tabInfo(page: Page): Promise<BrowserTabInfo> {
    let title = "";
    try {
      title = await page.title();
    } catch {
      title = "";
    }
    let url = "";
    try {
      url = page.url();
    } catch {
      url = "";
    }
    return {
      id: this.pageIds.get(page) ?? `tab-unknown-${++this.tabSeq}`,
      url,
      title,
      active: page === this.activePage,
    };
  }

  async tabs(): Promise<BrowserTabInfo[]> {
    if (!this.context) return [];
    const out: BrowserTabInfo[] = [];
    for (const page of this.pages.values()) {
      if (page.isClosed()) continue;
      out.push(await this.tabInfo(page));
    }
    return out;
  }

  async open(url: string, opts: OpenOptions = {}): Promise<BrowserTabInfo> {
    // Bare hosts (`google.com`, `localhost:3000`) get a scheme before the
    // policy check; dangerous schemes survive normalization and are blocked.
    const target = assertUrlAllowed(normalizeNavigationUrl(url), this.policy);
    const context = await this.ensureContext();
    let page: Page;
    if (!opts.newTab && this.activePage && !this.activePage.isClosed()) {
      page = this.activePage;
    } else {
      page = await context.newPage();
      this.registerPage(page);
    }
    this.activePage = page;
    await page.goto(target.toString(), {
      waitUntil: "domcontentloaded",
      timeout: this.options.navigationTimeoutMs ?? 30_000,
    });
    return this.tabInfo(page);
  }

  async navigate(opts: NavigateOptions): Promise<BrowserTabInfo> {
    const page = await this.requirePage(opts.tabId);
    if (opts.url !== undefined) {
      const target = assertUrlAllowed(normalizeNavigationUrl(opts.url), this.policy);
      await page.goto(target.toString(), {
        waitUntil: "domcontentloaded",
        timeout: this.options.navigationTimeoutMs ?? 30_000,
      });
    } else if (opts.back) {
      await page.goBack({ waitUntil: "domcontentloaded", timeout: this.options.navigationTimeoutMs ?? 30_000 });
    } else if (opts.forward) {
      await page.goForward({ waitUntil: "domcontentloaded", timeout: this.options.navigationTimeoutMs ?? 30_000 });
    } else if (opts.reload) {
      await page.reload({ waitUntil: "domcontentloaded", timeout: this.options.navigationTimeoutMs ?? 30_000 });
    }
    if (opts.tabId) this.activePage = page;
    return this.tabInfo(page);
  }

  async closeTab(tabId?: string): Promise<void> {
    if (!this.context) return;
    let page: Page | undefined;
    if (tabId) {
      page = this.pages.get(tabId);
      if (!page) throw new Error(`Unknown browser tab: ${tabId}`);
    } else {
      page = this.activePage ?? undefined;
    }
    if (!page) return;
    await page.close().catch(() => {});
    this.pages.delete(this.pageIds.get(page) ?? "");
    if (this.activePage === page) {
      this.activePage = Array.from(this.pages.values()).at(-1) ?? null;
    }
  }

  async snapshot(opts: SnapshotOptions = {}): Promise<SnapshotResult> {
    const page = await this.requirePage(opts.tabId);
    const maxNodes = clampInt(opts.maxNodes, 120, 1, MAX_SNAPSHOT_NODES);
    const maxDepth = clampInt(opts.maxDepth, 8, 1, MAX_SNAPSHOT_DEPTH);
    const result = await page.evaluate(snapshotInPage, { maxNodes, maxDepth });
    return {
      tab: await this.tabInfo(page),
      nodes: result.nodes as SnapshotResult["nodes"],
      text: result.text,
    };
  }

  async screenshot(opts: ScreenshotOptions = {}): Promise<ScreenshotResult> {
    const page = await this.requirePage(opts.tabId);
    const jpeg = opts.format === "jpeg";
    const quality =
      typeof opts.quality === "number" && Number.isFinite(opts.quality)
        ? Math.min(100, Math.max(1, Math.round(opts.quality)))
        : 70;
    const buffer = await page.screenshot({
      fullPage: opts.fullPage === true,
      type: jpeg ? "jpeg" : "png",
      ...(jpeg ? { quality } : {}),
    });
    const data = buffer.toString("base64");
    let savedPath: string | undefined;
    if (opts.save !== false) {
      try {
        const dir = join(this.profileDir, "screenshots");
        await mkdir(dir, { recursive: true, mode: 0o700 });
        savedPath = join(dir, `screenshot-${Date.now()}.${jpeg ? "jpg" : "png"}`);
        await writeFile(savedPath, buffer, { mode: 0o600 });
      } catch {
        savedPath = undefined;
      }
    }
    return {
      data,
      mimeType: jpeg ? "image/jpeg" : "image/png",
      ...(savedPath ? { path: savedPath } : {}),
    };
  }

  async readMarkdown(opts: MarkdownOptions = {}): Promise<MarkdownResult> {
    const page = await this.requirePage(opts.tabId);
    const content = await page.evaluate(() => {
      const main = document.querySelector("main, article, [role='main']") ?? document.body;
      return {
        html: main?.outerHTML ?? "",
        title: document.title,
        url: location.href,
      };
    });
    return {
      url: content.url,
      title: content.title,
      markdown: htmlToMarkdown(content.html),
    };
  }

  async extractTable(opts: ExtractOptions = {}): Promise<ExtractResult> {
    const page = await this.requirePage(opts.tabId);
    let html = "";
    if (opts.selector) {
      const locator = page.locator(opts.selector).first();
      html = await locator.evaluate((el) => el.outerHTML);
    } else {
      html = await page.evaluate(() => {
        const main = document.querySelector("main, article, [role='main']") ?? document.body;
        return main?.outerHTML ?? "";
      });
    }
    const result = extractHtml(html);
    if (!result.title) {
      try {
        const pageTitle = await page.title();
        if (pageTitle) result.title = pageTitle;
      } catch {
        /* title is optional */
      }
    }
    return result;
  }

  async click(refOrSelector: string, opts: { tabId?: string } = {}): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    await page.locator(refToSelector(refOrSelector)).first().click({ timeout: 10_000 });
  }

  async clickAt(x: number, y: number, opts: { tabId?: string } = {}): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    await page.mouse.click(clampCoord(x), clampCoord(y));
  }

  async wheelAt(
    x: number,
    y: number,
    deltaX: number,
    deltaY: number,
    opts: { tabId?: string } = {},
  ): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    await page.mouse.move(clampCoord(x), clampCoord(y));
    const dx = typeof deltaX === "number" && Number.isFinite(deltaX) ? deltaX : 0;
    const dy = typeof deltaY === "number" && Number.isFinite(deltaY) ? deltaY : 0;
    await page.mouse.wheel(dx, dy);
  }

  async typeText(text: string, opts: { tabId?: string } = {}): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    // Real key events into the focused element (keyboard capture typing).
    await page.keyboard.type(text);
  }

  async type(refOrSelector: string, text: string, opts: TypeOptions = {}): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    const locator = page.locator(refToSelector(refOrSelector)).first();
    await locator.fill(text, { timeout: 10_000 });
    if (opts.submit) await locator.press("Enter", { timeout: 10_000 });
  }

  async select(refOrSelector: string, value: string, opts: SelectOptions = {}): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    await page.locator(refToSelector(refOrSelector)).first().selectOption(value, { timeout: 10_000 });
  }

  async scroll(opts: ScrollOptions): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    if (opts.refOrSelector) {
      await page.locator(refToSelector(opts.refOrSelector)).first().scrollIntoViewIfNeeded({ timeout: 10_000 });
      return;
    }
    await page.evaluate(
      (delta) => {
        window.scrollBy(delta.x, delta.y);
      },
      { x: opts.deltaX ?? 0, y: opts.deltaY ?? 600 },
    );
  }

  async pressKey(key: string, opts: PressKeyOptions = {}): Promise<void> {
    const page = await this.requirePage(opts.tabId);
    await page.keyboard.press(key);
  }

  async wait(opts: WaitOptions): Promise<WaitResult> {
    const page = await this.requirePage(opts.tabId);
    const timeout = clampInt(opts.timeoutMs, 5000, 1, MAX_WAIT_MS);
    if (opts.selector) {
      try {
        await page.waitForSelector(opts.selector, { timeout });
        return { matched: true };
      } catch {
        return { matched: false };
      }
    }
    if (opts.text) {
      try {
        await page.waitForFunction(
          (needle) => (document.body?.innerText ?? "").includes(needle),
          opts.text,
          { timeout },
        );
        return { matched: true };
      } catch {
        return { matched: false };
      }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeout);
      timer.unref?.();
    });
    return { matched: true };
  }

  async evalJs(expression: string, opts: EvalOptions = {}): Promise<unknown> {
    if (!(this.policy.allowEvalJs === true || this.policy.permissionMode === "full")) {
      throw new Error("browser_eval_js is gated: enable script execution for this project or use full permission mode");
    }
    const page = await this.requirePage(opts.tabId);
    return page.evaluate(expression);
  }

  async requestTakeover(req: TakeoverRequest = {}): Promise<TakeoverEvent> {
    let tabId = req.tabId;
    let url: string | undefined;
    let title: string | undefined;
    let pageText: string | undefined;
    const page = req.tabId ? this.pages.get(req.tabId) ?? null : this.activePage;
    if (page && !page.isClosed()) {
      tabId = tabId ?? this.pageIds.get(page);
      try {
        url = page.url();
      } catch {
        url = undefined;
      }
      try {
        title = await page.title();
      } catch {
        title = undefined;
      }
      try {
        pageText = await page.evaluate(() => (document.body?.innerText ?? "").slice(0, 4000));
      } catch {
        pageText = undefined;
      }
    }
    const detected = detectTakeoverGate({ url, title, text: pageText });
    const reason: TakeoverReason = req.reason ?? detected ?? "manual";
    return {
      reason,
      message: req.message ?? takeoverMessage(reason),
      requestedAt: Date.now(),
      ...(tabId ? { tabId } : {}),
      ...(url ? { url } : {}),
      ...(title ? { title } : {}),
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.launching) {
      try {
        await this.launching;
      } catch {
        /* launch failure is already surfaced to the caller */
      }
    }
    const context = this.context;
    this.context = null;
    this.activePage = null;
    this.pages.clear();
    if (context) {
      try {
        await context.close();
      } catch {
        /* best-effort close */
      }
    }
  }
}
