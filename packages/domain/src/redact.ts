/** Replacement marker used for every masked secret value. */
export const REDACTED = "[REDACTED]";

/**
 * Keys whose values must never appear in logs, audit metadata, or error
 * payloads. Case-insensitive substring match (covers `client_secret`,
 * `access_token`, `refresh_token`, `apiKey`, `api-key`, `private_key`, etc.).
 */
export const SENSITIVE_KEY_RE =
  /secret|token|password|passwd|api[_-]?key|authorization|cookie|dsn|private[_-]?key|client_secret|access_token|refresh_token/i;

const DSN_CREDENTIAL_RE = /([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)[^@\s/]+@/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{2,}/gi;
const SECRET_PREFIX_RES: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{4,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{4,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{4,}/g,
];

/** Mask common token prefixes and credential-bearing DSNs inside a string. */
export function redactSecrets(input: string): string {
  if (typeof input !== "string" || input.length === 0) return input;
  let out = input.replace(DSN_CREDENTIAL_RE, "$1***@");
  out = out.replace(BEARER_RE, (match) => {
    const space = match.indexOf(" ");
    const scheme = space > 0 ? match.slice(0, space) : "Bearer";
    return `${scheme} ${REDACTED}`;
  });
  for (const re of SECRET_PREFIX_RES) {
    out = out.replace(re, REDACTED);
  }
  return out;
}

function redactValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSecrets(value);
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (depth > 12) return REDACTED;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, seen, depth + 1));
    }
    if (value instanceof Error) {
      return {
        name: value.name,
        message: redactSecrets(value.message).slice(0, 500),
      };
    }
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactValue(val, seen, depth + 1);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Recursively redact an object/array: sensitive keys are masked completely,
 * string values have token prefixes/Bearer/DSN credentials masked. Does not
 * mutate the input.
 */
export function redactObject<T>(value: T): T {
  return redactValue(value, new WeakSet<object>(), 0) as T;
}

export interface RedactedError {
  name: string;
  message: string;
}

/** Serialize an error with secrets/DSNs masked and bounded length. */
export function redactError(err: unknown): RedactedError {
  const name = err instanceof Error && err.name ? err.name : "Error";
  const raw = err instanceof Error ? err.message : String(err ?? "unknown error");
  return { name, message: redactSecrets(raw).slice(0, 500) };
}
