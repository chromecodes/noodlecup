import type { BrowserPolicy, PolicyErrorCode, WebFetchResult } from "../types.js";
import { evaluateUrl } from "../policy.js";
import { collapseWhitespace, extractHtmlTitle, htmlToMarkdown } from "../html.js";

export const MAX_FETCH_BYTES = 256 * 1024;
export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_FETCH_REDIRECTS = 5;

export type WebFetchErrorCode =
  | PolicyErrorCode
  | "invalid_redirect"
  | "too_many_redirects"
  | "network_error"
  | "timeout";

export class WebFetchError extends Error {
  constructor(
    public readonly code: WebFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WebFetchError";
  }
}

export interface WebFetchOptions {
  /** Maximum response bytes to read (default and hard cap: 256 KB). */
  maxBytes?: number;
  /** Request timeout in milliseconds (default 10s, capped at 60s). */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  policy?: BrowserPolicy;
  headers?: Record<string, string>;
  maxRedirects?: number;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function headerValue(res: Response, name: string): string {
  const headers = (res as unknown as { headers?: { get?: (key: string) => string | null } }).headers;
  const value = headers?.get?.(name);
  return typeof value === "string" ? value : "";
}

async function readBounded(res: Response, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const declaredLength = Number(headerValue(res, "content-length"));
  const declaredTruncated = Number.isFinite(declaredLength) && declaredLength > maxBytes;
  const body = (res as unknown as { body?: { getReader?: () => any } }).body;

  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = declaredTruncated;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBufferLike);
        if (total + chunk.length > maxBytes) {
          const remaining = maxBytes - total;
          if (remaining > 0) chunks.push(chunk.slice(0, remaining));
          total = maxBytes;
          truncated = true;
          try {
            await reader.cancel();
          } catch {
            /* best-effort cancel */
          }
          break;
        }
        chunks.push(chunk);
        total += chunk.length;
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        /* noop */
      }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return { bytes, truncated };
  }

  if (typeof (res as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer === "function") {
    const buffer = new Uint8Array(await res.arrayBuffer());
    if (buffer.length > maxBytes) {
      return { bytes: buffer.slice(0, maxBytes), truncated: true };
    }
    return { bytes: buffer, truncated: declaredTruncated };
  }

  if (typeof (res as unknown as { text?: () => Promise<string> }).text === "function") {
    const text = await res.text();
    const encoded = new TextEncoder().encode(text);
    if (encoded.length > maxBytes) {
      return { bytes: encoded.slice(0, maxBytes), truncated: true };
    }
    return { bytes: encoded, truncated: declaredTruncated };
  }

  return { bytes: new Uint8Array(), truncated: false };
}

function charsetOf(contentType: string): string {
  const match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  return match?.[1]?.trim() || "utf-8";
}

function decodeBytes(bytes: Uint8Array, contentType: string): string {
  const charset = charsetOf(contentType);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function isTextContentType(baseType: string): boolean {
  return (
    baseType.startsWith("text/") ||
    baseType === "application/json" ||
    baseType === "application/ld+json" ||
    baseType === "application/xml" ||
    baseType === "application/javascript" ||
    baseType === "application/x-javascript" ||
    baseType === "application/x-www-form-urlencoded"
  );
}

function isHtmlContentType(baseType: string): boolean {
  return baseType === "text/html" || baseType === "application/xhtml+xml";
}

function convertBody(rawText: string, rawContentType: string): { title: string; text: string } {
  const baseType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const looksLikeHtml = (!baseType || baseType === "application/octet-stream") && /^\s*(?:<!doctype html|<html\b)/i.test(rawText);
  if (isHtmlContentType(baseType) || looksLikeHtml) {
    return { title: extractHtmlTitle(rawText), text: htmlToMarkdown(rawText) };
  }
  if (isTextContentType(baseType)) {
    const text = rawText.replace(/\r\n/g, "\n").trim();
    return { title: "", text: baseType.startsWith("text/plain") ? collapseWhitespacePreserveLines(text) : text };
  }
  return { title: "", text: "" };
}

/** Collapse whitespace within lines while keeping paragraph breaks. */
function collapseWhitespacePreserveLines(text: string): string {
  return text
    .split("\n")
    .map((line) => collapseWhitespace(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function createDeadline(timeoutMs: number, external?: AbortSignal): {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  dispose: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("web fetch timeout"));
  }, timeoutMs);
  timer.unref?.();
  const onExternalAbort = () => {
    controller.abort(external?.reason ?? new Error("aborted"));
  };
  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    },
  };
}

/** Validate a URL with the SSRF/scheme policy, throwing WebFetchError. */
function assertFetchUrl(rawUrl: string, policy: BrowserPolicy): URL {
  const decision = evaluateUrl(rawUrl, policy);
  if (!decision.allowed) throw new WebFetchError(decision.code, decision.reason);
  return decision.url;
}

/**
 * Safely fetch a public web page and return clean readable text or Markdown.
 * - Only http/https URLs; loopback, private networks and cloud metadata hosts
 *   are blocked by the shared policy guard (including across redirects).
 * - Reads at most 256 KB (truncation flag reported honestly).
 * - HTTP error responses (403/404/429/5xx) are returned with their exact status;
 *   only transport/policy failures throw a typed WebFetchError.
 */
export async function webFetch(rawUrl: string, opts: WebFetchOptions = {}): Promise<WebFetchResult> {
  const policy = opts.policy ?? {};
  let currentUrl = assertFetchUrl(rawUrl, policy);

  const maxBytes =
    typeof opts.maxBytes === "number" && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
      ? Math.min(MAX_FETCH_BYTES, Math.floor(opts.maxBytes))
      : MAX_FETCH_BYTES;
  const configuredTimeout =
    typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : FETCH_TIMEOUT_MS;
  const timeoutMs = Math.min(60_000, Math.max(1, Math.floor(configuredTimeout)));
  const maxRedirects =
    typeof opts.maxRedirects === "number" && Number.isFinite(opts.maxRedirects)
      ? Math.min(10, Math.max(0, Math.floor(opts.maxRedirects)))
      : MAX_FETCH_REDIRECTS;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const deadline = createDeadline(timeoutMs, opts.signal);
  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
    "User-Agent": "NoodlecupBrowser/0.1",
    ...opts.headers,
  };

  try {
    for (let redirects = 0; ; redirects += 1) {
      let res: Response;
      try {
        res = await fetchImpl(currentUrl.toString(), {
          method: "GET",
          headers,
          redirect: "manual",
          signal: deadline.signal,
        });
      } catch {
        if (deadline.isTimedOut()) throw new WebFetchError("timeout", "Web fetch timed out");
        if (opts.signal?.aborted) throw new WebFetchError("network_error", "Web fetch aborted");
        throw new WebFetchError("network_error", "Web fetch network error");
      }

      if (REDIRECT_STATUSES.has(res.status)) {
        const location = headerValue(res, "location");
        if (location) {
          try {
            await (res as unknown as { body?: { cancel?: () => Promise<void> } }).body?.cancel?.();
          } catch {
            /* best-effort cancel */
          }
          if (redirects >= maxRedirects) {
            throw new WebFetchError("too_many_redirects", `Too many redirects (maximum ${maxRedirects})`);
          }
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, currentUrl);
          } catch {
            throw new WebFetchError("invalid_redirect", "Redirect location is not a valid URL");
          }
          currentUrl = assertFetchUrl(nextUrl.toString(), policy);
          continue;
        }
      }

      const rawContentType = headerValue(res, "content-type");
      const { bytes, truncated } = await readBounded(res, maxBytes).catch(() => {
        if (deadline.isTimedOut()) throw new WebFetchError("timeout", "Web fetch timed out");
        throw new WebFetchError("network_error", "Web fetch network error while reading body");
      });
      const rawText = decodeBytes(bytes, rawContentType);
      const converted = convertBody(rawText, rawContentType);
      return {
        url: rawUrl,
        finalUrl: currentUrl.toString(),
        status: res.status,
        contentType: rawContentType || "application/octet-stream",
        title: converted.title,
        text: converted.text,
        truncated,
      };
    }
  } finally {
    deadline.dispose();
  }
}
