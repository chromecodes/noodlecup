import {
  REDACTED,
  SENSITIVE_KEY_RE,
  redactError,
  redactObject,
  redactSecrets,
  type RedactedError,
} from "@noodlecup/domain";

export {
  REDACTED,
  SENSITIVE_KEY_RE,
  redactError,
  redactObject,
  redactSecrets,
  type RedactedError,
};

export interface SafeErrorPayload {
  statusCode: number;
  error: string;
}

function normalizeStatus(err: unknown, statusCode?: number): number {
  const raw =
    statusCode !== undefined
      ? statusCode
      : (err as { statusCode?: unknown } | null | undefined)?.statusCode;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 400 && raw <= 599) return raw;
  return 500;
}

/**
 * Safe Fastify error payload: 5xx responses always use a generic message; 4xx
 * responses keep a redacted message. Raw errors/DSNs never reach the client.
 */
export function safeErrorResponse(err: unknown, statusCode?: number): SafeErrorPayload {
  const code = normalizeStatus(err, statusCode);
  if (code >= 500) return { statusCode: code, error: "internal server error" };
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof (err as { message?: unknown } | null)?.message === "string"
          ? String((err as { message: string }).message)
          : "request failed";
  const message = redactSecrets(raw.trim() || "request failed").slice(0, 500);
  return { statusCode: code, error: message };
}
