/**
 * Safe URL normalization for the embedded Browser panel tab (blueprint §3).
 * Pure: no DOM, no network. Only `http://` and `https://` survive — every
 * other scheme (`javascript:`, `data:`, `file:`, `ws:`, …) is rejected with a
 * typed error the UI can show verbatim.
 */

export type NormalizedUrl = { ok: true; url: string } | { ok: false; error: string };

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s;
/** Port-like remainder after a colon: `3000`, `8080/path`, `443#frag`, `22`. */
const PORT_LIKE_RE = /^\d+(?:[/?#].*)?$/;

/** Loopback / LAN hosts get plain `http://` (dev servers rarely have TLS). */
function isLocalHost(host: string): boolean {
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
 * Normalize user-typed input into a safe preview URL:
 * - `http://` / `https://` pass through (scheme case-insensitive).
 * - Bare hosts like `localhost:3000` or `example.com/docs` get a scheme:
 *   `http://` for localhost/127.0.0.1/LAN IPs, `https://` otherwise.
 * - Everything else (`javascript:`, `data:`, `file:`, `ws:`, junk) is an error.
 */
export function normalizePreviewUrl(raw: string): NormalizedUrl {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, error: "Enter a URL to preview." };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, error: "URL contains invalid characters." };

  const schemeMatch = SCHEME_RE.exec(trimmed);
  let candidate: string;
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    const rest = schemeMatch[2]!;
    if (scheme === "http" || scheme === "https") {
      candidate = trimmed;
    } else if (PORT_LIKE_RE.test(rest)) {
      // `localhost:3000` — the "scheme" is really a hostname with a port.
      candidate = `${isLocalHost(bareHost(trimmed)) ? "http" : "https"}://${trimmed}`;
    } else {
      return { ok: false, error: "Only http:// and https:// URLs can be previewed." };
    }
  } else {
    // No scheme at all: bare host (optionally with port/path), e.g. `example.com`.
    candidate = `${isLocalHost(bareHost(trimmed)) ? "http" : "https"}://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "That does not look like a valid URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// URLs can be previewed." };
  }
  if (!parsed.hostname) return { ok: false, error: "That does not look like a valid URL." };
  return { ok: true, url: parsed.toString() };
}
