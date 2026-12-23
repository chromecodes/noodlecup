/**
 * Desktop navigation policy: single choke point for every URL loaded into a
 * native WebContentsView or handed to the OS browser. Reuses the shared
 * normalizeNavigationUrl + evaluateUrl SSRF/domain guard from
 * `@noodlecup/browser` so desktop browsing and agent browsing agree.
 */
import { evaluateUrl, normalizeNavigationUrl } from "@noodlecup/browser";
import type { BrowserPolicy } from "@noodlecup/domain";

export interface NavigationGuardResult {
  ok: boolean;
  url?: string;
  error?: string;
  code?: string;
}

/**
 * Human desktop browsing needs localhost (Vite dev server, local apps) and
 * RFC1918 dev servers to work, so loopback/private networks are opted in by
 * default. Cloud metadata endpoints and dangerous schemes stay blocked no
 * matter what; an explicit policy (deniedDomains / allowLoopback: false) wins.
 */
export function guardNavigationUrl(raw: string, policy: BrowserPolicy = {}): NavigationGuardResult {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return { ok: false, error: "Enter a URL.", code: "invalid_url" };
  if (trimmed === "about:blank") return { ok: true, url: trimmed };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, error: "URL contains invalid characters.", code: "invalid_url" };
  const normalized = normalizeNavigationUrl(trimmed);
  const decision = evaluateUrl(normalized, {
    allowLoopback: true,
    allowPrivateNetworks: true,
    ...policy,
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.reason, code: decision.code };
  }
  if (decision.url.protocol === "http:" || decision.url.protocol === "https:") {
    return { ok: true, url: decision.url.toString() };
  }
  return { ok: false, error: `Blocked URL scheme: ${decision.url.protocol}`, code: "blocked_scheme" };
}
