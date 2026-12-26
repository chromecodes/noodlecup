import type {
  ActionRisk,
  BrowserPolicy,
  ConfirmationReason,
  PolicyDecision,
  PolicyErrorCode,
  TakeoverReason,
  ToolAssessment,
} from "./types.js";

// Single source of truth for bare-URL normalization lives in the shared
// domain package (zero-dependency); re-exported here so server + driver code
// can import it from `@noodlecup/browser` too.
export { isLocalHost, normalizeNavigationUrl } from "@noodlecup/domain";

export class BrowserPolicyError extends Error {
  constructor(
    public readonly code: PolicyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BrowserPolicyError";
  }
}

/** Always blocked regardless of loopback/private network opt-ins. */
const ALWAYS_BLOCKED_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
  "169.254.169.254",
  "169.254.170.2",
  "fd00:ec2::254",
  "100.100.100.200",
]);

const TOOL_RISKS: Readonly<Record<string, ActionRisk>> = {
  web_search: "read",
  web_fetch: "read",
  browser_tabs_list: "read",
  browser_open: "read",
  browser_navigate: "read",
  browser_close: "interact",
  browser_snapshot: "read",
  browser_screenshot: "read",
  browser_preview_verify: "read",
  browser_a11y_audit: "read",
  browser_perf_metrics: "read",
  browser_read_markdown: "read",
  browser_extract_table: "read",
  browser_click: "interact",
  browser_click_at: "interact",
  browser_type: "interact",
  browser_type_text: "interact",
  browser_select: "interact",
  browser_scroll: "read",
  browser_wheel_at: "interact",
  browser_press_key: "interact",
  browser_wait: "read",
  browser_console_logs: "read",
  browser_network_errors: "read",
  browser_computed_styles: "read",
  browser_eval_js: "eval",
  browser_run_playwright: "eval",
  browser_webmcp_list: "read",
  browser_webmcp_call: "interact",
  browser_request_takeover: "read",
};

export const TOOL_RISK_TABLE: Readonly<Record<string, ActionRisk>> = Object.freeze({ ...TOOL_RISKS });

/** Risk tier for an MCP tool name. Unknown tools get the most restrictive tier. */
export function classifyToolRisk(toolName: string): ActionRisk {
  return TOOL_RISKS[toolName] ?? "eval";
}

/** Normalize a hostname or URL host: lower-case, strip brackets and trailing dot. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function parseIpv6Raw(host: string): number[] | null {
  if (!host.includes(":")) return null;
  let input = host;
  // Embedded IPv4 tail (e.g. ::ffff:127.0.0.1).
  const lastColon = input.lastIndexOf(":");
  const tail = input.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const groups = side.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  let groups: number[] | null;
  if (halves.length === 2) {
    const left = parseSide(halves[0]!);
    const right = parseSide(halves[1]!);
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    groups = parseSide(input);
  }
  if (!groups || groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const g of groups) {
    bytes.push((g >> 8) & 0xff, g & 0xff);
  }
  return bytes;
}

function isIpv4Address(host: string): boolean {
  return parseIpv4(host) !== null;
}

function isIpLiteral(host: string): boolean {
  const h = normalizeHost(host);
  return isIpv4Address(h) || parseIpv6Raw(h) !== null;
}

export function isIpAddress(host: string): boolean {
  return isIpLiteral(host);
}

type HostClass =
  | { kind: "public" }
  | { kind: "loopback"; label: string }
  | { kind: "private"; label: string }
  | { kind: "always"; label: string };

function classifyIpv4(bytes: number[]): HostClass {
  const [a, b] = bytes as [number, number, number, number];
  if (a === 169 && b === 254) return { kind: "always", label: "link-local / cloud metadata address" };
  if (bytes.every((n) => n === 0)) return { kind: "always", label: "unspecified address" };
  if (a >= 224) return { kind: "always", label: "multicast/reserved address" };
  if (a === 127) return { kind: "loopback", label: "loopback address" };
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return { kind: "private", label: "private network address" };
  }
  if (a === 100 && b >= 64 && b <= 127) return { kind: "private", label: "carrier-grade NAT address" };
  return { kind: "public" };
}

function classifyIpv6(bytes: number[]): HostClass {
  const allZero = bytes.every((n) => n === 0);
  if (allZero) return { kind: "always", label: "unspecified address" };
  // IPv4-mapped ::ffff:a.b.c.d
  if (bytes.slice(0, 10).every((n) => n === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return classifyIpv4(bytes.slice(12));
  }
  const isLoopback = bytes.slice(0, 15).every((n) => n === 0) && bytes[15] === 1;
  if (isLoopback) return { kind: "loopback", label: "IPv6 loopback address" };
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return { kind: "always", label: "IPv6 link-local address" };
  if (bytes[0] === 0xff) return { kind: "always", label: "IPv6 multicast address" };
  if ((bytes[0]! & 0xfe) === 0xfc) return { kind: "private", label: "IPv6 unique-local address" };
  return { kind: "public" };
}

function classifyHostname(host: string): HostClass {
  const h = normalizeHost(host);
  if (!h) return { kind: "always", label: "empty hostname" };
  if (ALWAYS_BLOCKED_HOSTNAMES.has(h)) return { kind: "always", label: "cloud metadata endpoint" };
  if (h === "localhost" || h.endsWith(".localhost")) return { kind: "loopback", label: "localhost" };
  const v4 = parseIpv4(h);
  if (v4) return classifyIpv4(v4);
  const v6 = parseIpv6Raw(h);
  if (v6) return classifyIpv6(v6);
  return { kind: "public" };
}

/**
 * SSRF guard for a host or resolved IP address. Domain allow/deny is checked
 * separately by evaluateUrl so DNS answers can reuse this without failing an
 * allowlist that only names hostnames.
 */
export function evaluateHostSecurity(host: string, policy: BrowserPolicy = {}): PolicyDecision | { allowed: true; url?: undefined } {
  const h = normalizeHost(host);
  if (!h) return { allowed: false, code: "invalid_url", reason: "URL has no hostname" };
  if (ALWAYS_BLOCKED_HOSTNAMES.has(h)) {
    return { allowed: false, code: "blocked_ssrf", reason: `Blocked host: ${h} (cloud metadata endpoint is always blocked)` };
  }
  const cls = classifyHostname(h);
  if (cls.kind === "always") {
    return { allowed: false, code: "blocked_ssrf", reason: `Blocked host: ${h} (${cls.label})` };
  }
  if (cls.kind === "loopback" && !policy.allowLoopback) {
    return { allowed: false, code: "blocked_loopback", reason: `Blocked loopback host: ${h} (enable allowLoopback to permit local dev servers)` };
  }
  if (cls.kind === "private" && !policy.allowPrivateNetworks) {
    return { allowed: false, code: "blocked_private", reason: `Blocked private network host: ${h} (enable allowPrivateNetworks to permit)` };
  }
  return { allowed: true };
}

/** True when a host matches a domain pattern (exact or subdomain; "*." and leading "." accepted). */
export function matchDomain(host: string, pattern: string): boolean {
  const h = normalizeHost(host);
  let p = normalizeHost(pattern);
  if (!h || !p) return false;
  if (p === "*" || p === ".*") return true;
  if (p.startsWith("*.")) p = p.slice(2);
  else if (p.startsWith(".")) p = p.slice(1);
  if (!p) return false;
  return h === p || h.endsWith(`.${p}`);
}

export function isDomainAllowed(host: string, policy: BrowserPolicy = {}): boolean {
  const denied = policy.deniedDomains ?? [];
  if (denied.some((pattern) => matchDomain(host, pattern))) return false;
  const allowed = policy.allowedDomains ?? [];
  if (allowed.length === 0) return true;
  return allowed.some((pattern) => matchDomain(host, pattern));
}

/** Validate scheme + domain + SSRF for a raw URL. Never throws. */
export function evaluateUrl(rawUrl: string, policy: BrowserPolicy = {}): PolicyDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, code: "invalid_url", reason: "Invalid URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      allowed: false,
      code: "blocked_scheme",
      reason: `Blocked URL scheme: ${parsed.protocol.replace(/:$/, "")}`,
    };
  }
  if (!parsed.hostname) {
    return { allowed: false, code: "invalid_url", reason: "URL has no hostname" };
  }
  const hostCheck = evaluateHostSecurity(parsed.hostname, policy);
  if (!hostCheck.allowed && "code" in hostCheck) return hostCheck;
  if (!isDomainAllowed(parsed.hostname, policy)) {
    return {
      allowed: false,
      code: "blocked_domain",
      reason: `Domain is not allowed by policy: ${normalizeHost(parsed.hostname)}`,
    };
  }
  return { allowed: true, url: parsed };
}

/** Assert a URL is allowed, returning the parsed URL or throwing BrowserPolicyError. */
export function assertUrlAllowed(rawUrl: string, policy: BrowserPolicy = {}): URL {
  const decision = evaluateUrl(rawUrl, policy);
  if (!decision.allowed) throw new BrowserPolicyError(decision.code, decision.reason);
  return decision.url;
}

const PAYMENT_RE = /\b(pay|payment|purchase|checkout|buy now|buy|place order|subscribe|billing|credit card|card number|donate)\b/i;
const DELETE_RE = /\b(delete|remove|destroy|purge|wipe|deactivate|close account|erase|clear all|archive)\b/i;
const AUTH_RE = /\b(sign in|sign-in|log in|login|register|sign up|create account|reset password|forgot password|change password|verify|verification code|2fa|two-factor|one-time code|otp|authenticate)\b/i;

export interface InteractionText {
  tool?: string;
  ref?: string;
  selector?: string;
  text?: string;
  value?: string;
  url?: string;
  label?: string;
  key?: string;
  submit?: boolean;
}

/** Heuristic check: payment / destructive delete / auth-submit actions need confirmation. */
export function assessInteraction(input: InteractionText): { confirmRequired: boolean; reasons: ConfirmationReason[] } {
  const parts = [
    input.tool,
    input.ref,
    input.selector,
    input.text,
    input.value,
    input.url,
    input.label,
    input.key,
  ]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .map((v) => v.replace(/[_./-]+/g, " "));
  if (input.submit) parts.push("submit");
  const haystack = parts.join(" ");
  const reasons: ConfirmationReason[] = [];
  if (PAYMENT_RE.test(haystack)) reasons.push("payment");
  if (DELETE_RE.test(haystack)) reasons.push("delete");
  if (AUTH_RE.test(haystack) || (input.tool === "browser_type" && input.submit === true && /password|passcode|otp|token/i.test(haystack))) {
    reasons.push("auth_submit");
  }
  return { confirmRequired: reasons.length > 0, reasons };
}

/**
 * Combined policy decision for an MCP tool call: risk tier, URL guard,
 * interactive permission_mode rules and high-impact confirmation heuristics.
 */
export function assessToolCall(
  toolName: string,
  args: Record<string, unknown> = {},
  policy: BrowserPolicy = {},
): ToolAssessment {
  const risk = classifyToolRisk(toolName);
  const mode = policy.permissionMode ?? "auto";
  const base = { risk, confirmRequired: false, requiresConfirmation: false, reasons: [] as ConfirmationReason[] };

  const rawUrl = typeof args.url === "string" ? args.url : undefined;
  if (rawUrl !== undefined) {
    const decision = evaluateUrl(rawUrl, policy);
    if (!decision.allowed) {
      return {
        ...base,
        allowed: false,
        error: "blocked_url",
        code: decision.code,
        message: decision.reason,
      };
    }
  }

  if (risk === "eval") {
    if (mode === "full" || policy.allowEvalJs === true) {
      return { ...base, allowed: true };
    }
    return {
      ...base,
      allowed: false,
      error: "eval_requires_permission",
      message: `${toolName} is gated: enable script execution for this project or use full permission mode`,
    };
  }

  if (risk === "interact") {
    const confirmation = assessInteraction({
      tool: toolName,
      ref: typeof args.ref === "string" ? args.ref : undefined,
      selector: typeof args.selector === "string" ? args.selector : undefined,
      text: typeof args.text === "string" ? args.text : undefined,
      value: typeof args.value === "string" ? args.value : undefined,
      url: rawUrl,
      label: typeof args.label === "string" ? args.label : undefined,
      key: typeof args.key === "string" ? args.key : undefined,
      submit: args.submit === true,
    });
    const requiresConfirmation = mode === "prompt";
    return {
      ...base,
      allowed: true,
      confirmRequired: confirmation.confirmRequired,
      requiresConfirmation,
      reasons: confirmation.reasons,
    };
  }

  return { ...base, allowed: true };
}

/** Detect common login / CAPTCHA / 2FA gates for human takeover requests. */
export function detectTakeoverGate(input: { url?: string; title?: string; text?: string }): TakeoverReason | null {
  const haystack = [input.url, input.title, input.text].filter(Boolean).join("\n").toLowerCase();
  if (!haystack) return null;
  if (/captcha|cf-challenge|challenge-platform|hcaptcha|recaptcha|turnstile|are you a robot|verify you are human/i.test(haystack)) {
    return "captcha";
  }
  if (/two-factor|2fa|one-time code|verification code|enter the code|authenticator/i.test(haystack)) return "2fa";
  if (/sign in|log in|login|create account|forgot password|password/i.test(haystack)) return "login";
  return null;
}
