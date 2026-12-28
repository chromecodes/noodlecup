/**
 * Safe URL normalization for the embedded Browser panel tab (blueprint §3).
 * Pure: no DOM, no network. Delegates the actual scheme logic to the shared
 * `normalizeNavigationUrl` in `@noodlecup/domain` — the single source of
 * truth also used by the server browser service — and wraps the result in a
 * typed `{ ok, url | error }` the UI can show verbatim.
 *
 * Only `http://` and `https://` survive: bare hosts (`google.com`,
 * `localhost:3000`) get a scheme, and every other scheme (`javascript:`,
 * `data:`, `file:`, `ws:`, …) is rejected with a typed error.
 */

import { normalizeNavigationUrl } from "@noodlecup/domain";

export type NormalizedUrl = { ok: true; url: string } | { ok: false; error: string };

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * Normalize user-typed input into a safe preview URL:
 * - `http://` / `https://` pass through (scheme case-insensitive).
 * - Bare hosts like `localhost:3000` or `example.com/docs` get a scheme:
 *   `http://` for localhost/127.0.0.1/LAN IPs, `https://` otherwise.
 * - Everything else (`javascript:`, `data:`, `file:`, `ws:`, junk) is an error.
 */
export function normalizePreviewUrl(raw: string): NormalizedUrl {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, error: "Enter a URL to preview." };
  if (CONTROL_RE.test(trimmed)) return { ok: false, error: "URL contains invalid characters." };

  let parsed: URL;
  try {
    parsed = new URL(normalizeNavigationUrl(trimmed));
  } catch {
    return { ok: false, error: "That does not look like a valid URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// URLs can be previewed." };
  }
  if (!parsed.hostname) return { ok: false, error: "That does not look like a valid URL." };
  return { ok: true, url: parsed.toString() };
}

/**
 * Resolve a markdown link `href` for the in-app Browser panel tab.
 * Only `http://`, `https://`, and protocol-relative `//host` URLs qualify;
 * everything else (`mailto:`, `javascript:`, `file:`, relative paths, `#hash`,
 * empty/invalid) returns `null` so the caller leaves it alone.
 */
export function resolveInAppBrowserUrl(href: string | undefined): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  if (!/^(https?:)?\/\//i.test(trimmed)) return null;
  const candidate = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  const normalized = normalizePreviewUrl(candidate);
  return normalized.ok ? normalized.url : null;
}
