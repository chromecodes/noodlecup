/**
 * Shared, dependency-free types for @noodlecup/browser.
 * Clean-room implementation (no third-party browser-agent code).
 */

export type ActionRisk = "read" | "interact" | "eval";

export interface BrowserTabInfo {
  id: string;
  url: string;
  title: string;
  active: boolean;
  loading?: boolean;
}

export interface SnapshotNode {
  /** Stable within a page's current DOM: e1, e2, ... */
  ref: string;
  role: string;
  name?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  href?: string;
  depth: number;
}

export interface StructuredTable {
  title?: string;
  columns: string[];
  rows: string[][];
}

export interface StructuredList {
  title?: string;
  ordered?: boolean;
  items: string[];
}

export interface StructuredLink {
  text: string;
  url: string;
}

export interface ExtractResult {
  title?: string;
  tables: StructuredTable[];
  lists: StructuredList[];
  links: StructuredLink[];
  csv: string;
  json: string;
}

export interface BrowserPolicy {
  /** If non-empty, only these domains (and subdomains) may be visited. */
  allowedDomains?: string[];
  /** Always-blocked domains. Takes precedence over allowedDomains. */
  deniedDomains?: string[];
  /** Allow localhost / 127.0.0.0/8 / ::1 when explicitly opted in. */
  allowLoopback?: boolean;
  /** Allow RFC1918 / ULA private network addresses when explicitly opted in. */
  allowPrivateNetworks?: boolean;
  /** Ask | Auto | Full permission behaviour. Defaults to "auto". */
  permissionMode?: "prompt" | "auto" | "full";
  /** Explicitly allow browser_eval_js for this project. */
  allowEvalJs?: boolean;
}

export type PolicyErrorCode =
  | "invalid_url"
  | "blocked_scheme"
  | "blocked_domain"
  | "blocked_ssrf"
  | "blocked_loopback"
  | "blocked_private";

export type PolicyDecision =
  | { allowed: true; url: URL }
  | { allowed: false; code: PolicyErrorCode; reason: string };

export type ConfirmationReason = "payment" | "delete" | "auth_submit";

export interface ToolAssessment {
  risk: ActionRisk;
  allowed: boolean;
  confirmRequired: boolean;
  requiresConfirmation: boolean;
  reasons: ConfirmationReason[];
  error?: "blocked_url" | "eval_requires_permission";
  code?: PolicyErrorCode;
  message?: string;
}

export interface TakeoverRequest {
  reason?: TakeoverReason;
  message?: string;
  tabId?: string;
}

export type TakeoverReason = "login" | "captcha" | "2fa" | "verification" | "manual";

export interface TakeoverEvent {
  reason: TakeoverReason;
  message: string;
  requestedAt: number;
  tabId?: string;
  url?: string;
  title?: string;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  published?: string;
}

export type WebSearchErrorCode =
  | "empty_query"
  | "bot_challenge"
  | "rate_limited"
  | "auth_error"
  | "timeout"
  | "network_error"
  | "http_error"
  | "no_results";

export interface WebSearchResponse {
  query: string;
  provider: string;
  results: WebSearchResult[];
  error?: WebSearchErrorCode;
  retryable?: boolean;
  status?: number;
  message?: string;
}

export interface WebFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title: string;
  text: string;
  truncated: boolean;
}

export interface NavigateOptions {
  tabId?: string;
  url?: string;
  back?: boolean;
  forward?: boolean;
  reload?: boolean;
}

export interface SnapshotOptions {
  tabId?: string;
  maxNodes?: number;
  maxDepth?: number;
}

export interface SnapshotResult {
  tab: BrowserTabInfo;
  nodes: SnapshotNode[];
  text: string;
}

export interface WebMcpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface WebMcpListOptions {
  tabId?: string;
}

export interface WebMcpListResult {
  supported: boolean;
  tools: WebMcpToolInfo[];
  error?: string;
}

export interface WebMcpCallOptions {
  tabId?: string;
}

export interface WebMcpCallResult {
  ok: boolean;
  supported: boolean;
  tool: string;
  result?: unknown;
  error?: string;
}

export interface ScreenshotOptions {
  tabId?: string;
  fullPage?: boolean;
  /** Stream frames prefer JPEG (smaller); agent screenshots stay PNG. */
  format?: "png" | "jpeg";
  /** JPEG quality 0–100 (ignored for PNG). Defaults to 70 when streaming. */
  quality?: number;
  /** Persist to the screenshots directory (default true). Screencast polling passes false. */
  save?: boolean;
}

export interface ScreenshotResult {
  data: string;
  mimeType: "image/png" | "image/jpeg";
  path?: string;
}

export interface MarkdownOptions {
  tabId?: string;
}

export interface MarkdownResult {
  url: string;
  title: string;
  markdown: string;
}

export interface ExtractOptions {
  tabId?: string;
  selector?: string;
}

export interface TypeOptions {
  tabId?: string;
  submit?: boolean;
}

export interface SelectOptions {
  tabId?: string;
}

export interface ScrollOptions {
  tabId?: string;
  refOrSelector?: string;
  deltaX?: number;
  deltaY?: number;
}

export interface PressKeyOptions {
  tabId?: string;
}

export interface WaitOptions {
  tabId?: string;
  selector?: string;
  text?: string;
  timeoutMs?: number;
}

export interface WaitResult {
  matched: boolean;
}

export interface EvalOptions {
  tabId?: string;
}

export interface OpenOptions {
  newTab?: boolean;
}

export type BrowserViewportMode = "desktop" | "mobile" | "fullscreen";

export interface ViewportOptions {
  tabId?: string;
  mode: BrowserViewportMode;
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
}

export interface ConsoleLogEntry {
  level: string;
  text: string;
  timestamp: number;
  url?: string;
  line?: number;
}

export interface NetworkErrorEntry {
  url: string;
  method?: string;
  status?: number;
  error?: string;
  resourceType?: string;
  timestamp: number;
}

export interface ComputedStylesResult {
  selector: string;
  styles: Record<string, string>;
}

export interface ConsoleLogsOptions {
  tabId?: string;
  limit?: number;
}

export interface NetworkErrorsOptions {
  tabId?: string;
  limit?: number;
}

export interface ComputedStylesOptions {
  tabId?: string;
}

export type PreviewTheme = "dark" | "light";
export type PreviewViewport = "desktop" | "mobile";

export interface PreviewVerifyOptions {
  tabId?: string;
  url?: string;
  reload?: boolean;
  viewports?: PreviewViewport[];
  themes?: PreviewTheme[];
  waitMs?: number;
}

export interface PreviewVerifyCapture {
  viewport: PreviewViewport;
  theme: PreviewTheme;
  width: number;
  height: number;
  overflow: boolean;
  overflowPx: number;
  screenshotPath?: string;
  error?: string;
}

export interface PreviewVerifyReport {
  url: string;
  title: string;
  captures: PreviewVerifyCapture[];
  consoleErrors: ConsoleLogEntry[];
  networkErrors: NetworkErrorEntry[];
}

export interface A11yAuditOptions {
  tabId?: string;
}

export interface A11yIssue {
  rule: "missing-title" | "missing-lang" | "horizontal-overflow" | "missing-alt" | "unlabeled-control" | "duplicate-id" | "tiny-tap-target";
  severity: "error" | "warning";
  selector?: string;
  message: string;
}

export interface A11yAuditReport {
  url: string;
  viewport: { width: number; overflow: boolean; overflowPx: number };
  errorCount: number;
  warningCount: number;
  issues: A11yIssue[];
}

export interface BrowserPerfMetricsOptions {
  tabId?: string;
}

/**
 * Navigation Timing / resource / Core Web Vitals snapshot. Every metric is
 * `null` when the page/engine does not expose it (never fabricated), and
 * `supported` is `false` when the evaluation itself was unavailable.
 */
export interface BrowserPerfMetrics {
  url: string;
  title: string;
  supported: boolean;
  /** Time to first byte in ms (Navigation Timing responseStart). */
  ttfbMs: number | null;
  domContentLoadedMs: number | null;
  loadMs: number | null;
  /** Largest Contentful Paint in ms when observed; null when unavailable. */
  lcpMs: number | null;
  /** Cumulative Layout Shift score when observed; null when unavailable. */
  cls: number | null;
  resourceCount: number | null;
  /** Sum of PerformanceResourceTiming.transferSize bytes. */
  resourceTransferBytes: number | null;
  error?: string;
}

export interface ScreencastFrame {
  data: string;
  mimeType: "image/jpeg";
  /** Viewport (CSS pixel) dimensions from CDP screencast metadata. */
  width?: number;
  height?: number;
}

export interface ScreencastOptions {
  tabId?: string;
  format?: "jpeg";
  quality?: number;
  everyNthFrame?: number;
  onFrame: (frame: ScreencastFrame) => void;
}

export interface ScreencastHandle {
  stop: () => Promise<void>;
}

export interface OffscreenScrapeOptions {
  url: string;
  /** Login partition to share with the foreground browser (desktop only). */
  partition?: string;
  /** Navigation/extraction timeout in ms (default 15000, max 60000). */
  timeoutMs?: number;
  includeHtml?: boolean;
  /** Max text characters returned (default 200000). */
  maxChars?: number;
}

export interface OffscreenScrapeResult {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  html?: string;
}

/** Injected by Electron main so server routes can spawn hidden desktop workers. */
export type OffscreenScrapeExecutor = (opts: OffscreenScrapeOptions) => Promise<OffscreenScrapeResult>;

export interface BrowserDriver {
  tabs(): Promise<BrowserTabInfo[]>;
  open(url: string, opts?: OpenOptions): Promise<BrowserTabInfo>;
  navigate(opts: NavigateOptions): Promise<BrowserTabInfo>;
  closeTab(tabId?: string): Promise<void>;
  snapshot(opts?: SnapshotOptions): Promise<SnapshotResult>;
  screenshot(opts?: ScreenshotOptions): Promise<ScreenshotResult>;
  readMarkdown(opts?: MarkdownOptions): Promise<MarkdownResult>;
  extractTable(opts?: ExtractOptions): Promise<ExtractResult>;
  click(refOrSelector: string, opts?: { tabId?: string }): Promise<void>;
  /** Click at viewport coordinates (CSS pixels). Optional so fakes stay valid. */
  clickAt?(x: number, y: number, opts?: { tabId?: string }): Promise<void>;
  /** Move to coordinates and dispatch a wheel scroll. Optional so fakes stay valid. */
  wheelAt?(x: number, y: number, deltaX: number, deltaY: number, opts?: { tabId?: string }): Promise<void>;
  /** Type text into the focused element (keyboard capture). Optional so fakes stay valid. */
  typeText?(text: string, opts?: { tabId?: string }): Promise<void>;
  type(refOrSelector: string, text: string, opts?: TypeOptions): Promise<void>;
  select(refOrSelector: string, value: string, opts?: SelectOptions): Promise<void>;
  scroll(opts: ScrollOptions): Promise<void>;
  pressKey(key: string, opts?: PressKeyOptions): Promise<void>;
  wait(opts: WaitOptions): Promise<WaitResult>;
  evalJs(expression: string, opts?: EvalOptions): Promise<unknown>;
  /** Event-driven CDP screencast (optional; service falls back to polling). */
  startScreencast?(opts: ScreencastOptions): Promise<ScreencastHandle | null>;
  /** Viewport preset (Mobile = 390×844 @2x + touch). Optional for fakes. */
  setViewport?(opts: ViewportOptions): Promise<void>;
  /** Captured console/page errors for the selected tab. Optional for fakes. */
  consoleLogs?(opts?: ConsoleLogsOptions): Promise<ConsoleLogEntry[]>;
  /** Failed requests + HTTP >= 400 responses for the selected tab. */
  networkErrors?(opts?: NetworkErrorsOptions): Promise<NetworkErrorEntry[]>;
  /** Computed CSS styles for an element (all properties or a requested subset). */
  computedStyles?(selector: string, properties?: string[], opts?: ComputedStylesOptions): Promise<ComputedStylesResult>;
  /** Permission-gated Playwright script execution (eval tier). */
  runPlaywright?(script: string, opts?: { tabId?: string }): Promise<unknown>;
  /** 1-call multi-viewport/theme visual + error + overflow verification report. */
  previewVerify?(opts?: PreviewVerifyOptions): Promise<PreviewVerifyReport>;
  /** Lightweight in-page accessibility & responsive quick audit. */
  a11yAudit?(opts?: A11yAuditOptions): Promise<A11yAuditReport>;
  /** Navigation Timing, TTFB, load, LCP/CLS and resource transfer metrics. */
  perfMetrics?(opts?: BrowserPerfMetricsOptions): Promise<BrowserPerfMetrics>;
  /** List WebMCP tools exposed by the page via navigator.modelContext. */
  webmcpList?(opts?: WebMcpListOptions): Promise<WebMcpListResult>;
  /** Invoke a WebMCP tool exposed by the page via navigator.modelContext. */
  webmcpCall?(
    name: string,
    args?: Record<string, unknown>,
    opts?: WebMcpCallOptions,
  ): Promise<WebMcpCallResult>;
  requestTakeover(req?: TakeoverRequest): Promise<TakeoverEvent>;
  close(): Promise<void>;
}
