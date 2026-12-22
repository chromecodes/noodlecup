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
  requestTakeover(req?: TakeoverRequest): Promise<TakeoverEvent>;
  close(): Promise<void>;
}
