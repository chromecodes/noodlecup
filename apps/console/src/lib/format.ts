import type { ProfileRecord } from "@noodlecup/domain";
import { parseQuota } from "../api.js";

/** Compact badge label showing quota percent or plan name for a profile. */
export function quotaBadge(profile: ProfileRecord): string | null {
  const q = parseQuota(profile);
  if (q) return `${q.usedPct}% used`;
  return profile.planLabel ?? null;
}

/** Short display label for sidebar harness chips. */
export function harnessShortLabel(harnessId: string): string {
  if (harnessId === "antigravity") return "agy";
  return harnessId;
}

/** Count whitespace-delimited words in a string. */
export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/** Collapse whitespace and truncate to maxLen characters with an ellipsis. */
export function previewText(text: string, maxLen = 90): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

/** Compact token count (`12.4k`, `1.2M`) or an em dash when not reported. */
export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** USD cost (`$0.04`) or an em dash when the harness does not report cost. */
export function formatCostUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `$${n.toFixed(2)}`;
}

/**
 * Concise initial thread title derived from the first message: first
 * non-blank line, whitespace collapsed, truncated with an ellipsis.
 */
export function deriveThreadTitle(text: string, maxLen = 60): string {
  const firstLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";
  const clean = firstLine.replace(/\s+/g, " ");
  if (!clean) return "New Thread";
  return clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}…` : clean;
}
