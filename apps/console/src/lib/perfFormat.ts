/**
 * Honest formatters for performance & resource numbers (Phase T9 plan §2.5).
 *
 * Every formatter takes `null | undefined` and returns the em dash `"—"`:
 * unreported latencies, sizes, CPU values, and Web Vitals NEVER become fake
 * zeros. Byte formatting here is nullable and reaches TB (host RAM); it is
 * deliberately separate from `attachments.ts` `formatBytes` (attachment-sized,
 * non-nullable, MB-capped).
 */

import type { ProcessSummary, WebVitalsSummary } from "./phaseT9Types.js";

/** Em dash for anything unreported. */
const DASH = "—";

function finiteNonNegative(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Latency: `<1 ms`, `42 ms`, `1.5 s`, `2m 5s`. Null/invalid → `"—"`.
 */
export function formatLatencyMs(ms: number | null | undefined): string {
  if (!finiteNonNegative(ms)) return DASH;
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/**
 * Memory/transfer bytes with binary units up to TB. Null/invalid → `"—"`.
 */
export function formatMemoryBytes(bytes: number | null | undefined): string {
  if (!finiteNonNegative(bytes)) return DASH;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb.toFixed(1)} GB`;
  return `${(gb / 1024).toFixed(1)} TB`;
}

/** Compact `used / host` pair for the process pill (`1.2 GB / 16.0 GB`). */
export function formatRssVsHost(
  totalRssBytes: number | null | undefined,
  hostTotalMemBytes: number | null | undefined,
): string {
  return `${formatMemoryBytes(totalRssBytes)} / ${formatMemoryBytes(hostTotalMemBytes)}`;
}

/** Active process count (`4 running`, `1 running`, `0 running`); null → `"—"`. */
export function formatActiveCount(activeCount: number | null | undefined): string {
  if (!finiteNonNegative(activeCount)) return DASH;
  return `${activeCount} running`;
}

/**
 * The compact monitor pill line: `4 running · 1.2 GB / 16.0 GB`.
 * A null summary (endpoint unavailable) degrades to `"—"`, never zeros.
 */
export function formatProcessLoadLine(summary: ProcessSummary | null | undefined): string {
  if (!summary) return DASH;
  const count = formatActiveCount(summary.activeCount);
  const load = formatRssVsHost(summary.totalRssBytes, summary.hostTotalMemBytes);
  return `${count} · ${load}`;
}

/** CPU percent (`12.3%`, `0%`); null/invalid → `"—"`. */
export function formatCpuPct(pct: number | null | undefined): string {
  if (!finiteNonNegative(pct)) return DASH;
  return `${pct.toFixed(1)}%`;
}

/**
 * Uptime from a start epoch: `just started`, `5m`, `2h 13m`, `3d 4h`.
 * Null/invalid/future → `"—"`.
 */
export function formatUptime(startedAtMs: number | null | undefined, now: number = Date.now()): string {
  if (!finiteNonNegative(startedAtMs)) return DASH;
  const delta = now - startedAtMs;
  if (delta < 0) return DASH; // clock skew or future timestamp — honest dash
  if (delta < 60_000) return "just started";
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0 ? `${days}d ${restHours}h` : `${days}d`;
}

/** Nullable Web Vitals number → string via the given formatter (null-safe). */
export function formatWebVital(
  value: number | null | undefined,
  format: (v: number) => string,
): string {
  if (!finiteNonNegative(value)) return DASH;
  return format(value);
}

/** CLS is unitless (0–1 scale): `0.02`; null → `"—"`. */
export function formatCls(cls: number | null | undefined): string {
  if (!finiteNonNegative(cls)) return DASH;
  return cls.toFixed(2);
}

/**
 * Safely parse a `test_runs.summaryJson` blob into the Web Vitals subset for
 * `kind: "perf"` runs. Missing/malformed fields stay `null` — never guessed.
 */
export function parseWebVitals(summaryJson: string | null | undefined): WebVitalsSummary | null {
  if (!summaryJson) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(summaryJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const num = (key: string): number | null => {
    const value = record[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const vitals: WebVitalsSummary = {
    ttfbMs: num("ttfbMs"),
    domContentLoadedMs: num("domContentLoadedMs"),
    loadMs: num("loadMs"),
    lcpMs: num("lcpMs"),
    cls: num("cls"),
    resourceCount: num("resourceCount"),
    transferBytes: num("transferBytes"),
  };
  // All-null blob → nothing honest to show.
  const hasAny = Object.values(vitals).some((v) => v !== null);
  return hasAny ? vitals : null;
}

/**
 * Format a response body for the API tab: pretty-printed when valid JSON,
 * verbatim otherwise; bounded to `maxChars` with an honest truncation note.
 */
export function formatJsonBody(text: string | null | undefined, maxChars = 20_000): string {
  if (text === null || text === undefined || text.length === 0) return DASH;
  let out = text;
  try {
    out = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    /* not JSON — render verbatim */
  }
  if (out.length <= maxChars) return out;
  return `${out.slice(0, maxChars)}\n… truncated (${out.length.toLocaleString()} chars total)`;
}