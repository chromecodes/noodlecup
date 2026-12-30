import type { SecretStore } from "../secrets/store.js";
import {
  isAllowedHttpTarget,
  isLoopbackHttpHostname,
  redactValues,
} from "./http-request.js";

/**
 * Observability engines (observability-and-deploy-tools-blueprint §3.1):
 * honest Sentry issue lookups and OTLP/Jaeger/Tempo-style span summaries.
 * Every field maps real API data — absent values stay `null`, counts stay 0,
 * and errors are redacted of secret values. Nothing is ever fabricated.
 */

export const SENTRY_TOKEN_SECRET_REF = "observability:sentry-api-token";
export const DEFAULT_SENTRY_BASE_URL = "https://sentry.io";
export const MAX_SENTRY_ISSUES = 50;
export const MAX_OTEL_PAYLOAD_CHARS = 2_000_000;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface SentryIssue {
  id: string | null;
  shortId: string | null;
  title: string | null;
  level: string | null;
  status: string | null;
  count: string | null;
  userCount: string | null;
  firstSeen: string | null;
  lastSeen: string | null;
  permalink: string | null;
}

export interface SentryIssuesResult {
  ok: boolean;
  configured: boolean;
  issues: SentryIssue[];
  error: string | null;
  url: string | null;
}

export interface FetchSentryIssuesOptions {
  secretStore?: SecretStore | null;
  org?: string;
  project?: string;
  limit?: number;
  tokenRef?: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Sentry search filter, passed through as the `query` parameter. */
  query?: string;
  environment?: string;
  /** Injectable fetch (tests never hit the network). */
  fetchImpl?: FetchLike;
}

export interface OtelSlowSpan {
  name: string | null;
  serviceName: string | null;
  durationMs: number;
}

export interface OtelSummary {
  ok: boolean;
  spanCount: number;
  errorCount: number;
  p50Ms: number | null;
  p95Ms: number | null;
  slowestSpans: OtelSlowSpan[];
  source: "input" | "endpoint" | null;
  error: string | null;
}

export interface SummarizeOtelDataOptions {
  /** Bounded spans payload (OTLP/Jaeger-style JSON object or flat array). */
  spans?: unknown;
  /** JSON-encoded spans payload (≤ 2 MB) as an alternative to `spans`. */
  spansJson?: string;
  /** http(s) JSON endpoint (loopback unless `allowRemote`); Jaeger/Tempo style. */
  endpoint?: string;
  secretStore?: SecretStore | null;
  tokenRef?: string;
  /** Explicit header values (e.g. Tempo tenant header) instead of a token ref. */
  headers?: Record<string, string>;
  limit?: number;
  timeoutMs?: number;
  /** Explicitly allow non-loopback endpoints (still http/https validated). */
  allowRemote?: boolean;
  fetchImpl?: FetchLike;
}

// ---- Sentry ----

function clampBounded(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

/** Validate a Sentry base URL: https enforced, loopback http allowed for self-hosted testing. */
export function validateSentryBaseUrl(rawBaseUrl: string | undefined): URL {
  const raw = String(rawBaseUrl ?? "").trim() || DEFAULT_SENTRY_BASE_URL;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:") {
    if (!(parsed.protocol === "http:" && isLoopbackHttpHostname(parsed.hostname))) {
      throw new Error(`Sentry base URL must use HTTPS (got ${parsed.protocol})`);
    }
  }
  if (!parsed.pathname || parsed.pathname === "/") return parsed;
  throw new Error("Sentry base URL must not include a path");
}

function asStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/** Map one raw Sentry API issue to the honest, bounded field set. */
export function mapSentryIssue(raw: unknown): SentryIssue {
  const obj = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    id: asStringOrNull(obj.id),
    shortId: asStringOrNull(obj.shortId),
    title: asStringOrNull(obj.title),
    level: asStringOrNull(obj.level),
    status: asStringOrNull(obj.status),
    count: asStringOrNull(obj.count),
    userCount: asStringOrNull(obj.userCount),
    firstSeen: asStringOrNull(obj.firstSeen),
    lastSeen: asStringOrNull(obj.lastSeen),
    permalink: asStringOrNull(obj.permalink),
  };
}

/**
 * Fetch recent Sentry issues via the REST API. Token is resolved strictly from
 * the SecretStore ref (default `observability:sentry-api-token`); when the
 * store, ref, org, or project is missing the result is an honest
 * `{ ok:false, configured:false }` with zero HTTP traffic.
 */
export async function fetchSentryIssues(opts: FetchSentryIssuesOptions): Promise<SentryIssuesResult> {
  const org = String(opts.org ?? "").trim();
  const project = String(opts.project ?? "").trim();
  if (!org) {
    return { ok: false, configured: false, issues: [], error: "Sentry org is not configured", url: null };
  }
  const limit = clampBounded(opts.limit, 1, MAX_SENTRY_ISSUES, 10);
  const tokenRef = String(opts.tokenRef ?? "").trim() || SENTRY_TOKEN_SECRET_REF;
  if (!opts.secretStore) {
    return { ok: false, configured: false, issues: [], error: "SecretStore is not available for the Sentry token", url: null };
  }
  const token = await opts.secretStore.get(tokenRef);
  if (typeof token !== "string" || token.trim().length === 0) {
    return {
      ok: false,
      configured: false,
      issues: [],
      error: `Sentry token not configured (secret ref "${tokenRef}" is empty or missing)`,
      url: null,
    };
  }

  let base: URL;
  try {
    base = validateSentryBaseUrl(opts.baseUrl);
  } catch (err) {
    return {
      ok: false,
      configured: false,
      issues: [],
      error: err instanceof Error ? err.message : String(err),
      url: null,
    };
  }
  const path = project
    ? `/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/issues/`
    : `/api/0/organizations/${encodeURIComponent(org)}/issues/`;
  const url = new URL(path, base);
  url.searchParams.set("limit", String(limit));
  const query = String(opts.query ?? "").trim();
  if (query) url.searchParams.set("query", query);
  const environment = String(opts.environment ?? "").trim();
  if (environment) url.searchParams.set("environment", environment);

  const timeoutMs = clampBounded(opts.timeoutMs, 500, 30_000, 10_000);
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const response = await doFetch(url.toString(), {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return {
        ok: false,
        configured: true,
        issues: [],
        error: redactValues(`Sentry API returned ${response.status} for ${url.pathname}`, [token]),
        url: url.toString(),
      };
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        ok: false,
        configured: true,
        issues: [],
        error: "Sentry API returned a non-JSON body",
        url: url.toString(),
      };
    }
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        configured: true,
        issues: [],
        error: "Sentry API returned an unexpected payload (expected an issues array)",
        url: url.toString(),
      };
    }
    return {
      ok: true,
      configured: true,
      issues: parsed.slice(0, limit).map(mapSentryIssue),
      error: null,
      url: url.toString(),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      configured: true,
      issues: [],
      error: redactValues(`Sentry request failed: ${message}`, [token]),
      url: url.toString(),
    };
  }
}

// ---- OTel / traces ----

export interface NormalizedSpan {
  name: string | null;
  serviceName: string | null;
  durationMs: number | null;
  isError: boolean;
}

function isErrorSpan(span: Record<string, unknown>): boolean {
  const status = span.status;
  if (typeof status === "string") {
    if (status.toLowerCase() === "error") return true;
  } else if (typeof status === "object" && status !== null) {
    const code = (status as Record<string, unknown>).code;
    if (code === "ERROR" || code === 2 || code === "2") return true;
    if ((status as Record<string, unknown>).unset === false) {
      // OTLP JSON status {unset:false} means set; fall through to code checks above.
    }
  }
  if (typeof span.error === "boolean" && span.error) return true;
  const tags = span.tags;
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (
        typeof tag === "object" &&
        tag !== null &&
        (tag as Record<string, unknown>).key === "error" &&
        ((tag as Record<string, unknown>).value === true || (tag as Record<string, unknown>).value === "true")
      ) {
        return true;
      }
    }
  }
  const attributes = span.attributes;
  if (Array.isArray(attributes)) {
    for (const attr of attributes) {
      if (
        typeof attr === "object" &&
        attr !== null &&
        (attr as Record<string, unknown>).key === "error" &&
        (attr as Record<string, unknown>).value !== undefined &&
        (attr as Record<string, unknown>).value !== null &&
        (attr as Record<string, unknown>).value !== false
      ) {
        return true;
      }
    }
  } else if (typeof attributes === "object" && attributes !== null) {
    if ((attributes as Record<string, unknown>)["error"] === true) return true;
  }
  return false;
}

function otlpAttributesToMap(attributes: unknown): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  if (!Array.isArray(attributes)) return map;
  for (const attr of attributes) {
    if (typeof attr !== "object" || attr === null) continue;
    const key = (attr as Record<string, unknown>).key;
    const value = (attr as Record<string, unknown>).value;
    if (typeof key !== "string") continue;
    if (typeof value === "object" && value !== null) {
      const v = value as Record<string, unknown>;
      map[key] = v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue ?? null;
    } else {
      map[key] = value ?? null;
    }
  }
  return map;
}

function spanDurationMs(span: Record<string, unknown>): number | null {
  const direct = span.durationMs;
  if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) return direct;
  // Jaeger-style microseconds.
  if (typeof span.duration === "number" && Number.isFinite(span.duration) && span.duration >= 0) {
    return span.duration / 1000;
  }
  const start = span.startTimeUnixNano;
  const end = span.endTimeUnixNano;
  if (
    (typeof start === "string" || typeof start === "number") &&
    (typeof end === "string" || typeof end === "number")
  ) {
    const s = Number(start);
    const e = Number(end);
    if (Number.isFinite(s) && Number.isFinite(e) && e >= s) return (e - s) / 1_000_000;
  }
  return null;
}

function serviceNameFromSpan(span: Record<string, unknown>, fallback: string | null): string | null {
  const attrs = otlpAttributesToMap(span.attributes);
  const fromAttr = attrs["service.name"];
  if (typeof fromAttr === "string" && fromAttr) return fromAttr;
  const localRoot = span.resource;
  if (typeof localRoot === "object" && localRoot !== null) {
    const resAttrs = otlpAttributesToMap((localRoot as Record<string, unknown>).attributes);
    const fromRes = resAttrs["service.name"];
    if (typeof fromRes === "string" && fromRes) return fromRes;
  }
  return fallback;
}

/** True when an object carries at least one span marker field. */
function looksLikeSpan(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.name === "string" ||
    typeof obj.operationName === "string" ||
    obj.durationMs !== undefined ||
    obj.duration !== undefined ||
    obj.startTimeUnixNano !== undefined ||
    obj.status !== undefined ||
    obj.tags !== undefined ||
    obj.attributes !== undefined ||
    obj.processID !== undefined
  );
}

/** Normalize a single span object from any supported wire shape. */
export function normalizeSpan(
  span: Record<string, unknown>,
  fallbackServiceName: string | null = null,
): NormalizedSpan {
  return {
    name: asStringOrNull(span.name ?? span.operationName),
    serviceName: serviceNameFromSpan(span, fallbackServiceName),
    durationMs: spanDurationMs(span),
    isError: isErrorSpan(span),
  };
}

/** Walk OTLP/Jaeger/flat shapes and normalize every span found. */
export function normalizeOtelPayload(payload: unknown): NormalizedSpan[] {
  const out: NormalizedSpan[] = [];
  const visitSpan = (raw: unknown, fallbackServiceName: string | null) => {
    if (typeof raw !== "object" || raw === null) return;
    out.push(normalizeSpan(raw as Record<string, unknown>, fallbackServiceName));
  };
  const visitSpanArray = (spans: unknown, fallbackServiceName: string | null) => {
    if (!Array.isArray(spans)) return;
    for (const s of spans) visitSpan(s, fallbackServiceName);
  };
  const visitResourceSpans = (resourceSpans: unknown) => {
    if (!Array.isArray(resourceSpans)) return;
    for (const rs of resourceSpans) {
      if (typeof rs !== "object" || rs === null) continue;
      const rsObj = rs as Record<string, unknown>;
      const resource = rsObj.resource;
      let serviceName: string | null = null;
      if (typeof resource === "object" && resource !== null) {
        const attrs = otlpAttributesToMap((resource as Record<string, unknown>).attributes);
        const name = attrs["service.name"];
        if (typeof name === "string" && name) serviceName = name;
      }
      const scopeSpans = rsObj.scopeSpans ?? rsObj.instrumentationLibrarySpans;
      if (!Array.isArray(scopeSpans)) continue;
      for (const ss of scopeSpans) {
        if (typeof ss !== "object" || ss === null) continue;
        visitSpanArray((ss as Record<string, unknown>).spans, serviceName);
      }
    }
  };
  const visitJaegerTraces = (data: unknown) => {
    if (!Array.isArray(data)) return;
    for (const trace of data) {
      if (typeof trace !== "object" || trace === null) continue;
      const t = trace as Record<string, unknown>;
      const processes = t.processes;
      const processName = (processId: unknown): string | null => {
        if (typeof processes !== "object" || processes === null || typeof processId !== "string") return null;
        const proc = (processes as Record<string, unknown>)[processId];
        if (typeof proc !== "object" || proc === null) return null;
        const name = (proc as Record<string, unknown>).serviceName;
        return typeof name === "string" && name ? name : null;
      };
      if (Array.isArray(t.spans)) {
        for (const s of t.spans) {
          if (typeof s !== "object" || s === null) continue;
          const spanObj = s as Record<string, unknown>;
          visitSpan(s, processName(spanObj.processID));
        }
      }
    }
  };

  if (Array.isArray(payload)) {
    // Flat array: could be plain spans or a Jaeger `data` array of traces.
    const looksLikeTraceBatches = payload.every(
      (item) => typeof item === "object" && item !== null && "spans" in (item as Record<string, unknown>),
    );
    if (looksLikeTraceBatches && payload.length > 0) visitJaegerTraces(payload);
    else visitSpanArray(payload, null);
    return out;
  }
  if (typeof payload !== "object" || payload === null) return out;
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.resourceSpans)) {
    visitResourceSpans(obj.resourceSpans);
    return out;
  }
  if (Array.isArray(obj.data)) {
    visitJaegerTraces(obj.data);
    return out;
  }
  if (Array.isArray(obj.batches)) {
    // OTLP logs/metrics style batches — treat scope-level spans if present.
    for (const batch of obj.batches) {
      if (typeof batch !== "object" || batch === null) continue;
      const scopeSpans = (batch as Record<string, unknown>).scopeSpans;
      if (Array.isArray(scopeSpans)) {
        for (const ss of scopeSpans) {
          if (typeof ss === "object" && ss !== null) visitSpanArray((ss as Record<string, unknown>).spans, null);
        }
      }
    }
    return out;
  }
  if (looksLikeSpan(obj)) visitSpan(payload, null);
  return out;
}

/** Nearest-rank percentile over sorted finite durations (index `ceil(p·n)−1`). */
export function nearestRankPercentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

/** Pure summary over normalized spans — zero fabrication, nulls stay null. */
export function summarizeNormalizedSpans(
  spans: readonly NormalizedSpan[],
  limit = 5,
): Omit<OtelSummary, "ok" | "source" | "error"> {
  const boundedLimit = clampBounded(limit, 1, 20, 5);
  const durations = spans
    .map((s) => s.durationMs)
    .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d >= 0)
    .sort((a, b) => a - b);
  const slowest = [...spans]
    .filter((s) => s.durationMs !== null)
    .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
    .slice(0, boundedLimit)
    .map((s) => ({
      name: s.name,
      serviceName: s.serviceName,
      durationMs: s.durationMs as number,
    }));
  return {
    spanCount: spans.length,
    errorCount: spans.filter((s) => s.isError).length,
    p50Ms: nearestRankPercentile(durations, 50),
    p95Ms: nearestRankPercentile(durations, 95),
    slowestSpans: slowest,
  };
}

/**
 * Summarize spans from bounded JSON input or an allowlisted OTLP/Jaeger/
 * Tempo-compatible JSON endpoint. Loopback-only unless `allowRemote: true`.
 */
export async function summarizeOtelData(opts: SummarizeOtelDataOptions): Promise<OtelSummary> {
  let payload: unknown;
  let source: "input" | "endpoint" | null = null;

  if (opts.spans !== undefined) {
    payload = opts.spans;
    source = "input";
  } else if (typeof opts.spansJson === "string") {
    if (opts.spansJson.length > MAX_OTEL_PAYLOAD_CHARS) {
      return { ok: false, spanCount: 0, errorCount: 0, p50Ms: null, p95Ms: null, slowestSpans: [], source: null, error: `spansJson exceeds ${MAX_OTEL_PAYLOAD_CHARS} chars` };
    }
    try {
      payload = JSON.parse(opts.spansJson);
    } catch (err) {
      return {
        ok: false,
        spanCount: 0,
        errorCount: 0,
        p50Ms: null,
        p95Ms: null,
        slowestSpans: [],
        source: null,
        error: `spansJson is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    source = "input";
  } else if (typeof opts.endpoint === "string" && opts.endpoint.trim()) {
    let url: URL;
    try {
      url = isAllowedHttpTarget(opts.endpoint.trim(), opts.allowRemote === true);
    } catch (err) {
      return {
        ok: false,
        spanCount: 0,
        errorCount: 0,
        p50Ms: null,
        p95Ms: null,
        slowestSpans: [],
        source: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    const secretValues: string[] = [];
    const headers: Record<string, string> = { accept: "application/json" };
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      if (typeof v === "string") headers[k] = v;
    }
    const tokenRef = String(opts.tokenRef ?? "").trim();
    if (tokenRef) {
      if (!opts.secretStore) {
        return {
          ok: false,
          spanCount: 0,
          errorCount: 0,
          p50Ms: null,
          p95Ms: null,
          slowestSpans: [],
          source: null,
          error: "SecretStore is not available for the trace endpoint token",
        };
      }
      const token = await opts.secretStore.get(tokenRef);
      if (typeof token === "string" && token.length > 0) {
        headers.authorization = `Bearer ${token}`;
        secretValues.push(token);
      }
    }
    const timeoutMs = clampBounded(opts.timeoutMs, 500, 30_000, 10_000);
    const doFetch = opts.fetchImpl ?? fetch;
    try {
      const response = await doFetch(url.toString(), {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return {
          ok: false,
          spanCount: 0,
          errorCount: 0,
          p50Ms: null,
          p95Ms: null,
          slowestSpans: [],
          source: null,
          error: redactValues(`Trace endpoint returned ${response.status}`, secretValues),
        };
      }
      const text = await response.text();
      if (text.length > MAX_OTEL_PAYLOAD_CHARS) {
        return {
          ok: false,
          spanCount: 0,
          errorCount: 0,
          p50Ms: null,
          p95Ms: null,
          slowestSpans: [],
          source: null,
          error: `Trace endpoint payload exceeds ${MAX_OTEL_PAYLOAD_CHARS} chars`,
        };
      }
      try {
        payload = JSON.parse(text);
      } catch {
        return {
          ok: false,
          spanCount: 0,
          errorCount: 0,
          p50Ms: null,
          p95Ms: null,
          slowestSpans: [],
          source: null,
          error: "Trace endpoint returned a non-JSON body",
        };
      }
      source = "endpoint";
    } catch (err) {
      return {
        ok: false,
        spanCount: 0,
        errorCount: 0,
        p50Ms: null,
        p95Ms: null,
        slowestSpans: [],
        source: null,
        error: redactValues(`Trace request failed: ${err instanceof Error ? err.message : String(err)}`, secretValues),
      };
    }
  } else {
    return {
      ok: false,
      spanCount: 0,
      errorCount: 0,
      p50Ms: null,
      p95Ms: null,
      slowestSpans: [],
      source: null,
      error: "Provide either a bounded `spans` payload or a trace `endpoint`",
    };
  }

  const spans = normalizeOtelPayload(payload);
  const summary = summarizeNormalizedSpans(spans, opts.limit);
  if (spans.length === 0) {
    return {
      ...summary,
      ok: false,
      source,
      error: "No spans found in the payload (unrecognized shape or empty trace set)",
    };
  }
  return { ...summary, ok: true, source, error: null };
}
