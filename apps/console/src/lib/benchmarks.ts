import type { BenchmarkModelRecord, BenchmarkSourceId } from "@noodlecup/domain";

// ---- Benchmarks console helpers (docs/benchmark-module-blueprint.md §3.4) ----
// Pure, React-free filter/sort/format helpers for the leaderboard table.
// Honest formatters: absent metrics always render as `—` (never 0, never fake).

export type BenchmarkSortKey =
  | "name"
  | "creator"
  | "intelligenceIndex"
  | "codingIndex"
  | "agenticIndex"
  | "outputTokensPerSec"
  | "ttftSeconds"
  | "inputPricePer1m"
  | "outputPricePer1m"
  | "contextWindow";

export type BenchmarkSortDir = "asc" | "desc";

export interface BenchmarkTableFilters {
  query?: string;
  source?: BenchmarkSourceId | "all";
  creator?: string | "all";
  /** Model ids matched to a user profile (from domain recommendations) — when set, `matchedOnly` filters to these. */
  matchedModelIds?: ReadonlySet<string> | null;
  matchedOnly?: boolean;
}

/** Case-insensitive substring filter across name / id / slug / creator. */
export function filterBenchmarkModels(
  models: readonly BenchmarkModelRecord[],
  filters: BenchmarkTableFilters,
): BenchmarkModelRecord[] {
  const query = (filters.query ?? "").trim().toLowerCase();
  return models.filter((m) => {
    if (filters.source && filters.source !== "all" && m.source !== filters.source) return false;
    if (filters.creator && filters.creator !== "all" && (m.creator ?? "") !== filters.creator) return false;
    if (filters.matchedOnly) {
      if (!filters.matchedModelIds?.has(m.id)) return false;
    }
    if (query !== "") {
      const haystack = `${m.name} ${m.id} ${m.slug} ${m.creator ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

/**
 * Sort by a metric key; `null` metrics always sort last regardless of
 * direction (an absent measurement is never "best" or "worst").
 */
export function sortBenchmarkModels(
  models: readonly BenchmarkModelRecord[],
  key: BenchmarkSortKey,
  dir: BenchmarkSortDir = "desc",
): BenchmarkModelRecord[] {
  const sorted = [...models].sort((a, b) => {
    if (key === "name") return compareStrings(a.name, b.name, dir === "asc" ? 1 : -1);
    if (key === "creator") return compareStrings(a.creator ?? "", b.creator ?? "", dir === "asc" ? 1 : -1);
    const av = a[key];
    const bv = b[key];
    if (av === null && bv === null) return a.id.localeCompare(b.id);
    if (av === null) return 1; // nulls last
    if (bv === null) return -1;
    return dir === "asc" ? av - bv : bv - av;
  });
  return sorted;
}

function compareStrings(a: string, b: string, sign: number): number {
  const cmp = a.localeCompare(b);
  return cmp === 0 ? 0 : cmp * sign;
}

/** Distinct non-null creators, sorted, for the creator filter. */
export function benchmarkCreators(models: readonly BenchmarkModelRecord[]): string[] {
  const set = new Set<string>();
  for (const m of models) if (m.creator) set.add(m.creator);
  return [...set].sort((a, b) => a.localeCompare(b));
}

// ---- Honest formatters: null → `—` ----

const EM_DASH = "—";

export function formatBenchmarkNumber(value: number | null, fractionDigits = 1): string {
  if (value === null || !Number.isFinite(value)) return EM_DASH;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: fractionDigits }).format(value);
}

export function formatBenchmarkUsdPer1m(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return EM_DASH;
  if (value === 0) return "Free";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value)}`;
}

/** Token counts as compact humans read them: 128K, 1M, 2.5M. */
export function formatBenchmarkTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return EM_DASH;
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: millions >= 10 ? 0 : 1 }).format(millions)}M`;
  }
  if (value >= 1_000) return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value / 1_000)}K`;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

export function formatBenchmarkSeconds(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return EM_DASH;
  if (value >= 60) return `${formatBenchmarkNumber(value / 60, 1)}m`;
  return `${formatBenchmarkNumber(value, 2)}s`;
}

export function formatBenchmarkDate(iso: string | null): string {
  if (iso === null || iso.trim() === "") return EM_DASH;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return EM_DASH;
  return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric" }).format(date);
}

export const BENCHMARK_SOURCE_LABELS: Record<BenchmarkSourceId, string> = {
  artificial_analysis: "Artificial Analysis",
  openrouter: "OpenRouter",
};

export function benchmarkSourceLabel(source: BenchmarkSourceId): string {
  return BENCHMARK_SOURCE_LABELS[source];
}

/** Relative "x min ago" freshness label for a fetchedAt timestamp. */
export function formatBenchmarkAge(fetchedAt: number | null, nowMs: number): string {
  if (fetchedAt === null || !Number.isFinite(fetchedAt)) return EM_DASH;
  const seconds = Math.max(0, Math.round((nowMs - fetchedAt) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}
