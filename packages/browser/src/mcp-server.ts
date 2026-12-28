import { createInterface } from "node:readline";
import type {
  ActionRisk,
  BrowserDriver,
  BrowserPolicy,
  ConfirmationReason,
  TakeoverReason,
} from "./types.js";
import { assessToolCall } from "./policy.js";
import { BrowserDriverRegistry, type BrowserDriverRegistryOptions } from "./driver-registry.js";
import { MAX_WAIT_MS, type ManagedDriverOptions } from "./managed-driver.js";
import { WebFetchError, webFetch, type WebFetchOptions } from "./web/fetch.js";
import { webSearch, type WebSearchOptions } from "./web/search.js";
import { BrowserPolicyError } from "./policy.js";
import { SnapshotRefRegistry, buildCompactSnapshot, compactRef, isElementRef, stripCompactRef } from "./snapshot-refs.js";
import type { WebFetchResult, WebMcpCallResult, WebMcpListResult, WebSearchResponse } from "./types.js";

export const MCP_SERVER_NAME = "noodlecup-browser";
export const MCP_SERVER_VERSION = "0.1.0";
export const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
export const TAKEOVER_REASONS: readonly TakeoverReason[] = ["login", "captcha", "2fa", "verification", "manual"];
export const TOOL_NAMES = [
  "web_search",
  "web_fetch",
  "browser_tabs_list",
  "browser_open",
  "browser_navigate",
  "browser_close",
  "browser_snapshot",
  "browser_screenshot",
  "browser_preview_verify",
  "browser_a11y_audit",
  "browser_perf_metrics",
  "browser_read_markdown",
  "browser_extract_table",
  "browser_click",
  "browser_type",
  "browser_select",
  "browser_scroll",
  "browser_press_key",
  "browser_wait",
  "browser_console_logs",
  "browser_network_errors",
  "browser_computed_styles",
  "browser_eval_js",
  "browser_run_playwright",
  "browser_webmcp_list",
  "browser_webmcp_call",
  "browser_request_takeover",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface McpToolDefinition {
  name: ToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

const TAB_ID_SCHEMA = { type: "string", description: "Optional tab ID from browser_tabs_list; defaults to the active tab." };

function objectSchema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

/** MCP tools/list definitions for the complete browser + web tool surface. */
export const TOOL_DEFINITIONS: readonly McpToolDefinition[] = Object.freeze([
  {
    name: "web_search",
    description: "Search the public web and return ranked results (title, url, snippet). Works without opening a browser.",
    inputSchema: objectSchema(
      {
        query: { type: "string", description: "Search query." },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "Maximum results (default 8, max 20)." },
      },
      ["query"],
    ),
  },
  {
    name: "web_fetch",
    description: "Fetch a public web page and convert it into clean readable Markdown/text (SSRF-protected).",
    inputSchema: objectSchema({ url: { type: "string", description: "HTTP(S) URL to fetch." } }, ["url"]),
  },
  {
    name: "browser_tabs_list",
    description: "List open browser tabs (id, url, title, active).",
    inputSchema: objectSchema({}),
  },
  {
    name: "browser_open",
    description: "Open a URL in a new or the active browser tab (guarded by URL/SSRF policy).",
    inputSchema: objectSchema(
      {
        url: { type: "string", description: "HTTP(S) URL to open." },
        newTab: { type: "boolean", description: "Open in a new tab instead of the active tab." },
      },
      ["url"],
    ),
  },
  {
    name: "browser_navigate",
    description: "Navigate the browser: load a URL or go back/forward/reload.",
    inputSchema: objectSchema({
      url: { type: "string", description: "HTTP(S) URL to navigate to." },
      back: { type: "boolean", description: "Go back in history." },
      forward: { type: "boolean", description: "Go forward in history." },
      reload: { type: "boolean", description: "Reload the current page." },
      tabId: TAB_ID_SCHEMA,
    }),
  },
  {
    name: "browser_close",
    description: "Close a browser tab (or the active tab when tabId is omitted).",
    inputSchema: objectSchema({ tabId: TAB_ID_SCHEMA }),
  },
  {
    name: "browser_snapshot",
    description: "Capture a compact accessibility/DOM snapshot with stable element refs (e1, e2, ... or @e1 in compact mode) for interaction.",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
      maxNodes: { type: "integer", minimum: 1, maximum: 500, description: "Maximum nodes to include (default 120)." },
      maxDepth: { type: "integer", minimum: 1, maximum: 20, description: "Maximum tree depth (default 8)." },
      compact: { type: "boolean", description: "Return a token-tight accessibility text snapshot using @e1, @e2, ... refs." },
    }),
  },
  {
    name: "browser_screenshot",
    description: "Capture a PNG screenshot of the active or selected tab (base64 image + scratch path).",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
      fullPage: { type: "boolean", description: "Capture the full scrollable page instead of the viewport." },
    }),
  },
  {
    name: "browser_preview_verify",
    description: "Reload (optional) and verify desktop/mobile + dark/light screenshots, horizontal overflow, console errors, and network errors in one call.",
    inputSchema: objectSchema({
      url: { type: "string", description: "Optional HTTP(S) URL to open before verifying." },
      reload: { type: "boolean", description: "Reload the current page before capturing (default true when url is omitted)." },
      viewports: {
        type: "array",
        items: { type: "string", enum: ["desktop", "mobile"] },
        description: "Viewports to capture (default: ['desktop', 'mobile']).",
      },
      themes: {
        type: "array",
        items: { type: "string", enum: ["dark", "light"] },
        description: "Color schemes to capture (default: ['dark', 'light']).",
      },
      waitMs: { type: "integer", minimum: 0, maximum: MAX_WAIT_MS, description: "Optional settle delay in ms after load/reload." },
      tabId: TAB_ID_SCHEMA,
    }),
  },
  {
    name: "browser_a11y_audit",
    description: "Run a lightweight in-page accessibility and responsive audit (missing alt, unlabeled controls, duplicate IDs, title/lang, overflow, tiny tap targets).",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
    }),
  },
  {
    name: "browser_perf_metrics",
    description: "Collect Navigation Timing (TTFB, DOMContentLoaded, load), LCP/CLS when observable, and resource count/transfer bytes as honest ms/bytes or null.",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
    }),
  },
  {
    name: "browser_read_markdown",
    description: "Extract the main readable page content as clean Markdown.",
    inputSchema: objectSchema({ tabId: TAB_ID_SCHEMA }),
  },
  {
    name: "browser_extract_table",
    description: "Extract HTML tables, lists and links into structured JSON plus primary-table CSV.",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
      selector: { type: "string", description: "Optional CSS selector limiting extraction to a subtree." },
    }),
  },
  {
    name: "browser_click",
    description: "Click an element by snapshot ref (e.g. e1) or CSS selector.",
    inputSchema: objectSchema(
      {
        ref: { type: "string", description: "Snapshot ref (e.g. e1) or CSS selector." },
        tabId: TAB_ID_SCHEMA,
      },
      ["ref"],
    ),
  },
  {
    name: "browser_type",
    description: "Type text into an input/textarea identified by snapshot ref or CSS selector.",
    inputSchema: objectSchema(
      {
        ref: { type: "string", description: "Snapshot ref (e.g. e1) or CSS selector." },
        text: { type: "string", description: "Text to enter." },
        submit: { type: "boolean", description: "Press Enter after typing." },
        tabId: TAB_ID_SCHEMA,
      },
      ["ref", "text"],
    ),
  },
  {
    name: "browser_select",
    description: "Choose an option in a <select> element by snapshot ref or CSS selector.",
    inputSchema: objectSchema(
      {
        ref: { type: "string", description: "Snapshot ref (e.g. e1) or CSS selector." },
        value: { type: "string", description: "Option value or label to select." },
        tabId: TAB_ID_SCHEMA,
      },
      ["ref", "value"],
    ),
  },
  {
    name: "browser_scroll",
    description: "Scroll the page or bring an element into view.",
    inputSchema: objectSchema({
      ref: { type: "string", description: "Optional snapshot ref or CSS selector to scroll into view." },
      deltaX: { type: "number", description: "Horizontal scroll delta in pixels." },
      deltaY: { type: "number", description: "Vertical scroll delta in pixels (default 600)." },
      tabId: TAB_ID_SCHEMA,
    }),
  },
  {
    name: "browser_press_key",
    description: "Press a keyboard key in the active or selected tab (e.g. Enter, Escape, Tab).",
    inputSchema: objectSchema(
      {
        key: { type: "string", description: "Playwright key name such as Enter, Escape, Tab, ArrowDown." },
        tabId: TAB_ID_SCHEMA,
      },
      ["key"],
    ),
  },
  {
    name: "browser_wait",
    description: "Wait for a selector, visible text, or a bounded delay (max 15s).",
    inputSchema: objectSchema({
      selector: { type: "string", description: "CSS selector to wait for." },
      text: { type: "string", description: "Page text to wait for." },
      timeoutMs: { type: "integer", minimum: 1, maximum: MAX_WAIT_MS, description: "Timeout in ms (default 5000, max 15000)." },
      tabId: TAB_ID_SCHEMA,
    }),
  },
  {
    name: "browser_console_logs",
    description: "Read captured console messages and page errors from the active or selected tab.",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
      limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum entries to return (default 100, max 500)." },
    }),
  },
  {
    name: "browser_network_errors",
    description: "Read failed network requests and HTTP 4xx/5xx responses from the active or selected tab.",
    inputSchema: objectSchema({
      tabId: TAB_ID_SCHEMA,
      limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum entries to return (default 100, max 500)." },
    }),
  },
  {
    name: "browser_computed_styles",
    description: "Inspect computed CSS styles for an element in the active or selected tab.",
    inputSchema: objectSchema(
      {
        selector: { type: "string", description: "CSS selector for the element to inspect." },
        properties: {
          type: "array",
          items: { type: "string" },
          description: "Optional subset of CSS properties; omit for all computed properties.",
        },
        tabId: TAB_ID_SCHEMA,
      },
      ["selector"],
    ),
  },
  {
    name: "browser_eval_js",
    description: "Evaluate read/transform JavaScript in the page context (permission-gated).",
    inputSchema: objectSchema(
      {
        expression: { type: "string", description: "JavaScript expression to evaluate in the page." },
        tabId: TAB_ID_SCHEMA,
      },
      ["expression"],
    ),
  },
  {
    name: "browser_run_playwright",
    description:
      "Run a Playwright script against the live browser context (permission-gated; page/context/browser/playwright are in scope).",
    inputSchema: objectSchema(
      {
        script: {
          type: "string",
          description: "Async JavaScript body with page, context, browser, and playwright variables in scope; return a JSON-serializable value.",
        },
        tabId: TAB_ID_SCHEMA,
      },
      ["script"],
    ),
  },
  {
    name: "browser_webmcp_list",
    description: "List WebMCP tools exposed by the current page via navigator.modelContext (returns an honest empty list when unsupported).",
    inputSchema: objectSchema({ tabId: TAB_ID_SCHEMA }),
  },
  {
    name: "browser_webmcp_call",
    description: "Call a WebMCP tool exposed by the current page via navigator.modelContext.",
    inputSchema: objectSchema(
      {
        name: { type: "string", description: "WebMCP tool name from browser_webmcp_list." },
        args: { type: "object", description: "Arguments object passed to the page tool.", additionalProperties: true },
        tabId: TAB_ID_SCHEMA,
      },
      ["name"],
    ),
  },
  {
    name: "browser_request_takeover",
    description: "Pause and ask the user to complete login, 2FA, CAPTCHA, or another verification directly in the browser tab.",
    inputSchema: objectSchema({
      reason: { type: "string", enum: [...TAKEOVER_REASONS], description: "Why human takeover is needed." },
      message: { type: "string", description: "Optional message shown to the user." },
      tabId: TAB_ID_SCHEMA,
    }),
  },
]);

export interface ConfirmationRequest {
  tool: string;
  args: Record<string, unknown>;
  risk: ActionRisk;
  reasons: ConfirmationReason[];
  requiresConfirmation: boolean;
}

export interface BrowserMcpServerOptions {
  policy?: BrowserPolicy;
  /** Optional live policy resolver (overrides static `policy` on every call). */
  getPolicy?: () => BrowserPolicy;
  /** Convenience injection of a single fake/fixed driver for tests. */
  driver?: BrowserDriver;
  driverRegistry?: BrowserDriverRegistry;
  /** Optional shared driver executor (e.g. `BrowserService.withActiveDriver`). */
  withDriver?: <T>(fn: (driver: BrowserDriver) => Promise<T> | T) => Promise<T>;
  createDriver?: (sessionKey: string) => BrowserDriver;
  driverOptions?: Partial<Omit<ManagedDriverOptions, "profileKey" | "policy">>;
  sessionKey?: string;
  idleTimeoutMs?: number;
  /** Optional confirmation callback for risky interactions in prompt/auto modes. */
  confirm?: (request: ConfirmationRequest) => boolean | Promise<boolean>;
  webSearchImpl?: typeof webSearch;
  webFetchImpl?: typeof webFetch;
}

type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolCallResult {
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

class McpInvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpInvalidParamsError";
  }
}

function jsonRpcResult(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolOk(value: unknown, extra?: { isError?: boolean; content?: ToolContent[] }): ToolCallResult {
  const content: ToolContent[] =
    extra?.content ??
    [{ type: "text", text: value === undefined ? "ok" : JSON.stringify(value) }];
  const structuredContent = isPlainObject(value) ? value : undefined;
  return {
    content,
    ...(structuredContent ? { structuredContent } : {}),
    ...(extra?.isError ? { isError: true } : {}),
  };
}

function toolError(
  error: string,
  message: string,
  details: Record<string, unknown> = {},
): ToolCallResult {
  const structuredContent: Record<string, unknown> = { error, message, ...details };
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: true,
  };
}

function requireString(
  args: Record<string, unknown>,
  key: string,
  opts: { allowEmpty?: boolean } = {},
): string {
  const value = args[key];
  if (typeof value !== "string") throw new McpInvalidParamsError(`Argument "${key}" must be a string`);
  if (!opts.allowEmpty && value.trim().length === 0) {
    throw new McpInvalidParamsError(`Argument "${key}" must be a non-empty string`);
  }
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new McpInvalidParamsError(`Argument "${key}" must be a string`);
  return value;
}

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new McpInvalidParamsError(`Argument "${key}" must be an array of strings`);
  }
  return value as string[];
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new McpInvalidParamsError(`Argument "${key}" must be a boolean`);
  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new McpInvalidParamsError(`Argument "${key}" must be a finite number`);
  }
  return value;
}

function optionalInt(args: Record<string, unknown>, key: string, min?: number, max?: number): number | undefined {
  const value = optionalNumber(args, key);
  if (value === undefined) return undefined;
  let result = Math.floor(value);
  if (min !== undefined) result = Math.max(min, result);
  if (max !== undefined) result = Math.min(max, result);
  return result;
}

/**
 * Clean stdio JSON-RPC 2.0 MCP server for Noodlecup's browser + web tools.
 * Zero SDK dependency; cleanly testable with an injected fake BrowserDriver.
 */
export class BrowserMcpServer {
  private readonly policy: BrowserPolicy;
  private readonly getPolicy?: () => BrowserPolicy;
  private readonly registry: BrowserDriverRegistry;
  private readonly withDriverOverride?: BrowserMcpServerOptions["withDriver"];
  private readonly sessionKey: string;
  private readonly confirm?: BrowserMcpServerOptions["confirm"];
  private readonly webSearchImpl: typeof webSearch;
  private readonly webFetchImpl: typeof webFetch;
  private readonly refRegistry = new SnapshotRefRegistry();
  private closed = false;

  constructor(options: BrowserMcpServerOptions = {}) {
    this.policy = options.policy ?? {};
    this.getPolicy = options.getPolicy;
    this.withDriverOverride = options.withDriver;
    this.sessionKey = options.sessionKey ?? process.env.NOODLECUP_BROWSER_SESSION ?? "default";
    this.confirm = options.confirm;
    this.webSearchImpl = options.webSearchImpl ?? webSearch;
    this.webFetchImpl = options.webFetchImpl ?? webFetch;

    if (options.driverRegistry) {
      this.registry = options.driverRegistry;
    } else {
      const registryOptions: BrowserDriverRegistryOptions = {
        policy: this.policy,
        ...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
        ...(options.driverOptions ? { driverOptions: options.driverOptions } : {}),
      };
      if (options.createDriver) registryOptions.createDriver = options.createDriver;
      else if (options.driver) registryOptions.createDriver = () => options.driver!;
      this.registry = new BrowserDriverRegistry(registryOptions);
    }
  }

  private activePolicy(): BrowserPolicy {
    return this.getPolicy ? this.getPolicy() : this.policy;
  }

  private async useDriver<T>(fn: (driver: BrowserDriver) => Promise<T> | T): Promise<T> {
    if (this.withDriverOverride) return this.withDriverOverride(fn);
    return this.registry.withDriver(this.sessionKey, fn);
  }

  /** Normalize compact/raw refs and reject refs invalidated by navigation. */
  private resolveRefInput(
    raw: string,
    tabId?: string,
  ): { value: string } | { error: ToolCallResult } {
    if (!isElementRef(raw)) return { value: raw };
    const canonical = stripCompactRef(raw);
    if (this.refRegistry.isStale(raw, tabId)) {
      const display = compactRef(canonical);
      return {
        error: toolError(
          "stale_ref",
          `Snapshot ref ${display} is stale after navigation; call browser_snapshot again before interacting.`,
          { code: "stale_ref", ref: display },
        ),
      };
    }
    return { value: canonical };
  }

  private async callTool(name: string, rawArgs: unknown): Promise<ToolCallResult> {
    if (!isPlainObject(rawArgs ?? {})) {
      throw new McpInvalidParamsError("Tool arguments must be an object");
    }
    const args = (rawArgs ?? {}) as Record<string, unknown>;

    // Policy check applies to every tool call (web_search has no URL resource).
    const policy = this.activePolicy();
    const assessment = assessToolCall(name, args, policy);
    if (!assessment.allowed) {
      return toolError(
        assessment.error ?? "blocked",
        assessment.message ?? "Tool call blocked by browser policy",
        {
          risk: assessment.risk,
          ...(assessment.code ? { code: assessment.code } : {}),
          ...(assessment.reasons.length > 0 ? { reasons: assessment.reasons } : {}),
        },
      );
    }

    const mode = policy.permissionMode ?? "auto";
    if (
      mode !== "full" &&
      (assessment.requiresConfirmation || assessment.confirmRequired) &&
      (assessment.risk === "interact" || assessment.requiresConfirmation)
    ) {
      let approved = false;
      if (this.confirm) {
        try {
          approved = await this.confirm({
            tool: name,
            args,
            risk: assessment.risk,
            reasons: assessment.reasons,
            requiresConfirmation: assessment.requiresConfirmation,
          });
        } catch {
          approved = false;
        }
      }
      if (!approved) {
        return toolError(
          "confirmation_required",
          `Confirmation required for ${name}${assessment.reasons.length > 0 ? ` (${assessment.reasons.join(", ")})` : ""}`,
          { risk: assessment.risk, reasons: assessment.reasons },
        );
      }
    }

    try {
      return await this.dispatchTool(name, args);
    } catch (error) {
      if (error instanceof McpInvalidParamsError) throw error;
      if (error instanceof WebFetchError) {
        return toolError(error.code, error.message, { code: error.code });
      }
      if (error instanceof BrowserPolicyError) {
        return toolError(error.code, error.message, { code: error.code });
      }
      const message = error instanceof Error ? error.message : String(error);
      return toolError("execution_error", message);
    }
  }

  private async dispatchTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    switch (name) {
      case "web_search": {
        const query = requireString(args, "query", { allowEmpty: true });
        const limit = optionalInt(args, "limit", 1, 20);
        const searchOpts: WebSearchOptions = { ...(limit !== undefined ? { limit } : {}) };
        const response: WebSearchResponse = await this.webSearchImpl(query, searchOpts);
        return toolOk(response, response.error ? { isError: true } : undefined);
      }
      case "web_fetch": {
        const url = requireString(args, "url");
        const fetchOpts: WebFetchOptions = { policy: this.activePolicy() };
        const result: WebFetchResult = await this.webFetchImpl(url, fetchOpts);
        return toolOk(result);
      }
      case "browser_tabs_list":
        return toolOk(await this.useDriver((driver) => driver.tabs()));
      case "browser_open": {
        const url = requireString(args, "url");
        const newTab = optionalBoolean(args, "newTab");
        const tab = await this.useDriver((driver) =>
          driver.open(url, newTab !== undefined ? { newTab } : {}),
        );
        this.refRegistry.invalidate();
        return toolOk(tab);
      }
      case "browser_navigate": {
        const url = optionalString(args, "url");
        const back = optionalBoolean(args, "back");
        const forward = optionalBoolean(args, "forward");
        const reload = optionalBoolean(args, "reload");
        const tabId = optionalString(args, "tabId");
        if (url === undefined && !back && !forward && !reload) {
          throw new McpInvalidParamsError("browser_navigate requires url, back, forward, or reload");
        }
        const tab = await this.useDriver((driver) =>
          driver.navigate({
            ...(tabId ? { tabId } : {}),
            ...(url !== undefined ? { url } : {}),
            ...(back !== undefined ? { back } : {}),
            ...(forward !== undefined ? { forward } : {}),
            ...(reload !== undefined ? { reload } : {}),
          }),
        );
        this.refRegistry.invalidate();
        return toolOk(tab);
      }
      case "browser_close": {
        const tabId = optionalString(args, "tabId");
        await this.useDriver((driver) => driver.closeTab(tabId));
        this.refRegistry.invalidate();
        return toolOk(undefined);
      }
      case "browser_snapshot": {
        const tabId = optionalString(args, "tabId");
        const maxNodes = optionalInt(args, "maxNodes", 1, 500);
        const maxDepth = optionalInt(args, "maxDepth", 1, 20);
        const compact = optionalBoolean(args, "compact");
        const snapshot = await this.useDriver((driver) =>
          driver.snapshot({
            ...(tabId ? { tabId } : {}),
            ...(maxNodes !== undefined ? { maxNodes } : {}),
            ...(maxDepth !== undefined ? { maxDepth } : {}),
          }),
        );
        this.refRegistry.record(snapshot, tabId);
        if (compact) {
          const built = buildCompactSnapshot(snapshot);
          return toolOk(
            {
              url: built.url,
              title: built.title,
              compact: built.text,
              nodes: built.nodes,
              nodeCount: built.nodeCount,
            },
            { content: [{ type: "text", text: built.text }] },
          );
        }
        return toolOk(snapshot);
      }
      case "browser_screenshot": {
        const tabId = optionalString(args, "tabId");
        const fullPage = optionalBoolean(args, "fullPage");
        const result = await this.useDriver((driver) =>
          driver.screenshot({
            ...(tabId ? { tabId } : {}),
            ...(fullPage !== undefined ? { fullPage } : {}),
          }),
        );
        const summary: Record<string, unknown> = { mimeType: result.mimeType, ...(result.path ? { path: result.path } : {}) };
        return {
          content: [
            { type: "image", data: result.data, mimeType: result.mimeType },
            { type: "text", text: JSON.stringify(summary) },
          ],
          structuredContent: { ...summary, data: result.data },
        };
      }
      case "browser_read_markdown": {
        const tabId = optionalString(args, "tabId");
        return toolOk(await this.useDriver((driver) => driver.readMarkdown(tabId ? { tabId } : {})));
      }
      case "browser_extract_table": {
        const tabId = optionalString(args, "tabId");
        const selector = optionalString(args, "selector");
        return toolOk(
          await this.useDriver((driver) =>
            driver.extractTable({
              ...(tabId ? { tabId } : {}),
              ...(selector ? { selector } : {}),
            }),
          ),
        );
      }
      case "browser_click": {
        const refInput = requireString(args, "ref");
        const tabId = optionalString(args, "tabId");
        const resolved = this.resolveRefInput(refInput, tabId);
        if ("error" in resolved) return resolved.error;
        await this.useDriver((driver) => driver.click(resolved.value, tabId ? { tabId } : {}));
        return toolOk(undefined);
      }
      case "browser_type": {
        const refInput = requireString(args, "ref");
        const text = requireString(args, "text", { allowEmpty: true });
        const tabId = optionalString(args, "tabId");
        const submit = optionalBoolean(args, "submit");
        const resolved = this.resolveRefInput(refInput, tabId);
        if ("error" in resolved) return resolved.error;
        await this.useDriver((driver) =>
          driver.type(resolved.value, text, {
            ...(tabId ? { tabId } : {}),
            ...(submit !== undefined ? { submit } : {}),
          }),
        );
        return toolOk(undefined);
      }
      case "browser_select": {
        const refInput = requireString(args, "ref");
        const value = requireString(args, "value");
        const tabId = optionalString(args, "tabId");
        const resolved = this.resolveRefInput(refInput, tabId);
        if ("error" in resolved) return resolved.error;
        await this.useDriver((driver) => driver.select(resolved.value, value, tabId ? { tabId } : {}));
        return toolOk(undefined);
      }
      case "browser_scroll": {
        const refInput = optionalString(args, "ref");
        const deltaX = optionalNumber(args, "deltaX");
        const deltaY = optionalNumber(args, "deltaY");
        const tabId = optionalString(args, "tabId");
        let ref: string | undefined;
        if (refInput !== undefined) {
          const resolved = this.resolveRefInput(refInput, tabId);
          if ("error" in resolved) return resolved.error;
          ref = resolved.value;
        }
        await this.useDriver((driver) =>
          driver.scroll({
            ...(tabId ? { tabId } : {}),
            ...(ref ? { refOrSelector: ref } : {}),
            ...(deltaX !== undefined ? { deltaX } : {}),
            ...(deltaY !== undefined ? { deltaY } : {}),
          }),
        );
        return toolOk(undefined);
      }
      case "browser_press_key": {
        const key = requireString(args, "key");
        const tabId = optionalString(args, "tabId");
        await this.useDriver((driver) => driver.pressKey(key, tabId ? { tabId } : {}));
        return toolOk(undefined);
      }
      case "browser_wait": {
        const tabId = optionalString(args, "tabId");
        const selector = optionalString(args, "selector");
        const text = optionalString(args, "text");
        const timeoutMs = optionalInt(args, "timeoutMs", 1, MAX_WAIT_MS);
        const result = await this.useDriver((driver) =>
          driver.wait({
            ...(tabId ? { tabId } : {}),
            ...(selector ? { selector } : {}),
            ...(text ? { text } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          }),
        );
        return toolOk(result);
      }
      case "browser_console_logs": {
        const tabId = optionalString(args, "tabId");
        const limit = optionalInt(args, "limit", 1, 500);
        const result = await this.useDriver((driver) => {
          if (typeof driver.consoleLogs !== "function") {
            throw new Error("console log inspection is not supported by the current browser driver");
          }
          return driver.consoleLogs({
            ...(tabId ? { tabId } : {}),
            ...(limit !== undefined ? { limit } : {}),
          });
        });
        return toolOk(result);
      }
      case "browser_network_errors": {
        const tabId = optionalString(args, "tabId");
        const limit = optionalInt(args, "limit", 1, 500);
        const result = await this.useDriver((driver) => {
          if (typeof driver.networkErrors !== "function") {
            throw new Error("network error inspection is not supported by the current browser driver");
          }
          return driver.networkErrors({
            ...(tabId ? { tabId } : {}),
            ...(limit !== undefined ? { limit } : {}),
          });
        });
        return toolOk(result);
      }
      case "browser_computed_styles": {
        const selector = requireString(args, "selector");
        const properties = optionalStringArray(args, "properties");
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver((driver) => {
          if (typeof driver.computedStyles !== "function") {
            throw new Error("computed style inspection is not supported by the current browser driver");
          }
          return driver.computedStyles(selector, properties ?? [], tabId ? { tabId } : {});
        });
        return toolOk(result);
      }
      case "browser_eval_js": {
        const expression = requireString(args, "expression");
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver((driver) =>
          driver.evalJs(expression, tabId ? { tabId } : {}),
        );
        return toolOk(result);
      }
      case "browser_run_playwright": {
        const script = requireString(args, "script");
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver((driver) => {
          if (typeof driver.runPlaywright !== "function") {
            throw new Error("Playwright script execution is not supported by the current browser driver");
          }
          return driver.runPlaywright(script, tabId ? { tabId } : {});
        });
        return toolOk(result);
      }
      case "browser_preview_verify": {
        const url = optionalString(args, "url");
        const reload = optionalBoolean(args, "reload");
        const viewports = optionalStringArray(args, "viewports") as Array<"desktop" | "mobile"> | undefined;
        const themes = optionalStringArray(args, "themes") as Array<"dark" | "light"> | undefined;
        const waitMs = optionalInt(args, "waitMs", 0, MAX_WAIT_MS);
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver((driver) => {
          if (typeof driver.previewVerify !== "function") {
            throw new Error("preview verification is not supported by the current browser driver");
          }
          return driver.previewVerify({
            ...(tabId ? { tabId } : {}),
            ...(url ? { url } : {}),
            ...(reload !== undefined ? { reload } : {}),
            ...(viewports ? { viewports } : {}),
            ...(themes ? { themes } : {}),
            ...(waitMs !== undefined ? { waitMs } : {}),
          });
        });
        return toolOk(result);
      }
      case "browser_a11y_audit": {
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver((driver) => {
          if (typeof driver.a11yAudit !== "function") {
            throw new Error("accessibility audit is not supported by the current browser driver");
          }
          return driver.a11yAudit({ ...(tabId ? { tabId } : {}) });
        });
        return toolOk(result);
      }
      case "browser_perf_metrics": {
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver((driver) => {
          if (typeof driver.perfMetrics !== "function") {
            throw new Error("performance metrics are not supported by the current browser driver");
          }
          return driver.perfMetrics({ ...(tabId ? { tabId } : {}) });
        });
        return toolOk(result);
      }
      case "browser_webmcp_list": {
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver(async (driver) => {
          if (typeof driver.webmcpList !== "function") {
            const unsupported: WebMcpListResult = { supported: false, tools: [] };
            return unsupported;
          }
          return driver.webmcpList(tabId ? { tabId } : {});
        });
        return toolOk(result);
      }
      case "browser_webmcp_call": {
        const name = requireString(args, "name");
        const rawToolArgs = args.args;
        if (
          rawToolArgs !== undefined &&
          rawToolArgs !== null &&
          (typeof rawToolArgs !== "object" || Array.isArray(rawToolArgs))
        ) {
          throw new McpInvalidParamsError('Argument "args" must be an object');
        }
        const toolArgs = (rawToolArgs ?? {}) as Record<string, unknown>;
        const tabId = optionalString(args, "tabId");
        const result = await this.useDriver(async (driver) => {
          if (typeof driver.webmcpCall !== "function") {
            const unsupported: WebMcpCallResult = {
              ok: false,
              supported: false,
              tool: name,
              error: "WebMCP is not supported by the current browser driver",
            };
            return unsupported;
          }
          return driver.webmcpCall(name, toolArgs, tabId ? { tabId } : {});
        });
        return toolOk(result);
      }
      case "browser_request_takeover": {
        const rawReason = optionalString(args, "reason");
        if (rawReason !== undefined && !TAKEOVER_REASONS.includes(rawReason as TakeoverReason)) {
          throw new McpInvalidParamsError(`Argument "reason" must be one of: ${TAKEOVER_REASONS.join(", ")}`);
        }
        const message = optionalString(args, "message");
        const tabId = optionalString(args, "tabId");
        const event = await this.useDriver((driver) =>
          driver.requestTakeover({
            ...(rawReason ? { reason: rawReason as TakeoverReason } : {}),
            ...(message ? { message } : {}),
            ...(tabId ? { tabId } : {}),
          }),
        );
        return toolOk(event);
      }
      default:
        throw new McpInvalidParamsError(`Unknown tool: ${name}`);
    }
  }

  private listTools(): { tools: readonly McpToolDefinition[] } {
    return { tools: TOOL_DEFINITIONS };
  }

  private async handleToolsCall(id: unknown, params: unknown): Promise<Record<string, unknown>> {
    if (!isPlainObject(params)) {
      return jsonRpcError(id, -32602, "tools/call params must be an object");
    }
    const name = params.name;
    if (typeof name !== "string" || !name) {
      return jsonRpcError(id, -32602, "tools/call requires a tool name");
    }
    if (!(TOOL_NAMES as readonly string[]).includes(name)) {
      return jsonRpcError(id, -32602, `Unknown tool: ${name}`);
    }
    try {
      const result = await this.callTool(name, params.arguments);
      return jsonRpcResult(id, result);
    } catch (error) {
      if (error instanceof McpInvalidParamsError) {
        return jsonRpcError(id, -32602, error.message);
      }
      const message = error instanceof Error ? error.message : String(error);
      return jsonRpcResult(id, toolError("execution_error", message));
    }
  }

  /** Handle one parsed JSON-RPC message. Returns the response or null for notifications. */
  async handleMessage(message: unknown): Promise<unknown | null> {
    if (Array.isArray(message)) {
      if (message.length === 0) return jsonRpcError(null, -32600, "Invalid Request");
      const responses = await Promise.all(message.map((entry) => this.handleSingle(entry)));
      const filtered = responses.filter((entry) => entry !== null);
      return filtered.length > 0 ? filtered : null;
    }
    return this.handleSingle(message);
  }

  private async handleSingle(message: unknown): Promise<Record<string, unknown> | null> {
    if (!isPlainObject(message)) return jsonRpcError(null, -32600, "Invalid Request");
    const hasId = Object.prototype.hasOwnProperty.call(message, "id");
    const id = hasId ? message.id : null;
    const method = message.method;
    if (typeof method !== "string" || method.length === 0) {
      return hasId ? jsonRpcError(id, -32600, "Invalid Request") : null;
    }
    if (!hasId) {
      // Notifications (initialized, cancelled, ...) never receive a response.
      return null;
    }
    const params = message.params;
    switch (method) {
      case "initialize": {
        const requestedVersion =
          isPlainObject(params) && typeof params.protocolVersion === "string" && params.protocolVersion.trim()
            ? params.protocolVersion.trim()
            : DEFAULT_PROTOCOL_VERSION;
        return jsonRpcResult(id, {
          protocolVersion: requestedVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
          instructions:
            "Web search/fetch plus isolated Chromium browser automation. Call browser_snapshot (compact: true for @eN refs) before clicking and pass returned refs (e.g. @e1 or e1) to browser_click/browser_type/browser_select.",
        });
      }
      case "notifications/initialized":
      case "initialized":
        return jsonRpcResult(id, {});
      case "ping":
        return jsonRpcResult(id, {});
      case "tools/list":
        return jsonRpcResult(id, this.listTools());
      case "tools/call":
        return this.handleToolsCall(id, params);
      default:
        return jsonRpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  /** Parse one newline-delimited JSON line and return the JSON response line (or null). */
  async handleLine(line: string): Promise<string | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return JSON.stringify(jsonRpcError(null, -32700, "Parse error"));
    }
    const response = await this.handleMessage(parsed);
    return response === null ? null : JSON.stringify(response);
  }

  /** Run the stdio transport until the input stream closes. */
  async run(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<void> {
    const rl = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const rawLine of rl) {
        const line = rawLine.trim();
        if (!line) continue;
        const response = await this.handleLine(line);
        if (response !== null) {
          output.write(`${response}\n`);
        }
      }
    } finally {
      rl.close();
      await this.close();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (!this.withDriverOverride) await this.registry.closeAll();
  }
}

export function createMcpServer(options: BrowserMcpServerOptions = {}): BrowserMcpServer {
  return new BrowserMcpServer(options);
}
