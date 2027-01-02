import type { SecretStore } from "../secrets/store.js";

export const MAX_HTTP_OUTPUT_CHARS = 8_000;
export const MIN_HTTP_OUTPUT_CHARS = 200;
export const MAX_PICK_PATHS = 20;
export const MAX_PICK_PATH_LENGTH = 200;
export const DEFAULT_MAX_REDIRECTS = 5;

const FORBIDDEN_PICK_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

type PickSegment = { key: string; isArray: boolean };

function parsePickPath(rawPath: string): PickSegment[] | null {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_PICK_PATH_LENGTH) return null;
  const parts = trimmed.split(".");
  const segments: PickSegment[] = [];
  for (const part of parts) {
    if (!part) return null;
    if (part === "[]") {
      segments.push({ key: "", isArray: true });
      continue;
    }
    if (part.endsWith("[]")) {
      const key = part.slice(0, -2);
      if (!key || FORBIDDEN_PICK_KEYS.has(key)) return null;
      segments.push({ key, isArray: true });
      continue;
    }
    if (FORBIDDEN_PICK_KEYS.has(part)) return null;
    segments.push({ key: part, isArray: false });
  }
  return segments.length > 0 ? segments : null;
}

function getOwn(obj: unknown, key: string): { found: boolean; value: unknown } {
  if (FORBIDDEN_PICK_KEYS.has(key) || obj === null || typeof obj !== "object") {
    return { found: false, value: undefined };
  }
  if (Array.isArray(obj)) {
    if (!/^\d+$/.test(key)) return { found: false, value: undefined };
    const idx = Number(key);
    if (idx < 0 || idx >= obj.length) return { found: false, value: undefined };
    return { found: true, value: obj[idx] };
  }
  if (!Object.prototype.hasOwnProperty.call(obj, key)) return { found: false, value: undefined };
  return { found: true, value: (obj as Record<string, unknown>)[key] };
}

function assignPickedSegment(
  target: Record<string, unknown> | unknown[],
  source: unknown,
  segments: readonly PickSegment[],
  index: number,
): void {
  const seg = segments[index]!;
  const isLast = index === segments.length - 1;

  if (seg.isArray && seg.key === "") {
    if (!Array.isArray(source) || !Array.isArray(target)) return;
    for (let i = 0; i < source.length; i++) {
      if (isLast) {
        target[i] = source[i];
      } else {
        const nextSeg = segments[index + 1]!;
        const existing = target[i];
        const container: Record<string, unknown> | unknown[] =
          nextSeg.isArray && nextSeg.key === ""
            ? (Array.isArray(existing) ? existing : [])
            : (existing !== null && typeof existing === "object" && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {});
        target[i] = container;
        assignPickedSegment(container, source[i], segments, index + 1);
      }
    }
    return;
  }

  if (Array.isArray(target)) return;
  const looked = getOwn(source, seg.key);
  if (!looked.found) return;

  if (seg.isArray) {
    if (!Array.isArray(looked.value)) return;
    const existingArr = target[seg.key];
    const destArr: unknown[] = Array.isArray(existingArr) ? existingArr : [];
    for (let i = 0; i < looked.value.length; i++) {
      const elem = looked.value[i];
      if (isLast) {
        destArr[i] = elem;
      } else if (elem !== null && typeof elem === "object") {
        const nextSeg = segments[index + 1]!;
        const existingElem = destArr[i];
        const container: Record<string, unknown> | unknown[] =
          nextSeg.isArray && nextSeg.key === ""
            ? (Array.isArray(existingElem) ? existingElem : [])
            : (existingElem !== null && typeof existingElem === "object" && !Array.isArray(existingElem)
                ? (existingElem as Record<string, unknown>)
                : {});
        assignPickedSegment(container, elem, segments, index + 1);
        destArr[i] = container;
      }
    }
    target[seg.key] = destArr;
    return;
  }

  if (isLast) {
    target[seg.key] = looked.value;
    return;
  }

  if (looked.value === null || typeof looked.value !== "object") return;
  const nextSeg = segments[index + 1]!;
  const existing = target[seg.key];
  const container: Record<string, unknown> | unknown[] =
    nextSeg.isArray && nextSeg.key === ""
      ? (Array.isArray(existing) ? existing : [])
      : (existing !== null && typeof existing === "object" && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {});
  assignPickedSegment(container, looked.value, segments, index + 1);
  if (Array.isArray(container) ? container.length > 0 : Object.keys(container).length > 0) {
    target[seg.key] = container;
  }
}

/**
 * Pure JSON field projection supporting dot paths (`tag_name`, `author.login`,
 * `nested.0.id`) and `[]` array mapping (`assets[].name`). Guards against
 * prototype-pollution keys and omits missing keys honestly.
 */
export function pickJsonFields(value: unknown, paths: readonly string[]): unknown {
  const parsedPaths: PickSegment[][] = [];
  for (const raw of paths) {
    if (typeof raw !== "string") continue;
    if (parsedPaths.length >= MAX_PICK_PATHS) break;
    const parsed = parsePickPath(raw);
    if (parsed) parsedPaths.push(parsed);
  }
  if (parsedPaths.length === 0) return value;

  const rootIsArrayPick = parsedPaths[0]![0]!.isArray && parsedPaths[0]![0]!.key === "";
  const root: Record<string, unknown> | unknown[] = rootIsArrayPick && Array.isArray(value) ? [] : {};
  for (const segments of parsedPaths) {
    assignPickedSegment(root, value, segments, 0);
  }
  return root;
}

export const REDACTED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "proxy-authorization",
  "x-api-key",
]);

export function isSensitiveHeaderName(name: string): boolean {
  return REDACTED_HEADERS.has(String(name ?? "").trim().toLowerCase());
}

/** True for an http(s) URL that points at loopback only. */
export function isLoopbackHttpHostname(hostname: string): boolean {
  const h = String(hostname ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "0:0:0:0:0:0:0:1";
}

/** Validate a URL for safe outgoing requests (loopback unless allowRemote). */
export function isAllowedHttpTarget(rawUrl: string, allowRemote = false): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  if (!allowRemote && !isLoopbackHttpHostname(parsed.hostname)) {
    throw new Error(`http_request defaults to loopback URLs (got ${parsed.hostname})`);
  }
  return parsed;
}

/**
 * URL validator for explicit `allowedOrigins`: the target must be http(s)
 * and its exact origin must appear in the caller-provided allowlist.
 */
export function isAllowedHttpTargetWithOrigins(rawUrl: string, allowedOrigins: readonly string[]): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  const normalized: string[] = [];
  for (const rawOrigin of allowedOrigins) {
    const value = String(rawOrigin ?? "").trim();
    if (!value) continue;
    let origin: string;
    try {
      const parsedOrigin = new URL(value);
      if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") continue;
      origin = parsedOrigin.origin.toLowerCase();
    } catch {
      continue;
    }
    normalized.push(origin);
  }
  if (normalized.length === 0) throw new Error("allowedOrigins must contain at least one valid http(s) origin");
  if (!normalized.includes(parsed.origin.toLowerCase())) {
    throw new Error(`URL origin ${parsed.origin} is not in allowedOrigins`);
  }
  return parsed;
}

/** Replace every non-empty secret value occurrence with `[redacted]`. */
export function redactValues(text: string, values: readonly string[]): string {
  let out = text;
  for (const value of values) {
    if (value.length > 0) out = out.split(value).join("[redacted]");
  }
  return out;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function originKey(url: URL): string {
  return url.origin.toLowerCase();
}

export interface SafeHttpRequestInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  /** Header values resolved from SecretStore by key `headerName -> secretRef`. */
  headerSecretRefs?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  secretStore?: SecretStore;
  allowedOrigins?: readonly string[];
  /** Explicitly allow non-loopback targets (still subject to allowedOrigins). */
  allowRemote?: boolean;
  maxOutputChars?: number;
  maxRedirects?: number;
  /** Optional JSON field paths to project (dot paths and `[]` array mapping). */
  pick?: readonly string[];
}

export interface SafeHttpRequestResult {
  status: number;
  ok: boolean;
  latencyMs: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  url: string;
  picked?: boolean;
  pickError?: string;
}

function validateTarget(
  rawUrl: string,
  allowedOrigins: readonly string[] | undefined,
  allowRemote: boolean,
): URL {
  return allowedOrigins !== undefined
    ? isAllowedHttpTargetWithOrigins(rawUrl, allowedOrigins)
    : isAllowedHttpTarget(rawUrl, allowRemote);
}

/**
 * Bounded HTTP request with SSRF/redirect validation, SecretStore header
 * injection, sensitive response-header redaction, and secret-value redaction
 * across headers and body. Redirects are followed manually (max 5 hops), each
 * Location re-validated; sensitive headers are stripped on cross-origin hops.
 */
export async function executeSafeHttpRequest(input: SafeHttpRequestInput): Promise<SafeHttpRequestResult> {
  const methodRaw = String(input.method ?? "GET").trim().toUpperCase() || "GET";
  if (!/^[A-Z]+$/.test(methodRaw) || methodRaw.length > 16) {
    throw new Error("invalid HTTP method");
  }
  let method = methodRaw;
  const timeoutMs = Math.min(60_000, Math.max(100, Math.floor(input.timeoutMs ?? 10_000)));
  const maxOutputChars = input.maxOutputChars !== undefined && Number.isFinite(input.maxOutputChars)
    ? Math.min(MAX_HTTP_OUTPUT_CHARS, Math.max(MIN_HTTP_OUTPUT_CHARS, Math.floor(input.maxOutputChars)))
    : MAX_HTTP_OUTPUT_CHARS;
  const maxRedirects = Math.min(10, Math.max(0, Math.floor(input.maxRedirects ?? DEFAULT_MAX_REDIRECTS)));

  const baseHeaders: Record<string, string> = {};
  if (input.headers) {
    for (const [k, v] of Object.entries(input.headers)) {
      if (typeof v === "string") baseHeaders[k] = v;
    }
  }

  const secretValues: string[] = [];
  const secretHeaderNames = new Set<string>();
  if (input.headerSecretRefs) {
    for (const [rawName, rawRef] of Object.entries(input.headerSecretRefs)) {
      const headerName = rawName.trim();
      const ref = typeof rawRef === "string" ? rawRef.trim() : "";
      if (!headerName || !ref) continue;
      if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
        throw new Error(`Invalid header name in headerSecretRefs: ${headerName}`);
      }
      if (!input.secretStore) {
        throw new Error("SecretStore is not available for headerSecretRefs");
      }
      const value = await input.secretStore.get(ref);
      if (typeof value !== "string" || value.length === 0) {
        throw new Error(`Secret not found for header ${headerName}`);
      }
      baseHeaders[headerName] = value;
      secretHeaderNames.add(headerName.toLowerCase());
      secretValues.push(value);
    }
  }

  const start = Date.now();
  let currentUrl = validateTarget(input.url, input.allowedOrigins, input.allowRemote === true);
  let headers: Record<string, string> = { ...baseHeaders };
  let redirects = 0;
  let response: Response;

  for (;;) {
    const body = method !== "GET" && method !== "HEAD" ? input.body : undefined;
    response = await fetch(currentUrl.toString(), {
      method,
      headers,
      redirect: "manual",
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const location = response.headers.get("location");
    if (!isRedirectStatus(response.status) || !location) break;
    if (redirects >= maxRedirects) {
      throw new Error(`Too many redirects (max ${maxRedirects})`);
    }
    await response.body?.cancel().catch(() => undefined);
    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new Error("Invalid redirect location");
    }
    nextUrl = validateTarget(nextUrl.toString(), input.allowedOrigins, input.allowRemote === true);
    if (originKey(nextUrl) !== originKey(currentUrl)) {
      const nextHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) {
        const lower = k.toLowerCase();
        if (isSensitiveHeaderName(lower) || secretHeaderNames.has(lower)) continue;
        nextHeaders[k] = v;
      }
      headers = nextHeaders;
    }
    if (response.status === 303 && method !== "GET" && method !== "HEAD") method = "GET";
    currentUrl = nextUrl;
    redirects += 1;
  }

  const safeHeaders: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    safeHeaders[k] = isSensitiveHeaderName(k) ? "[redacted]" : redactValues(v, secretValues);
  });
  const rawText = await response.text();
  const pickPaths = Array.isArray(input.pick)
    ? input.pick.filter((p): p is string => typeof p === "string" && p.trim().length > 0).slice(0, MAX_PICK_PATHS)
    : [];
  if (pickPaths.length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      const projected = pickJsonFields(parsed, pickPaths);
      const compact = JSON.stringify(projected) ?? "null";
      const redactedText = redactValues(compact, secretValues);
      const truncated = redactedText.length > maxOutputChars;
      return {
        status: response.status,
        ok: response.ok,
        latencyMs: Date.now() - start,
        headers: safeHeaders,
        body: truncated ? redactedText.slice(0, maxOutputChars) : redactedText,
        truncated,
        url: currentUrl.toString(),
        picked: true,
      };
    } catch {
      const redactedText = redactValues(rawText, secretValues);
      const truncated = redactedText.length > maxOutputChars;
      return {
        status: response.status,
        ok: response.ok,
        latencyMs: Date.now() - start,
        headers: safeHeaders,
        body: truncated ? redactedText.slice(0, maxOutputChars) : redactedText,
        truncated,
        url: currentUrl.toString(),
        picked: false,
        pickError: "response body is not valid JSON",
      };
    }
  }
  const redactedText = redactValues(rawText, secretValues);
  const truncated = redactedText.length > maxOutputChars;
  return {
    status: response.status,
    ok: response.ok,
    latencyMs: Date.now() - start,
    headers: safeHeaders,
    body: truncated ? redactedText.slice(0, maxOutputChars) : redactedText,
    truncated,
    url: currentUrl.toString(),
  };
}
