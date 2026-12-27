import { existsSync } from "node:fs";
import { basename } from "node:path";
import type {
  UsageBucket,
  UsageHeatmapCell,
  UsageHeatmapRow,
  UsageLocalScanInfo,
  UsageModelRow,
  UsageProviderRow,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
  UsageThreadRow,
} from "@noodlecup/domain";
import {
  DAY_MS,
  buildBucketTemplates,
  localDateKey,
  localDayLabel,
  localDayStartMs,
  localHour,
  localWeekday,
} from "@noodlecup/db";
import { discoverAntigravityTranscripts, parseAntigravityTranscriptFile } from "./antigravity-parser.js";
import { defaultSessionImportRoots } from "./importer.js";
import { loadOpencodeSession, scanOpencode } from "./opencode-parser.js";
import { discoverPiSessionFiles, parsePiSessionFile } from "./pi-parser.js";
import { importKey, type ImportSource, type SessionImportRoots } from "./types.js";

/**
 * Strictly read-only, in-memory cached aggregator for local harness usage
 * (docs/fix-usage-data-visibility-blueprint.md §3).
 *
 * PRIVACY & HONESTY INVARIANTS:
 * - Zero writes to external harness stores (Pi, OpenCode, Antigravity).
 * - Zero SQL here — OpenCode DB is read exclusively through `@noodlecup/db`.
 * - Zero message bodies, thinking text, or tool outputs retained in memory;
 *   only numeric token/cost/timestamp/model/source aggregates are cached.
 * - Missing cost/token fields remain `null` (never fabricated — Antigravity
 *   always keeps `costUsd: null`).
 * - Imported sessions (`import:<source>:<externalId>`) are deduplicated when
 *   merged into `source=all` so nothing is ever double-counted.
 */

export interface LocalUsageEvent {
  at: number;
  inputTokens: number | null;
  outputTokens: number | null;
  /**
   * Real reasoning/cache tokens reported by the harness (Pi/OpenCode).
   * Optional for backwards compatibility; Antigravity never reports them
   * (honest `null`), and the scanner always sets them explicitly.
   */
  reasoningTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  costUsd: number | null;
  model: string | null;
}

export interface LocalUsageSession {
  source: ImportSource;
  externalId: string;
  /** Safe display label (never raw user/assistant message text). */
  title: string;
  model: string | null;
  updatedAt: number | null;
  events: LocalUsageEvent[];
}

export interface LocalUsageScanResult {
  sessions: LocalUsageSession[];
  info: Omit<UsageLocalScanInfo, "dedupedImported">;
}

export const LOCAL_USAGE_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  scannedAt: number;
  result: LocalUsageScanResult;
}

const scanCache = new Map<string, CacheEntry>();

const SOURCE_LABELS: Record<ImportSource, string> = {
  pi: "Pi (local)",
  opencode: "OpenCode (local)",
  antigravity: "Antigravity (local)",
  bb: "BB (local)",
  t3: "T3 Code (local)",
};

function finiteNonNeg(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function totalOf(input: number | null, output: number | null): number | null {
  return input === null && output === null ? null : (input ?? 0) + (output ?? 0);
}

function addNullable(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

function safeCwdLabel(source: ImportSource, id: string, cwd: string | null): string {
  const short = id.slice(0, 8);
  if (cwd && cwd.trim().length > 0) {
    const base = basename(cwd.replace(/\/+$/, ""));
    if (base && base !== "/" && base !== ".") return `${base} (${short})`;
  }
  const name = source === "pi" ? "Pi" : source === "opencode" ? "OpenCode" : "Antigravity";
  return `${name} session ${short}`;
}

function cacheKeyForRoots(roots: SessionImportRoots): string {
  return JSON.stringify({
    piSessionsDir: roots.piSessionsDir,
    opencodeDbPath: roots.opencodeDbPath,
    antigravityBrainDirs: [...roots.antigravityBrainDirs].sort(),
  });
}

/** Test helper: clears the in-memory local usage scan cache. */
export function clearLocalUsageCache(): void {
  scanCache.clear();
}

/**
 * Scan Pi, OpenCode, and Antigravity local stores for numeric usage events.
 * Uses a 60s in-memory TTL cache keyed by roots; pass `refresh: true` to bypass.
 */
export function scanLocalUsage(opts: {
  roots?: SessionImportRoots;
  refresh?: boolean;
  nowMs?: number;
  limitPerSource?: number;
} = {}): LocalUsageScanResult {
  const roots = opts.roots ?? defaultSessionImportRoots();
  const nowMs = opts.nowMs ?? Date.now();
  const limit = Math.max(1, opts.limitPerSource ?? 2000);
  const key = cacheKeyForRoots(roots);

  if (!opts.refresh) {
    const hit = scanCache.get(key);
    if (hit && nowMs - hit.scannedAt < LOCAL_USAGE_CACHE_TTL_MS) {
      return hit.result;
    }
  }

  const sessions: LocalUsageSession[] = [];
  const errors: string[] = [];
  let piSessions = 0;
  let opencodeSessions = 0;
  let antigravitySessions = 0;

  // ---- Pi (.jsonl) ----
  if (existsSync(roots.piSessionsDir)) {
    const { files, error } = discoverPiSessionFiles(roots.piSessionsDir, { limit });
    if (error) errors.push(`pi: ${error}`);
    for (const f of files) {
      const parsed = parsePiSessionFile(f.path);
      const id = parsed.id || f.id;
      const events: LocalUsageEvent[] = [];
      for (const msg of parsed.messages) {
        if (msg.role !== "assistant" || !msg.usage || msg.createdAt === null) continue;
        const inputTokens = finiteNonNeg(msg.usage.inputTokens);
        const outputTokens = finiteNonNeg(msg.usage.outputTokens);
        const reasoningTokens = finiteNonNeg(msg.usage.reasoningTokens);
        const cacheReadTokens = finiteNonNeg(msg.usage.cacheReadTokens);
        const cacheWriteTokens = finiteNonNeg(msg.usage.cacheWriteTokens);
        const costUsd = finiteNonNeg(msg.usage.costUsd);
        if (
          inputTokens === null && outputTokens === null && costUsd === null &&
          reasoningTokens === null && cacheReadTokens === null && cacheWriteTokens === null
        ) continue;
        events.push({
          at: msg.createdAt,
          inputTokens,
          outputTokens,
          reasoningTokens,
          cacheReadTokens,
          cacheWriteTokens,
          costUsd,
          model: msg.model ?? parsed.model ?? null,
        });
      }
      piSessions += 1;
      if (events.length > 0) {
        sessions.push({
          source: "pi",
          externalId: id,
          title: safeCwdLabel("pi", id, parsed.subtitle),
          model: parsed.model,
          updatedAt: parsed.updatedAt ?? events[events.length - 1]!.at,
          events,
        });
      }
    }
  }

  // ---- OpenCode (read-only SQLite via @noodlecup/db) ----
  if (existsSync(roots.opencodeDbPath)) {
    try {
      const metas = scanOpencode(roots.opencodeDbPath, limit);
      for (const meta of metas) {
        opencodeSessions += 1;
        const parsed = loadOpencodeSession(roots.opencodeDbPath, meta.id);
        const events: LocalUsageEvent[] = [];
        for (const msg of parsed.messages) {
          if (msg.role !== "assistant" || !msg.usage) continue;
          const at = msg.createdAt ?? meta.updatedAt ?? meta.createdAt;
          if (at === null) continue;
          const inputTokens = finiteNonNeg(msg.usage.inputTokens);
          const outputTokens = finiteNonNeg(msg.usage.outputTokens);
          const reasoningTokens = finiteNonNeg(msg.usage.reasoningTokens);
          const cacheReadTokens = finiteNonNeg(msg.usage.cacheReadTokens);
          const cacheWriteTokens = finiteNonNeg(msg.usage.cacheWriteTokens);
          const costUsd = finiteNonNeg(msg.usage.costUsd);
          if (
            inputTokens === null && outputTokens === null && costUsd === null &&
            reasoningTokens === null && cacheReadTokens === null && cacheWriteTokens === null
          ) continue;
          events.push({
            at,
            inputTokens,
            outputTokens,
            reasoningTokens,
            cacheReadTokens,
            cacheWriteTokens,
            costUsd,
            model: msg.model ?? meta.model ?? null,
          });
        }
        // Fallback: if OpenCode recorded only session-level totals, attach once.
        if (events.length === 0) {
          const at = meta.updatedAt ?? meta.createdAt;
          const inputTokens = finiteNonNeg(meta.inputTokens);
          const outputTokens = finiteNonNeg(meta.outputTokens);
          const reasoningTokens = finiteNonNeg(meta.reasoningTokens);
          const cacheReadTokens = finiteNonNeg(meta.cacheReadTokens);
          const cacheWriteTokens = finiteNonNeg(meta.cacheWriteTokens);
          const costUsd = finiteNonNeg(meta.costUsd);
          if (
            at !== null &&
            ((inputTokens ?? 0) > 0 || (outputTokens ?? 0) > 0 || (costUsd ?? 0) > 0 ||
              (reasoningTokens ?? 0) > 0 || (cacheReadTokens ?? 0) > 0 || (cacheWriteTokens ?? 0) > 0)
          ) {
            events.push({
              at,
              inputTokens,
              outputTokens,
              reasoningTokens,
              cacheReadTokens,
              cacheWriteTokens,
              costUsd: costUsd !== null && costUsd > 0 ? costUsd : null,
              model: meta.model ?? null,
            });
          }
        }
        if (events.length > 0) {
          sessions.push({
            source: "opencode",
            externalId: meta.id,
            title: meta.title ? meta.title.slice(0, 80) : safeCwdLabel("opencode", meta.id, meta.directory),
            model: meta.model ?? null,
            updatedAt: meta.updatedAt ?? events[events.length - 1]!.at,
            events,
          });
        }
      }
    } catch (e) {
      errors.push(`opencode: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ---- Antigravity (transcript.jsonl; cost is always honest null) ----
  const existingBrainDirs = roots.antigravityBrainDirs.filter((d) => existsSync(d));
  if (existingBrainDirs.length > 0) {
    const { files, error } = discoverAntigravityTranscripts(existingBrainDirs, { limit });
    if (error) errors.push(`antigravity: ${error}`);
    for (const f of files) {
      const parsed = parseAntigravityTranscriptFile(f.path, f.id);
      const events: LocalUsageEvent[] = [];
      for (const msg of parsed.messages) {
        if (msg.role !== "assistant" || !msg.usage || msg.createdAt === null) continue;
        const inputTokens = finiteNonNeg(msg.usage.inputTokens);
        const outputTokens = finiteNonNeg(msg.usage.outputTokens);
        if (inputTokens === null && outputTokens === null) continue;
        events.push({
          at: msg.createdAt,
          inputTokens,
          outputTokens,
          // Antigravity reports neither reasoning/cache tokens nor USD cost.
          reasoningTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          costUsd: null, // Antigravity never reports USD cost → honest null.
          model: msg.model ?? parsed.model ?? null,
        });
      }
      antigravitySessions += 1;
      if (events.length > 0) {
        sessions.push({
          source: "antigravity",
          externalId: f.id,
          title: safeCwdLabel("antigravity", f.id, null),
          model: parsed.model,
          updatedAt: parsed.updatedAt ?? events[events.length - 1]!.at,
          events,
        });
      }
    }
  }

  const result: LocalUsageScanResult = {
    sessions,
    info: {
      piSessions,
      opencodeSessions,
      antigravitySessions,
      error: errors.length > 0 ? errors.join("; ") : null,
    },
  };
  scanCache.set(key, { scannedAt: nowMs, result });
  return result;
}

function buildPaddedHeatmapRows(
  range: UsageRange,
  sinceMs: number,
  untilMs: number,
  tzOffsetMin: number,
): UsageHeatmapRow[] {
  const templates = buildBucketTemplates(range, sinceMs, untilMs, tzOffsetMin);
  const seen = new Set<string>();
  const rows: UsageHeatmapRow[] = [];
  const pushDay = (utcMs: number): void => {
    const dateKey = localDateKey(utcMs, tzOffsetMin);
    if (seen.has(dateKey) || rows.length >= 30) return;
    seen.add(dateKey);
    rows.push({
      dayIndex: rows.length,
      dateKey,
      label: localDayLabel(utcMs, tzOffsetMin),
      weekday: localWeekday(utcMs, tzOffsetMin),
    });
  };
  if (range === "3d" || range === "7d" || range === "30d") {
    for (const tpl of templates) pushDay(tpl.startMs);
  } else {
    const startDay = localDayStartMs(sinceMs, tzOffsetMin);
    const endDay = localDayStartMs(untilMs, tzOffsetMin);
    for (let d = startDay; d <= endDay && rows.length < 30; d += DAY_MS) {
      pushDay(d);
    }
  }
  return rows;
}

/**
 * Pure merge of a Noodlecup SQLite `UsageSummary` and numeric local harness
 * sessions. Zero double-counting when `source="all"` because any local
 * session matching `importedKeys` (`import:<source>:<externalId>`) is skipped.
 */
export function mergeUsageSummaries(
  noodlecup: UsageSummary,
  localSessions: readonly LocalUsageSession[],
  opts: {
    source: UsageSourceFilter;
    importedKeys: Set<string>;
    localInfo?: Omit<UsageLocalScanInfo, "dedupedImported">;
  },
): UsageSummary {
  const infoBase = opts.localInfo ?? {
    piSessions: 0,
    opencodeSessions: 0,
    antigravitySessions: 0,
    error: null,
  };

  if (opts.source === "noodlecup") {
    return {
      ...noodlecup,
      source: "noodlecup",
      byProvider: noodlecup.byProvider.map((r) => ({ ...r, origin: "noodlecup" as const })),
      byThread: noodlecup.byThread.map((r) => ({ ...r, origin: "noodlecup" as const })),
    };
  }

  const includeNoodlecup = opts.source === "all";
  const { sinceMs, untilMs, tzOffsetMin, range } = noodlecup;

  const templates = buildBucketTemplates(range, sinceMs, untilMs, tzOffsetMin);
  const buckets: UsageBucket[] = includeNoodlecup
    ? noodlecup.buckets.map((b) => ({
        ...b,
        byProvider: b.byProvider
          ? Object.fromEntries(Object.entries(b.byProvider).map(([k, v]) => [k, { ...v }]))
          : {},
      }))
    : templates.map((t) => ({
        key: t.key,
        label: t.label,
        startMs: t.startMs,
        endMs: t.endMs,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        eventCount: 0,
        byProvider: {},
      }));

  // Heatmap rows padded across the window.
  const baseRows = includeNoodlecup && noodlecup.heatmap.rows.length > 0
    ? noodlecup.heatmap.rows.map((r) => ({ ...r }))
    : buildPaddedHeatmapRows(range, sinceMs, untilMs, tzOffsetMin);
  const rowIndex = new Map<string, number>();
  for (const r of baseRows) rowIndex.set(r.dateKey, r.dayIndex);

  const cellMap = new Map<string, UsageHeatmapCell>();
  if (includeNoodlecup) {
    for (const c of noodlecup.heatmap.cells) {
      cellMap.set(`${c.dayIndex}:${c.hour}`, { ...c });
    }
  }

  const providerMap = new Map<string, UsageProviderRow>();
  if (includeNoodlecup) {
    for (const p of noodlecup.byProvider) {
      providerMap.set(p.profileId, { ...p, origin: "noodlecup" });
    }
  }

  const modelMap = new Map<string, UsageModelRow>();
  if (includeNoodlecup) {
    for (const m of noodlecup.byModel) {
      modelMap.set(`${m.model ?? ""}\u0000${m.harnessId}`, { ...m });
    }
  }

  const threadMap = new Map<string, UsageThreadRow>();
  if (includeNoodlecup) {
    for (const t of noodlecup.byThread) {
      threadMap.set(t.threadId, { ...t, origin: "noodlecup" });
    }
  }

  let overallInput: number | null = includeNoodlecup ? noodlecup.overall.inputTokens : null;
  let overallOutput: number | null = includeNoodlecup ? noodlecup.overall.outputTokens : null;
  let overallCost: number | null = includeNoodlecup ? noodlecup.overall.costUsd : null;
  let overallReasoning: number | null = includeNoodlecup ? noodlecup.overall.reasoningTokens ?? null : null;
  let overallCacheRead: number | null = includeNoodlecup ? noodlecup.overall.cacheReadTokens ?? null : null;
  let overallCacheWrite: number | null = includeNoodlecup ? noodlecup.overall.cacheWriteTokens ?? null : null;
  let overallEvents = includeNoodlecup ? noodlecup.overall.eventCount : 0;
  let dedupedImported = 0;

  const providerThreads = new Map<string, Set<string>>();

  for (const session of localSessions) {
    if (includeNoodlecup && opts.importedKeys.has(importKey(session.source, session.externalId))) {
      dedupedImported += 1;
      continue;
    }
    const inWindow = session.events.filter((e) => e.at >= sinceMs && e.at <= untilMs);
    if (inWindow.length === 0) continue;

    const profileId = `local:${session.source}`;
    const threadId = `local:${session.source}:${session.externalId}`;
    let pThreads = providerThreads.get(profileId);
    if (!pThreads) {
      pThreads = new Set();
      providerThreads.set(profileId, pThreads);
    }
    pThreads.add(threadId);

    for (const e of inWindow) {
      overallEvents += 1;
      overallInput = addNullable(overallInput, e.inputTokens);
      overallOutput = addNullable(overallOutput, e.outputTokens);
      overallCost = addNullable(overallCost, e.costUsd);
      overallReasoning = addNullable(overallReasoning, e.reasoningTokens ?? null);
      overallCacheRead = addNullable(overallCacheRead, e.cacheReadTokens ?? null);
      overallCacheWrite = addNullable(overallCacheWrite, e.cacheWriteTokens ?? null);

      // Bucket
      const bucket =
        buckets.find((b) => e.at >= b.startMs && (e.at < b.endMs || (b === buckets[buckets.length - 1] && e.at <= b.endMs))) ??
        buckets[buckets.length - 1];
      if (bucket) {
        bucket.eventCount += 1;
        bucket.inputTokens = addNullable(bucket.inputTokens, e.inputTokens);
        bucket.outputTokens = addNullable(bucket.outputTokens, e.outputTokens);
        bucket.costUsd = addNullable(bucket.costUsd, e.costUsd);
        const byProv = (bucket.byProvider ??= {});
        const slice = (byProv[profileId] ??= { totalTokens: null, costUsd: null, eventCount: 0 });
        slice.eventCount += 1;
        slice.totalTokens = addNullable(slice.totalTokens, totalOf(e.inputTokens, e.outputTokens));
        slice.costUsd = addNullable(slice.costUsd, e.costUsd);
      }

      // Heatmap
      const dateKey = localDateKey(e.at, tzOffsetMin);
      let dayIndex = rowIndex.get(dateKey);
      if (dayIndex === undefined) {
        dayIndex = baseRows.length;
        rowIndex.set(dateKey, dayIndex);
        baseRows.push({
          dayIndex,
          dateKey,
          label: localDayLabel(e.at, tzOffsetMin),
          weekday: localWeekday(e.at, tzOffsetMin),
        });
      }
      const hour = localHour(e.at, tzOffsetMin);
      const cellKey = `${dayIndex}:${hour}`;
      let cell = cellMap.get(cellKey);
      if (!cell) {
        cell = { dayIndex, hour, eventCount: 0, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: null };
        cellMap.set(cellKey, cell);
      }
      cell.eventCount += 1;
      cell.inputTokens = addNullable(cell.inputTokens, e.inputTokens);
      cell.outputTokens = addNullable(cell.outputTokens, e.outputTokens);
      cell.costUsd = addNullable(cell.costUsd, e.costUsd);
      cell.totalTokens = totalOf(cell.inputTokens, cell.outputTokens);

      // Provider
      let prov = providerMap.get(profileId);
      if (!prov) {
        prov = {
          profileId,
          profileName: SOURCE_LABELS[session.source],
          harnessId: session.source,
          accountLabel: null,
          planLabel: null,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
          eventCount: 0,
          threadCount: 0,
          origin: "local",
        };
        providerMap.set(profileId, prov);
      }
      prov.eventCount += 1;
      prov.inputTokens = addNullable(prov.inputTokens, e.inputTokens);
      prov.outputTokens = addNullable(prov.outputTokens, e.outputTokens);
      prov.costUsd = addNullable(prov.costUsd, e.costUsd);
      prov.totalTokens = totalOf(prov.inputTokens, prov.outputTokens);

      // Model
      const model = e.model ?? session.model ?? null;
      const modelKey = `${model ?? ""}\u0000${session.source}`;
      let mRow = modelMap.get(modelKey);
      if (!mRow) {
        mRow = { model, harnessId: session.source, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: null, eventCount: 0 };
        modelMap.set(modelKey, mRow);
      }
      mRow.eventCount += 1;
      mRow.inputTokens = addNullable(mRow.inputTokens, e.inputTokens);
      mRow.outputTokens = addNullable(mRow.outputTokens, e.outputTokens);
      mRow.costUsd = addNullable(mRow.costUsd, e.costUsd);
      mRow.totalTokens = totalOf(mRow.inputTokens, mRow.outputTokens);

      // Thread
      let tRow = threadMap.get(threadId);
      if (!tRow) {
        tRow = {
          threadId,
          title: session.title,
          projectId: null,
          profileId,
          harnessId: session.source,
          model: session.model ?? e.model ?? null,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
          eventCount: 0,
          lastEventAt: e.at,
          origin: "local",
        };
        threadMap.set(threadId, tRow);
      }
      tRow.eventCount += 1;
      tRow.lastEventAt = Math.max(tRow.lastEventAt, e.at);
      tRow.inputTokens = addNullable(tRow.inputTokens, e.inputTokens);
      tRow.outputTokens = addNullable(tRow.outputTokens, e.outputTokens);
      tRow.costUsd = addNullable(tRow.costUsd, e.costUsd);
      tRow.totalTokens = totalOf(tRow.inputTokens, tRow.outputTokens);
    }
  }

  // Finalize local provider thread counts.
  for (const [profileId, set] of providerThreads.entries()) {
    const prov = providerMap.get(profileId);
    if (prov) prov.threadCount = set.size;
  }

  const byDesc = (
    a: { totalTokens: number | null; costUsd: number | null },
    b: { totalTokens: number | null; costUsd: number | null },
  ): number => (b.totalTokens ?? -1) - (a.totalTokens ?? -1) || (b.costUsd ?? -1) - (a.costUsd ?? -1);

  return {
    range,
    sinceMs,
    untilMs,
    tzOffsetMin,
    granularity: noodlecup.granularity,
    overall: {
      inputTokens: overallInput,
      outputTokens: overallOutput,
      totalTokens: totalOf(overallInput, overallOutput),
      reasoningTokens: overallReasoning,
      cacheReadTokens: overallCacheRead,
      cacheWriteTokens: overallCacheWrite,
      costUsd: overallCost,
      eventCount: overallEvents,
      threadCount: threadMap.size,
      providerCount: providerMap.size,
    },
    buckets,
    heatmap: {
      rows: baseRows,
      cells: [...cellMap.values()].sort((a, b) => a.dayIndex - b.dayIndex || a.hour - b.hour),
    },
    byProvider: [...providerMap.values()].sort(byDesc),
    byModel: [...modelMap.values()].sort(byDesc),
    byThread: [...threadMap.values()].sort((a, b) => b.lastEventAt - a.lastEventAt),
    source: opts.source,
    localScan: {
      ...infoBase,
      dedupedImported,
    },
  };
}
