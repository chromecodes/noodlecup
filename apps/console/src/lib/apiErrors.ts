/**
 * Pure helpers for honest, user-facing error text extracted from API failures.
 * Kept React-free so FilesTab/App/panel tabs share one message policy.
 */

/** Extract the server's own message (`{ error }`) or a fallback from any error. */
export function apiErrorMessage(error: unknown, fallback = "Something went wrong"): string {
  if (error && typeof error === "object") {
    const json = (error as { json?: unknown }).json;
    if (json && typeof json === "object") {
      const msg = (json as Record<string, unknown>).error;
      if (typeof msg === "string" && msg.trim().length > 0) return msg.trim();
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  return fallback;
}

/**
 * True only when a failed response means the *route itself* is absent (clean
 * `{ error: "not found" }` 404 from the SPA not-found handler, Fastify's
 * default "Not Found", or 501) — never for a real resource 404 such as
 * `{ error: "file not found" }` / `{ error: "project not found" }`.
 */
export function isMissingRouteFailure(status: number, json: Record<string, unknown> | null): boolean {
  if (status === 501) return true;
  if (status !== 404) return false;
  const msg = typeof json?.error === "string" ? json.error.trim().toLowerCase() : "";
  return msg.length === 0 || msg === "not found";
}
