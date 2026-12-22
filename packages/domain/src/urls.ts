/**
 * Shared navigation-URL normalization — the single source of truth used by
 * both the server browser service (and `@noodlecup/browser` policy) and the
 * console URL bar. Pure: no DOM, no network, never throws.
 *
 * Rules (bugfix: bare URLs like `google.com` used to fail with 400):
 * - Surrounding whitespace is trimmed.
 * - `http://` / `https://` pass through untouched (scheme case-insensitive).
 * - Bare loopback hosts (`localhost`, `localhost:3000`, `127.0.0.1:4317`,
 *   `[::1]:8080`, LAN/ULA ranges) get `http://` — dev servers rarely have TLS.
 * - Any other bare domain/path (`google.com`, `github.com/foo`,
 *   `example.com:8080/x`) gets `https://`.
 * - Explicit non-http schemes (`javascript:`, `file:`, `data:`, `chrome:`,
 *   `about:`, `mailto:`, `ws:`, …) are returned UNTOUCHED so policy
 *   evaluation rejects them with `blocked_scheme` — never silently upgraded.
 */

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s;
/** Port-like remainder after a colon: `3000`, `8080/path`, `443#frag`, `22`. */
const PORT_LIKE_RE = /^\d+(?:[/?#].*)?$/;
/** Control characters make any URL invalid; pass through for the evaluator. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** True for loopback, link-local, RFC1918 and IPv6 ULA hosts. */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^fe80:/i.test(h) || /^f[cd][0-9a-f]{2}:/i.test(h)) return true; // link-local / ULA IPv6
  return false;
}

/** Hostname portion of a bare `host[:port][/path]` string (no scheme involved). */
function bareHost(hostWithPort: string): string {
  const first = hostWithPort.split(/[/?#]/, 1)[0] ?? hostWithPort;
  // IPv6 literals keep their colons: [::1]:3000 → [::1]
  if (first.startsWith("[")) {
    const end = first.indexOf("]");
    return end >= 0 ? first.slice(0, end + 1) : first;
  }
  const colon = first.lastIndexOf(":");
  return colon >= 0 ? first.slice(0, colon) : first;
}

/**
 * Normalize user-typed navigation input into a policy-checkable URL string.
 * Never throws and never fabricates safety: dangerous schemes survive
 * verbatim so `evaluateUrl` can reject them with `blocked_scheme`.
 */
export function normalizeNavigationUrl(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0) return trimmed;
  if (CONTROL_RE.test(trimmed)) return trimmed; // evaluator rejects invalid chars

  const schemeMatch = SCHEME_RE.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    const rest = schemeMatch[2]!;
    if (scheme === "http" || scheme === "https") return trimmed;
    // `localhost:3000` / `example.com:8080/path` — a host:port pair whose
    // "scheme" token is really a hostname. Only host-like tokens qualify;
    // `javascript:123` stays untouched (blocked_scheme).
    const hostToken = schemeMatch[1]!;
    const hostLike = hostToken.includes(".") || hostToken.toLowerCase() === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostToken);
    if (hostLike && PORT_LIKE_RE.test(rest)) {
      return `${isLocalHost(hostToken) ? "http" : "https"}://${trimmed}`;
    }
    // Explicit schemes pass through unchanged for policy evaluation.
    return trimmed;
  }

  // No scheme at all: bare host (optionally with port/path), e.g. `google.com`.
  return `${isLocalHost(bareHost(trimmed)) ? "http" : "https"}://${trimmed}`;
}
