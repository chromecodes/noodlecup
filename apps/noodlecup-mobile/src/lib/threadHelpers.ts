import type { PermissionMode } from "@noodlecup/domain";

/** Maximum base64 payload size accepted for attachment uploads over E2EE relay. */
export const MAX_RELAY_ATTACHMENT_BASE64_BYTES = 120 * 1024;

export const RELAY_TOO_LARGE_MESSAGE = "Too large for E2EE relay frame";

export interface ThreadContextInfo {
  profileId: string;
  harnessSessionId: string | null;
  usedTokens: number | null;
  limitTokens: number | null;
  usedPct: number | null;
  estimated: boolean;
  lastCompactedAt: number | null;
  capabilities: {
    manualCompaction: boolean;
    contextUsage: boolean;
    fork: boolean;
    editMessage: boolean;
  };
}

export interface PendingAttachmentDraft {
  localId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataBase64: string;
  previewUrl?: string;
}

export const PERMISSION_MODE_OPTIONS: ReadonlyArray<{
  value: PermissionMode;
  label: string;
  hint: string;
}> = [
  { value: "prompt", label: "Prompt", hint: "Ask before running risky actions." },
  { value: "auto", label: "Auto", hint: "Approve actions automatically on this thread." },
];

export const EFFORT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "Default" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
];

/** Honest token count formatting: `null` stays `"—"`; estimates prefixed `~`. */
export function formatTokenCount(n: number | null | undefined, estimated = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  let formatted: string;
  if (abs >= 1_000_000) {
    formatted = `${(n / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  } else if (abs >= 1_000) {
    formatted = `${(n / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  } else {
    formatted = String(Math.round(n));
  }
  return estimated ? `~${formatted}` : formatted;
}

/** Honest USD cost formatting: `null` stays `"—"`. */
export function formatCostUsd(cost: number | null | undefined): string {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return "—";
  if (cost === 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

/** Honest byte formatting. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Validate base64 length against the 120 KiB relay cap. */
export function checkRelayAttachmentSize(base64Payload: string): { ok: true } | { ok: false; message: string } {
  const byteLen = base64Payload.length;
  if (byteLen > MAX_RELAY_ATTACHMENT_BASE64_BYTES) {
    return {
      ok: false,
      message: `${RELAY_TOO_LARGE_MESSAGE} (${formatBytes(byteLen)} > ${formatBytes(MAX_RELAY_ATTACHMENT_BASE64_BYTES)} base64 cap).`,
    };
  }
  return { ok: true };
}

/** True when an error represents HTTP 413 payload/frame too large over the E2EE relay. */
export function isRelayTooLargeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if ("status" in err && (err as { status?: unknown }).status === 413) return true;
  if ("message" in err && typeof (err as { message?: unknown }).message === "string") {
    return /\b413\b|too large|frame_too_large/i.test((err as { message: string }).message);
  }
  return false;
}

/** Compact context meter pill label (`null` stays `"—"`, estimates prefixed `~`). */
export function formatContextPillLabel(ctx: ThreadContextInfo | null): string {
  if (!ctx) return "—";
  const prefix = ctx.estimated ? "~" : "";
  if (ctx.usedPct !== null && Number.isFinite(ctx.usedPct)) {
    return `${prefix}${Math.round(Math.max(0, Math.min(999, ctx.usedPct)))}%`;
  }
  if (ctx.usedTokens !== null && Number.isFinite(ctx.usedTokens)) {
    return formatTokenCount(ctx.usedTokens, ctx.estimated);
  }
  return "—";
}

/** Semantic CSS tone variable for context window pressure. */
export function contextToneVar(usedPct: number | null | undefined): string {
  if (usedPct === null || usedPct === undefined || !Number.isFinite(usedPct)) return "var(--muted-foreground)";
  if (usedPct >= 90) return "var(--destructive)";
  if (usedPct >= 75) return "var(--warning)";
  return "var(--primary)";
}

export type CalloutKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

const CALLOUT_REGEX = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:\r?\n|$)/i;

/** Detect a GFM admonition marker at the start of a blockquote string. */
export function parseCalloutHeader(text: string): { kind: CalloutKind; body: string } | null {
  const m = CALLOUT_REGEX.exec(text);
  if (!m) return null;
  return {
    kind: m[1]!.toUpperCase() as CalloutKind,
    body: text.slice(m[0].length),
  };
}

/** Reject unsafe URL schemes for clickable links in markdown or browser bar. */
export function normalizeSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Map a PermissionMode value to a concise user-facing label. */
export function formatPermissionMode(mode: string | null | undefined): string {
  const match = PERMISSION_MODE_OPTIONS.find((o) => o.value === mode);
  return match ? match.label : "Prompt";
}

/** Format a short unix timestamp into HH:MM or MM/DD HH:MM. */
export function formatShortTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}
