import { gzipSync } from "node:zlib";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, resolve, extname } from "node:path";
import {
  isAllowedHttpTarget,
  isAllowedHttpTargetWithOrigins,
} from "./http-request.js";

/**
 * Bounded HTTP benchmark for loopback (or explicitly allowlisted) URLs
 * (priority-dev-tools blueprint D2). Reuses the exact SSRF/allowlist
 * validation from `http-request.ts` — an unvalidated non-loopback target is
 * rejected before any request is sent. All numbers are honest measurements:
 * `null` latency stats mean zero requests completed, never a fake zero.
 */

export const PERF_SMOKE_REQUESTS_MIN = 1;
export const PERF_SMOKE_REQUESTS_MAX = 50;
export const PERF_SMOKE_CONCURRENCY_MIN = 1;
export const PERF_SMOKE_CONCURRENCY_MAX = 10;
export const PERF_SMOKE_TIMEOUT_MIN_MS = 500;
export const PERF_SMOKE_TIMEOUT_MAX_MS = 15_000;

export interface PerfSmokeOptions {
  url: string;
  /** Total request count (1..50, default 10). */
  requests?: number;
  /** Parallel workers (1..10, default 2). */
  concurrency?: number;
  /** Per-request timeout (500..15000 ms, default 5000). */
  timeoutMs?: number;
  /** GET (default) or HEAD. */
  method?: "GET" | "HEAD";
  /** Explicit origin allowlist — takes precedence over loopback-only mode. */
  allowedOrigins?: readonly string[];
  /** Allow non-loopback targets when no allowedOrigins is given (default false). */
  allowRemote?: boolean;
}

export interface PerfSmokeResult {
  url: string;
  method: string;
  requested: number;
  completed: number;
  failed: number;
  /** `failed / requested` in [0,1]; honest even at 0 requests. */
  errorRate: number;
  minMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  avgMs: number | null;
  /** HTTP status → count; failures count under key `"error"`. */
  statusCounts: Record<string, number>;
  /** All completed latencies in ms (≤50 values), ascending not guaranteed. */
  latenciesMs: number[];
  /** First distinct failure messages, capped at 10. */
  errors: string[];
  durationMs: number;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

function roundNullable(v: number | null): number | null {
  return v === null ? null : round(v);
}

/** Nearest-rank percentile of an ascending-sorted copy; `null` when empty. */
export function nearestRankPercentile(sortedAsc: number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1);
  return sortedAsc[Math.min(sortedAsc.length - 1, idx)]!;
}

export function validatePerfSmokeTarget(opts: PerfSmokeOptions): URL {
  return opts.allowedOrigins !== undefined
    ? isAllowedHttpTargetWithOrigins(opts.url, opts.allowedOrigins)
    : isAllowedHttpTarget(opts.url, opts.allowRemote === true);
}

/**
 * Run a bounded, concurrency-limited HTTP benchmark. Redirects are NOT
 * followed (`redirect: "manual"`) so every measured status is the first-hop
 * response; each request is individually timed with an abort timeout.
 */
export async function runPerfSmoke(opts: PerfSmokeOptions): Promise<PerfSmokeResult> {
  const started = Date.now();
  const target = validatePerfSmokeTarget(opts);
  const requested = clampInt(opts.requests, PERF_SMOKE_REQUESTS_MIN, PERF_SMOKE_REQUESTS_MAX, 10);
  const concurrency = clampInt(opts.concurrency, PERF_SMOKE_CONCURRENCY_MIN, PERF_SMOKE_CONCURRENCY_MAX, 2);
  const timeoutMs = clampInt(opts.timeoutMs, PERF_SMOKE_TIMEOUT_MIN_MS, PERF_SMOKE_TIMEOUT_MAX_MS, 5_000);
  const method = opts.method === "HEAD" ? "HEAD" : "GET";

  const latencies: number[] = [];
  const statusCounts: Record<string, number> = {};
  const errorSet = new Set<string>();
  let failed = 0;

  /** Latency stats describe COMPLETED HTTP responses only — transport
   *  failures count under `"error"` and never inflate the percentiles. */
  const record = (key: string, latencyMs: number) => {
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
    latencies.push(latencyMs);
  };

  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= requested) return;
      const requestStart = performance.now();
      try {
        const res = await fetch(target.toString(), {
          method,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        // Drain/close the body promptly so sockets do not pile up.
        await res.body?.cancel().catch(() => undefined);
        const latencyMs = Math.max(0, performance.now() - requestStart);
        if (!res.ok) failed += 1;
        record(String(res.status), latencyMs);
      } catch (err) {
        failed += 1;
        statusCounts.error = (statusCounts.error ?? 0) + 1;
        if (errorSet.size < 10) {
          errorSet.add(err instanceof Error ? err.message.slice(0, 300) : String(err));
        }
      }
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, requested) }, () => worker());
  await Promise.all(workers);

  const sorted = [...latencies].sort((a, b) => a - b);
  const completed = requested - failed;
  return {
    url: target.toString(),
    method,
    requested,
    completed,
    failed,
    errorRate: requested > 0 ? round(failed / requested) : 0,
    minMs: sorted.length > 0 ? round(sorted[0]!) : null,
    p50Ms: roundNullable(nearestRankPercentile(sorted, 50)),
    p95Ms: roundNullable(nearestRankPercentile(sorted, 95)),
    maxMs: sorted.length > 0 ? round(sorted[sorted.length - 1]!) : null,
    avgMs:
      latencies.length > 0
        ? round(latencies.reduce((sum, v) => sum + v, 0) / latencies.length)
        : null,
    statusCounts,
    latenciesMs: sorted.map(round),
    errors: [...errorSet],
    durationMs: Math.max(0, Date.now() - started),
  };
}

// ---- Bundle-size measurement ----

export const BUNDLE_MAX_ENTRIES_DEFAULT = 5_000;
export const BUNDLE_MAX_FILE_BYTES_DEFAULT = 20 * 1024 * 1024;
export const BUNDLE_MAX_TOTAL_BYTES_DEFAULT = 256 * 1024 * 1024;

export interface BundleSizeOptions {
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  /** Previous snapshot JSON (as produced by this function) to diff against. */
  baselinePath?: string;
}

export interface BundleFileEntry {
  /** Path relative to the measured dir (forward slashes). */
  path: string;
  bytes: number;
  /** Real `gzipSync` (level 6) byte size; `null` when the file exceeded `maxFileBytes`. */
  gzipBytes: number | null;
}

export interface BundleExtensionBucket {
  extension: string;
  files: number;
  bytes: number;
  gzipBytes: number;
}

export interface BundleSizeSnapshot {
  dir: string;
  fileCount: number;
  totalBytes: number;
  totalGzipBytes: number;
  byExtension: BundleExtensionBucket[];
  files: BundleFileEntry[];
  /** True when the traversal hit the entry or total-bytes bound. */
  truncated: boolean;
  /** Files excluded from gzip because they exceeded `maxFileBytes`. */
  gzipSkippedCount: number;
  measuredAt: number;
}

export interface BundleSizeDelta {
  extension: string;
  previousBytes: number | null;
  currentBytes: number;
  deltaBytes: number | null;
  /** Percent change vs previous; `null` when the extension is new. */
  deltaPct: number | null;
}

export interface BundleSizeResult extends BundleSizeSnapshot {
  baseline: { path: string; measuredAt: number } | null;
  deltas: BundleSizeDelta[];
  totalDelta: BundleSizeDelta | null;
}

function extensionOf(name: string): string {
  const ext = extname(name).toLowerCase();
  return ext.length > 0 ? ext : "(no extension)";
}

/**
 * Bounded recursive traversal of a built directory: real raw bytes plus real
 * `zlib.gzipSync` (level 6) bytes per file, aggregated per extension and in
 * total. Symlinks are never followed (files only via lstat); entry count and
 * total bytes are hard-bounded with an honest `truncated` flag.
 */
export function measureBundleSizes(dir: string, opts: BundleSizeOptions = {}): BundleSizeResult {
  const root = resolve(dir);
  if (!existsSync(root)) throw new Error(`Directory not found: ${root}`);
  const maxEntries = clampInt(opts.maxEntries, 1, 100_000, BUNDLE_MAX_ENTRIES_DEFAULT);
  const maxFileBytes = clampInt(opts.maxFileBytes, 1, 1024 * 1024 * 1024, BUNDLE_MAX_FILE_BYTES_DEFAULT);
  const maxTotalBytes = clampInt(opts.maxTotalBytes, 1, Number.MAX_SAFE_INTEGER, BUNDLE_MAX_TOTAL_BYTES_DEFAULT);

  const files: BundleFileEntry[] = [];
  const byExt = new Map<string, BundleExtensionBucket>();
  let totalBytes = 0;
  let totalGzipBytes = 0;
  let gzipSkippedCount = 0;
  let truncated = false;

  const walk = (current: string, relative: string): void => {
    if (truncated) return;
    let entries: string[];
    try {
      entries = readdirSync(current, { withFileTypes: true }).map((e) => e.name);
    } catch {
      return; // unreadable dir — skipped honestly (not an error for the sweep)
    }
    for (const name of entries) {
      if (truncated) return;
      const rel = relative ? `${relative}/${name}` : name;
      const full = join(current, name);
      let info;
      try {
        info = statSync(full, { throwIfNoEntry: false });
      } catch {
        continue;
      }
      if (!info) continue;
      if (info.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!info.isFile()) continue; // symlinks/others never followed
      if (files.length >= maxEntries || totalBytes + info.size > maxTotalBytes) {
        truncated = true;
        return;
      }
      let gzipBytes: number | null = null;
      if (info.size <= maxFileBytes) {
        try {
          gzipBytes = gzipSync(readFileSync(full), { level: 6 }).length;
        } catch {
          gzipBytes = null; // unreadable file — raw bytes still counted
        }
      } else {
        gzipSkippedCount += 1;
      }
      const entry: BundleFileEntry = { path: rel, bytes: info.size, gzipBytes };
      files.push(entry);
      totalBytes += info.size;
      if (gzipBytes !== null) totalGzipBytes += gzipBytes;
      const ext = extensionOf(name);
      const bucket = byExt.get(ext) ?? { extension: ext, files: 0, bytes: 0, gzipBytes: 0 };
      bucket.files += 1;
      bucket.bytes += info.size;
      if (gzipBytes !== null) bucket.gzipBytes += gzipBytes;
      byExt.set(ext, bucket);
    }
  };
  walk(root, "");

  const byExtension = [...byExt.values()].sort(
    (a, b) => b.bytes - a.bytes || a.extension.localeCompare(b.extension),
  );

  const result: BundleSizeResult = {
    dir: root,
    fileCount: files.length,
    totalBytes,
    totalGzipBytes,
    byExtension,
    files,
    truncated,
    gzipSkippedCount,
    measuredAt: Date.now(),
    baseline: null,
    deltas: [],
    totalDelta: null,
  };

  if (opts.baselinePath) {
    const baseline = readBundleBaseline(opts.baselinePath);
    if (baseline) {
      result.baseline = { path: resolve(opts.baselinePath), measuredAt: baseline.measuredAt };
      result.deltas = computeBundleDeltas(baseline, byExtension);
      result.totalDelta = result.deltas.find((d) => d.extension === "(total)") ?? null;
    }
  }
  return result;
}

function readBundleBaseline(path: string): {
  measuredAt: number;
  totalBytes: number;
  byExtension: BundleExtensionBucket[];
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const rec = parsed as Record<string, unknown>;
  if (typeof rec.totalBytes !== "number" || !Array.isArray(rec.byExtension)) return null;
  const byExtension: BundleExtensionBucket[] = [];
  for (const raw of rec.byExtension) {
    if (typeof raw !== "object" || raw === null) continue;
    const b = raw as Record<string, unknown>;
    if (typeof b.extension !== "string" || typeof b.bytes !== "number") continue;
    byExtension.push({
      extension: b.extension,
      files: typeof b.files === "number" ? b.files : 0,
      bytes: b.bytes,
      gzipBytes: typeof b.gzipBytes === "number" ? b.gzipBytes : 0,
    });
  }
  return {
    measuredAt: typeof rec.measuredAt === "number" ? rec.measuredAt : 0,
    totalBytes: rec.totalBytes,
    byExtension,
  };
}

function computeBundleDeltas(
  baseline: { totalBytes: number; byExtension: BundleExtensionBucket[] },
  current: BundleExtensionBucket[],
): BundleSizeDelta[] {
  const roundPct = (v: number): number => Math.round(v * 100) / 100;
  const deltaFor = (extension: string, currentBytes: number, previousBytes: number | null): BundleSizeDelta => ({
    extension,
    previousBytes,
    currentBytes,
    deltaBytes: previousBytes === null ? null : currentBytes - previousBytes,
    deltaPct:
      previousBytes === null || previousBytes === 0
        ? currentBytes > 0
          ? null
          : 0
        : roundPct(((currentBytes - previousBytes) / previousBytes) * 100),
  });
  const prevMap = new Map(baseline.byExtension.map((b) => [b.extension, b.bytes]));
  const deltas: BundleSizeDelta[] = current.map((b) => deltaFor(b.extension, b.bytes, prevMap.get(b.extension) ?? null));
  for (const [ext, bytes] of prevMap) {
    if (!current.some((b) => b.extension === ext)) deltas.push(deltaFor(ext, 0, bytes));
  }
  deltas.sort((a, b) => a.extension.localeCompare(b.extension));
  deltas.unshift(deltaFor("(total)", current.reduce((s, b) => s + b.bytes, 0), baseline.totalBytes));
  return deltas;
}
