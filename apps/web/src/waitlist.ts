/**
 * Landing-page waitlist submission (priority-dev-tools blueprint D4).
 *
 * Pure, DOM-free helper plus a fetch seam so tests run without a browser.
 * Outcomes are honest: `persisted: true` only when the server actually
 * accepted the signup — network failures, rate limits, and server errors all
 * report `persisted: false` with a machine-readable reason. No localStorage
 * fallback: a signup that did not reach the database is never reported as
 * saved.
 */

export interface WaitlistSubmitOptions {
  /** Injectable fetch (tests); defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** POST target; defaults to the Noodlecup waitlist route. */
  endpoint?: string;
}

export type WaitlistSubmitResult =
  | { ok: true; email: string; persisted: true; duplicate: boolean }
  | {
      ok: false;
      email: string;
      persisted: false;
      reason: "rate_limited" | "server_error" | "network_error";
      message: string;
    };

/** Normalize an email for submission; `null` when clearly invalid. */
export function normalizeWaitlistEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

/**
 * POST the email to `{ email }` on the waitlist endpoint and classify the
 * outcome honestly. Duplicate detection trusts only the server's response
 * body (`duplicate: true` on 2xx) — never a local cache.
 */
export async function submitWaitlistEmail(
  email: string,
  opts: WaitlistSubmitOptions = {},
): Promise<WaitlistSubmitResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const endpoint = opts.endpoint ?? "/api/waitlist";
  try {
    const res = await doFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = await res.json();
      if (typeof parsed === "object" && parsed !== null) body = parsed as Record<string, unknown>;
    } catch {
      /* non-JSON body — classify by status alone */
    }
    if (res.status === 200 || res.status === 201) {
      return {
        ok: true,
        email,
        persisted: true,
        duplicate: body.duplicate === true,
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        email,
        persisted: false,
        reason: "rate_limited",
        message: "Too many signups from this network — please try again in a minute.",
      };
    }
    return {
      ok: false,
      email,
      persisted: false,
      reason: "server_error",
      message:
        typeof body.error === "string" && body.error
          ? `The server rejected the signup: ${body.error}.`
          : `The server could not save the signup (HTTP ${res.status}).`,
    };
  } catch {
    return {
      ok: false,
      email,
      persisted: false,
      reason: "network_error",
      message: "Could not reach the server — check your connection and try again.",
    };
  }
}
