import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import type { BrowserUsageSummary, ProfileRecord, ThreadRecord, UsageRange, UsageSourceFilter, UsageSummary } from "@noodlecup/domain";
import { api, parseQuota, type ThreadContext } from "../../api.js";
import { formatCostUsd, formatTokens } from "../../lib/format.js";
import { cn } from "../../lib/cn.js";
import {
  USAGE_RANGE_METAS,
  USAGE_SOURCE_METAS,
  averageOf,
  countReportingCost,
  hasUsageData,
  probeRangeTargets,
  usageRangeMeta,
} from "../../lib/usageAnalytics.js";
import { BlockErrorBoundary } from "../markdown/BlockErrorBoundary.js";
import { Button } from "../ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { UsageTabs } from "./usage/UsageTabs.js";
import { UsageKpiStrip, UsageSectionTitle, type UsageKpi } from "./usage/UsageKpiStrip.js";
import { UsageCostChart, UsageTrendChart } from "./usage/UsageTrendChart.js";
import { UsageHeatmap } from "./usage/UsageHeatmap.js";
import { UsageProviderMetrics } from "./usage/UsageProviderMetrics.js";
import { UsageBreakdownTable } from "./usage/UsageBreakdownTable.js";
import { QuotaCards } from "./usage/QuotaCards.js";
import { ContextTable } from "./usage/ContextTable.js";
import { BrowserUsageStrip } from "./usage/BrowserUsageStrip.js";

export interface UsageViewProps {
  profiles: ProfileRecord[];
  threads: ThreadRecord[];
  /** Pre-fetched context cache (shell seeds the active thread); missing entries are fetched best-effort. */
  threadContexts?: Record<string, ThreadContext>;
  openThread: (threadId: string) => void;
  /** Also accepted under the `ModuleContext` name. */
  onOpenThread?: (threadId: string) => void;
  refreshAll?: () => Promise<void> | void;
  onError?: (message: string) => void;
}

type UsageTabId = "tokens" | "cost" | "limits";
type SummaryState = "loading" | "ready" | "missing" | "error";

const TABS = [
  { id: "tokens", label: "Tokens" },
  { id: "cost", label: "Cost" },
  { id: "limits", label: "Limits" },
] as const;

function ChartCard({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2 px-0.5">
        <span className="text-[12px] font-medium text-[var(--foreground)]">{title}</span>
        {note ? <span className="truncate text-[10px] text-[var(--subtle-foreground)]">{note}</span> : null}
      </div>
      {children}
    </div>
  );
}

function LoadingBlocks({ label }: { label: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs">
      <span className="nc-shimmer-text">{label}</span>
    </div>
  );
}

/**
 * Usage module — T3 Code popup experience (docs/usage-module-t3-popup-blueprint.md).
 *
 * Three tabs (Tokens / Cost / Limits) over REAL persisted harness `usage`
 * events aggregated in SQLite: five timelines, KPI strips, trend graphs,
 * day×hour heatmaps, provider metrics, and searchable/sortable breakdowns.
 * Honest by construction: unreported fields render "—", estimates keep `~`,
 * and empty windows never show fabricated charts. `UsageViewProps` stays
 * backwards-compatible with the shell's module registry.
 */
export function UsageView({
  profiles,
  threads,
  threadContexts: seededContexts = {},
  openThread,
  onOpenThread,
  refreshAll,
  onError,
}: UsageViewProps) {
  const open = onOpenThread ?? openThread;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // ---- timeline + source + tab state ----
  const [range, setRange] = useState<UsageRange>("7d");
  const [source, setSource] = useState<UsageSourceFilter>("all");
  const [tab, setTab] = useState<UsageTabId>("tokens");
  const [providerFilter, setProviderFilter] = useState<string | null>(null);

  // ---- usage summary (real SQLite aggregation) ----
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [summaryState, setSummaryState] = useState<SummaryState>("loading");
  const [probe, setProbe] = useState<Partial<Record<UsageRange, boolean>>>({});

  // ---- limits-tab state (contexts + browser agent) ----
  const [contexts, setContexts] = useState<Record<string, ThreadContext>>(() => ({ ...seededContexts }));
  const [contextsLoading, setContextsLoading] = useState(false);
  const [browserUsage, setBrowserUsage] = useState<BrowserUsageSummary | null>(null);

  /** Minutes east of UTC for calendar-day alignment (JS convention). */
  const tzEast = useMemo(() => -new Date().getTimezoneOffset(), []);

  const loadSummary = useCallback(async (forceRefresh = false) => {
    setSummaryState("loading");
    try {
      const res = await api.usageSummary(range, tzEast, { source, refresh: forceRefresh });
      if (res.ok) {
        setSummary(res.data);
        setSummaryState("ready");
      } else {
        setSummary(null);
        setSummaryState("missing");
      }
    } catch (e) {
      setSummary(null);
      setSummaryState("error");
      onErrorRef.current?.(e instanceof Error ? e.message : String(e));
    }
  }, [range, tzEast, source]);

  useEffect(() => {
    void loadSummary(false);
  }, [loadSummary]);

  // Empty-window probe: offer jump buttons only where data actually exists.
  useEffect(() => {
    if (summaryState !== "ready" || !summary || hasUsageData(summary)) return;
    const targets = probeRangeTargets(range);
    if (targets.length === 0) return;
    let cancelled = false;
    void Promise.allSettled(targets.map((r) => api.usageSummary(r, tzEast, { source }))).then((results) => {
      if (cancelled) return;
      setProbe((cur) => {
        const next: Partial<Record<UsageRange, boolean>> = { ...cur };
        targets.forEach((r, i) => {
          const res = results[i];
          next[r] = res !== undefined && res.status === "fulfilled" && res.value.ok ? hasUsageData(res.value.data) : false;
        });
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [summary, summaryState, range, tzEast, source]);

  // Lightweight browser-agent counters (current server process only).
  const loadBrowserUsage = useCallback(() => {
    api
      .browserUsage()
      .then(setBrowserUsage)
      .catch(() => {
        /* browser agent unavailable: the strip simply stays hidden */
      });
  }, []);

  useEffect(() => {
    void loadBrowserUsage();
  }, [loadBrowserUsage]);

  // Merge any newly seeded contexts (shell cache updates) without refetching.
  useEffect(() => {
    setContexts((cur) => {
      let changed = false;
      const next = { ...cur };
      for (const [id, ctx] of Object.entries(seededContexts)) {
        if (next[id] !== ctx) {
          next[id] = ctx;
          changed = true;
        }
      }
      return changed ? next : cur;
    });
  }, [seededContexts]);

  // Refetch only when the thread set changes, not on every poll identity swap.
  const threadIdsKey = threads.map((t) => t.id).join(",");

  const loadContexts = useCallback(async () => {
    if (threads.length === 0) return;
    setContextsLoading(true);
    try {
      const results = await Promise.allSettled(threads.map((t) => api.threadContext(t.id)));
      setContexts((cur) => {
        const next = { ...cur };
        results.forEach((result, index) => {
          if (result.status === "fulfilled") {
            const thread = threads[index];
            if (thread) next[thread.id] = result.value;
          }
        });
        return next;
      });
    } finally {
      setContextsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadIdsKey]);

  useEffect(() => {
    void loadContexts();
  }, [loadContexts]);

  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([loadSummary(true), loadContexts(), Promise.resolve(loadBrowserUsage()), Promise.resolve(refreshAll?.())]);
    } finally {
      setRefreshing(false);
    }
  }, [loadSummary, loadContexts, loadBrowserUsage, refreshAll]);

  // ---- derived usage data ----
  const providerRows = useMemo(() => {
    if (!summary) return [];
    return providerFilter ? summary.byProvider.filter((r) => r.profileId === providerFilter) : summary.byProvider;
  }, [summary, providerFilter]);

  // Drop a stale provider filter when it disappears from the summary.
  useEffect(() => {
    if (providerFilter && summary && !summary.byProvider.some((r) => r.profileId === providerFilter)) {
      setProviderFilter(null);
    }
  }, [providerFilter, summary]);

  const providerShareDenominator = useMemo(() => {
    if (!summary) return null;
    if (!providerFilter) return summary.overall.totalTokens;
    let total: number | null = null;
    for (const row of providerRows) {
      if (row.totalTokens !== null) total = (total ?? 0) + row.totalTokens;
    }
    return total;
  }, [summary, providerRows, providerFilter]);

  const costShareDenominator = useMemo(() => {
    if (!summary) return null;
    if (!providerFilter) return summary.overall.costUsd;
    let total: number | null = null;
    for (const row of providerRows) {
      if (row.costUsd !== null) total = (total ?? 0) + row.costUsd;
    }
    return total;
  }, [summary, providerRows, providerFilter]);

  const focusRow = providerFilter ? providerRows[0] ?? null : null;

  const tokensKpis: UsageKpi[] = useMemo(() => {
    if (!summary) return [];
    const overall = summary.overall;
    const input = focusRow ? focusRow.inputTokens : overall.inputTokens;
    const output = focusRow ? focusRow.outputTokens : overall.outputTokens;
    const total = focusRow ? focusRow.totalTokens : overall.totalTokens;
    const threadCount = focusRow ? focusRow.threadCount : overall.threadCount;
    const eventCount = focusRow ? focusRow.eventCount : overall.eventCount;
    return [
      { label: "Total tokens", value: formatTokens(total), hint: "Sum of harness-reported input + output tokens" },
      { label: "Input tokens", value: formatTokens(input), hint: "Tokens reported by harnesses as input" },
      { label: "Output tokens", value: formatTokens(output), hint: "Tokens reported by harnesses as output" },
      { label: "Active threads", value: String(threadCount), hint: "Threads with usage events in this window" },
      { label: "Turns", value: String(eventCount), hint: "Persisted usage events (one per reported turn)" },
    ];
  }, [summary, focusRow]);

  const costKpis: UsageKpi[] = useMemo(() => {
    if (!summary) return [];
    const overall = summary.overall;
    const cost = focusRow ? focusRow.costUsd : overall.costUsd;
    const threadCount = focusRow ? focusRow.threadCount : overall.threadCount;
    const eventCount = focusRow ? focusRow.eventCount : overall.eventCount;
    const costCounters = countReportingCost(providerRows);
    const avgPerThread = averageOf(cost, threadCount);
    const avgPerTurn = averageOf(cost, eventCount);
    return [
      { label: "Total reported cost", value: formatCostUsd(cost), hint: "Sum of harness-reported USD costs only" },
      {
        label: "Avg cost / thread",
        value: avgPerThread === null ? "—" : formatCostUsd(avgPerThread),
        hint: "Reported cost divided by threads with usage events",
      },
      {
        label: "Avg cost / turn",
        value: avgPerTurn === null ? "—" : formatCostUsd(avgPerTurn),
        hint: "Reported cost divided by reported turns",
      },
      {
        label: "Providers reporting cost",
        value: `${costCounters.reported} / ${costCounters.total}`,
        hint: "Provider accounts whose harnesses report USD costs",
      },
    ];
  }, [summary, focusRow, providerRows]);

  const limitsKpis: UsageKpi[] = useMemo(() => {
    let reported = 0;
    let estimated = 0;
    let unknown = 0;
    for (const t of threads) {
      const ctx = contexts[t.id];
      if (!ctx || (ctx.usedPct === null && ctx.usedTokens === null)) unknown += 1;
      else if (ctx.estimated) estimated += 1;
      else reported += 1;
    }
    const quotaPcts = profiles.map((p) => parseQuota(p)?.usedPct ?? null).filter((v): v is number => v !== null);
    const quotasReported = quotaPcts.length;
    const highest = quotaPcts.length > 0 ? Math.max(...quotaPcts) : null;
    return [
      { label: "Providers reporting quota", value: `${quotasReported} / ${profiles.length}`, hint: "Accounts with a persisted quota snapshot" },
      { label: "Highest quota used", value: highest === null ? "—" : `${Math.round(highest)}%`, hint: "Maximum quota usage across provider accounts" },
      { label: "Context-reported threads", value: String(reported), hint: "Threads with harness-reported context usage" },
      { label: "Estimated (~) threads", value: String(estimated), hint: "Threads whose context is estimated from the model window" },
      { label: "Context not reported", value: String(unknown), hint: "Threads without any context usage data" },
    ];
  }, [threads, contexts, profiles]);

  const summaryUnavailable = summaryState === "missing" || summaryState === "error";
  const showAnalytics = tab !== "limits" && summary !== null && hasUsageData(summary) && !summaryUnavailable;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="mx-auto w-full max-w-6xl px-5 py-5">
        {/* ---- Header & controls (T3 Code popup clarity) ---- */}
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Usage</h1>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Real harness metrics — Noodlecup SQLite plus read-only local Pi, OpenCode &amp; Antigravity history (deduplicated).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5"
              role="group"
              aria-label="Usage source"
            >
              {USAGE_SOURCE_METAS.map((meta) => (
                <button
                  key={meta.id}
                  type="button"
                  title={meta.tooltip}
                  aria-pressed={source === meta.id}
                  onClick={() => {
                    setProbe({});
                    setSource(meta.id);
                  }}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    source === meta.id
                      ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  {meta.label}
                </button>
              ))}
            </div>
            <div
              className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5"
              role="group"
              aria-label="Timeline range"
            >
              {USAGE_RANGE_METAS.map((meta) => (
                <button
                  key={meta.id}
                  type="button"
                  title={meta.tooltip}
                  aria-pressed={range === meta.id}
                  onClick={() => setRange(meta.id)}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    range === meta.id
                      ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  {meta.label}
                </button>
              ))}
            </div>
            <Select
              value={providerFilter ?? "all"}
              onValueChange={(v) => setProviderFilter(v === "all" ? null : v)}
              items={toSelectItems([
                { value: "all", label: "All providers" },
                ...(summary?.byProvider ?? []).map((r) => ({ value: r.profileId, label: r.profileName })),
              ])}
            >
              <SelectTrigger aria-label="Provider filter" className="h-7 w-40 px-2 text-[11px]">
                <SelectValue placeholder="All providers" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All providers</SelectItem>
                {(summary?.byProvider ?? []).map((r) => (
                  <SelectItem key={r.profileId} value={r.profileId}>{r.profileName}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleRefresh()}
              disabled={refreshing || summaryState === "loading"}
              aria-busy={refreshing || summaryState === "loading"}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", (refreshing || summaryState === "loading") && "animate-spin")} />
              <span>Refresh</span>
            </Button>
          </div>
        </div>

        {/* ---- Primary tabs ---- */}
        <div className="mb-4">
          <UsageTabs tabs={TABS} active={tab} onChange={(id) => setTab(id as UsageTabId)} ariaLabel="Usage views" />
        </div>

        {/* ---- Tokens tab ---- */}
        {tab === "tokens" ? (
          <BlockErrorBoundary key={`tokens:${range}:${source}`} label="Could not render Tokens usage view">
          <div role="tabpanel" id="usage-panel-tokens" aria-labelledby="usage-tab-tokens" className="flex flex-col gap-5">
            {summaryState === "loading" && !summary ? (
              <LoadingBlocks label="Aggregating persisted usage events…" />
            ) : summaryUnavailable ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
                {summaryState === "missing"
                  ? "Usage analytics endpoint not available on this server (older build). The Limits tab still shows quotas and context."
                  : "Usage summary failed to load. Try Refresh."}
              </div>
            ) : summary && !hasUsageData(summary) ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] px-6 py-10 text-center">
                <BarChart3 className="mx-auto h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
                <p className="mt-2 text-sm font-medium text-[var(--foreground)]">
                  No harness reported usage events in this {usageRangeMeta(range).label} window.
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-[var(--muted-foreground)]">
                  Charts appear only when real persisted events exist — nothing here is fabricated or sampled.
                </p>
                {(Object.entries(probe) as Array<[UsageRange, boolean | undefined]>).filter(([, has]) => has === true).length > 0 ? (
                  <div className="mt-3 flex items-center justify-center gap-2">
                    {(Object.entries(probe) as Array<[UsageRange, boolean | undefined]>)
                      .filter(([, has]) => has === true)
                      .map(([r]) => (
                        <Button key={r} variant="secondary" size="xs" onClick={() => setRange(r)}>
                          View last {usageRangeMeta(r).label}
                        </Button>
                      ))}
                  </div>
                ) : null}
              </div>
            ) : summary ? (
              <>
                <UsageKpiStrip items={tokensKpis} />
                <section aria-label="Quick overview">
                  <UsageSectionTitle note={providerFilter ? "Trend and heatmap cover all providers — per-provider timelines are not persisted." : usageRangeMeta(range).tooltip}>
                    Quick Overview
                  </UsageSectionTitle>
                  <div className="grid gap-3 lg:grid-cols-2">
                    <ChartCard title="Token Usage Trend" note={usageRangeMeta(range).granularity === "hour" ? "hourly" : "daily"}>
                      <UsageTrendChart buckets={summary.buckets} />
                    </ChartCard>
                    <ChartCard title="Activity Heatmap" note="day × hour">
                      <UsageHeatmap heatmap={summary.heatmap} metric="tokens" />
                    </ChartCard>
                  </div>
                </section>
                <section aria-label="Provider-based token metrics">
                  <UsageSectionTitle>Provider-Based Metrics</UsageSectionTitle>
                  <UsageProviderMetrics rows={providerRows} metric="tokens" totalForShare={providerShareDenominator} />
                </section>
                <section aria-label="Full token breakdown">
                  <UsageSectionTitle>Full Breakdown</UsageSectionTitle>
                  <UsageBreakdownTable
                    summary={summary}
                    metric="tokens"
                    profiles={profiles}
                    onOpenThread={open}
                    filterProfileId={providerFilter}
                  />
                </section>
              </>
            ) : null}
          </div>
          </BlockErrorBoundary>
        ) : null}

        {/* ---- Cost tab ---- */}
        {tab === "cost" ? (
          <BlockErrorBoundary key={`cost:${range}:${source}`} label="Could not render Cost usage view">
          <div role="tabpanel" id="usage-panel-cost" aria-labelledby="usage-tab-cost" className="flex flex-col gap-5">
            {summaryState === "loading" && !summary ? (
              <LoadingBlocks label="Aggregating persisted usage events…" />
            ) : summaryUnavailable ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
                {summaryState === "missing"
                  ? "Usage analytics endpoint not available on this server (older build). The Limits tab still shows quotas and context."
                  : "Usage summary failed to load. Try Refresh."}
              </div>
            ) : summary && !hasUsageData(summary) ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] px-6 py-10 text-center">
                <BarChart3 className="mx-auto h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
                <p className="mt-2 text-sm font-medium text-[var(--foreground)]">
                  No harness reported usage events in this {usageRangeMeta(range).label} window.
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-[var(--muted-foreground)]">
                  Cost data appears only when harnesses report real USD usage — never estimated.
                </p>
                {(Object.entries(probe) as Array<[UsageRange, boolean | undefined]>).filter(([, has]) => has === true).length > 0 ? (
                  <div className="mt-3 flex items-center justify-center gap-2">
                    {(Object.entries(probe) as Array<[UsageRange, boolean | undefined]>)
                      .filter(([, has]) => has === true)
                      .map(([r]) => (
                        <Button key={r} variant="secondary" size="xs" onClick={() => setRange(r)}>
                          View last {usageRangeMeta(r).label}
                        </Button>
                      ))}
                  </div>
                ) : null}
              </div>
            ) : summary ? (
              <>
                <UsageKpiStrip items={costKpis} />
                <section aria-label="Quick overview">
                  <UsageSectionTitle note={providerFilter ? "Trend and heatmap cover all providers — per-provider timelines are not persisted." : usageRangeMeta(range).tooltip}>
                    Quick Overview
                  </UsageSectionTitle>
                  <div className="grid gap-3 lg:grid-cols-2">
                    <ChartCard title="Cost Trend" note="reported USD only">
                      <UsageCostChart buckets={summary.buckets} />
                    </ChartCard>
                    <ChartCard title="Cost Intensity Heatmap" note="day × hour">
                      <UsageHeatmap heatmap={summary.heatmap} metric="cost" />
                    </ChartCard>
                  </div>
                </section>
                <section aria-label="Provider-based cost metrics">
                  <UsageSectionTitle>Provider-Based Metrics</UsageSectionTitle>
                  <UsageProviderMetrics rows={providerRows} metric="cost" totalForShare={costShareDenominator} />
                </section>
                <section aria-label="Full cost breakdown">
                  <UsageSectionTitle>Full Breakdown</UsageSectionTitle>
                  <UsageBreakdownTable
                    summary={summary}
                    metric="cost"
                    profiles={profiles}
                    onOpenThread={open}
                    filterProfileId={providerFilter}
                  />
                </section>
              </>
            ) : null}
          </div>
          </BlockErrorBoundary>
        ) : null}

        {/* ---- Limits tab ---- */}
        {tab === "limits" ? (
          <BlockErrorBoundary key="limits" label="Could not render Limits usage view">
          <div role="tabpanel" id="usage-panel-limits" aria-labelledby="usage-tab-limits" className="flex flex-col gap-5">
            <UsageKpiStrip items={limitsKpis} />
            <section aria-label="Provider accounts and quotas">
              <UsageSectionTitle>Provider Accounts &amp; Quotas</UsageSectionTitle>
              <QuotaCards profiles={profiles} />
            </section>
            <section aria-label="Thread context usage">
              <UsageSectionTitle note={contextsLoading ? "loading…" : undefined}>Thread Context Usage</UsageSectionTitle>
              <ContextTable threads={threads} contexts={contexts} profiles={profiles} onOpenThread={open} />
            </section>
            <section aria-label="Browser agent usage">
              <UsageSectionTitle note="lightweight counters — reset when the server restarts">
                Browser Agent (this session)
              </UsageSectionTitle>
              <BrowserUsageStrip usage={browserUsage} />
            </section>
            <section aria-label="Honesty note">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-4 py-3 text-xs leading-relaxed text-[var(--muted-foreground)]">
                Values prefixed with ~ are estimated from the conversation and model window — they are never
                presented as harness-reported. Quota and context figures come only from persisted snapshots.
              </div>
            </section>
          </div>
          </BlockErrorBoundary>
        ) : null}
      </div>
    </div>
  );
}