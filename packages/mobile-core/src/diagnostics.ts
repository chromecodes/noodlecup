/**
 * Redacted diagnostics formatter. Strips tokens, keys, and pairing secrets
 * from any text/value before it is shown or copied. Pure, DOM-free.
 * Email masking reuses the shipped `maskSensitiveText` discipline.
 */
import { maskSensitiveText } from "./quota.js";

const SENSITIVE_KEY_RE = /(token|secret|paircode|pair-code|privatekey|private-key|apikey|api-key|authorization|password|credential|hostpub|host-pub)/i;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(pairCode=)[^&\s"']+/gi, "$1<redacted>"],
  [/(hostPub=)[^&\s"']+/gi, "$1<redacted>"],
  [/(sas=)[^&\s"']+/gi, "$1<redacted>"],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1<redacted>"],
  [/(authorization\s*[:=]\s*)[^\s"']+/gi, "$1<redacted>"],
  [/(token\s*[:=]\s*)[^\s"']+/gi, "$1<redacted>"],
  [/"(?:pairCode|hostPub|sas|token|secret|privateKey|apiKey)"\s*:\s*"[^"]*"/gi, '"<redacted-key>":"<redacted>"'],
  [/noodlecup-mobile:\/\/pair\?[^\s"']+/gi, "noodlecup-mobile://pair?<redacted>"],
];

/** Redact secrets from free text; emails masked via shipped discipline. */
export function redactSecrets(text: string): string {
  let out = maskSensitiveText(text, true);
  for (const [re, repl] of SECRET_PATTERNS) out = out.replace(re, repl);
  return out;
}

/** Recursively redact sensitive keys in a plain value (depth-capped). */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "<truncated>";
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "<redacted>" : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Format a diagnostics record as copyable `key: value` lines (already redacted). */
export function formatRedactedDiagnostics(input: Record<string, unknown>): string {
  const redacted = redactValue(input) as Record<string, unknown>;
  return Object.entries(redacted)
    .map(([k, v]) => {
      const rendered = v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
      return `${k}: ${rendered}`;
    })
    .join("\n");
}
