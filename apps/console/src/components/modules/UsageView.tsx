import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Eye, EyeOff, RefreshCw } from "lucide-react";
import type { BrowserUsageSummary, ProfileRecord, ThreadRecord, UsageRange, UsageSourceFilter, UsageSummary } from "@noodlecup/domain";
import { api, parseQuota, type ThreadContext } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { readLimitsPrivacyPref, writeLimitsPrivacyPref } from "../../lib/prefs.js";
import { formatRemainingPct, quotaRemainingTone, quotaToneTextClass } from "../../lib/quotaSummary.js";
import {
  USAGE_RANGE_METAS,
  USAGE_SOURCE_METAS,
  buildCostMixSegments,
  buildTokenMixSegments,
  computeQuickOverviewStats,
  hasUsageData,
  probeRangeTargets,
  usageRangeMeta,
  type UsageMetric,
} from "../../lib/usageAnalytics.js";
import { BlockErrorBoundary } from "../markdown/BlockErrorBoundary.js";
import { Button } from "../ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { UsageKpiStrip, UsageSectionTitle, type UsageKpi } from "./usage/UsageKpiStrip.js";
import { UsageCostChart, UsageTrendChart } from "./usage/UsageTrendChart.js";
import { UsageHeatmap } from "./usage/UsageHeatmap.js";
import { UsageHeroCard } from "./usage/UsageHeroCard.js";
import { UsageQuickOverview } from "./usage/UsageQuickOverview.js";
import { UsageTokenMixBar } from "./usage/UsageTokenMixBar.js";
import { UsageBreakdownTable } from "./usage/UsageBreakdownTable.js";
import { AccumulatedLimitsView } from "./usage/AccumulatedLimitsView.js";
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
type LimitsSubTabId = "accumulated" | "accounts";
type SummaryState = "loading" | "ready" | "missing" | "error";

const LIMITS_DISCOVER_COOLDOWN_MS = 5 * 60_000;

function ChartCard({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full min-w-0 flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2 px-0.5">
        <span className="text-[12px] font-medium text-[var(--foreground)]">{title}</span>
        {note ? <span className="truncate text-[10px] text-[var(--subtle-foreground)]">{note}</span> : null}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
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
 * Usage module — exact `ussage_UI.png` wireframe layout
 * (docs/usage-module-wireframe-layout-blueprint.md).
 *
 * Row 1: hero total + Top-3 providers LEFT, area trend chart RIGHT.
 * Row 2: quick overview LEFT, day×hour heatmap RIGHT.
 * Row 3: full-width Thinking / Input / Cache read / Output mix strip
 *        (cost mode: honest provider cost share — never fake USD splits).
 * Row 4: full-width searchable/sortable breakdown.
 * The Limits pill keeps Quotas + Thread Context + Browser Agent intact.
 * Honest by construction: unreported fields render "—", empty windows never
 * show fabricated charts, and `UsageViewProps` stays backwards-compatible.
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

  // ---- limits-tab state (sub-tab + privacy + contexts + browser agent) ----
  const [limitsSubTab, setLimitsSubTab] = useState<LimitsSubTabId>("accumulated");
  const [hideSensitive, setHideSensitive] = useState<boolean>(() => readLimitsPrivacyPref());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [contexts, setContexts] = useState<Record<string, ThreadContext>>(() => ({ ...seededContexts }));
  const [contextsLoading, setContextsLoading] = useState(false);
  const [browserUsage, setBrowserUsage] = useState<BrowserUsageSummary | null>(null);
  const [discoveringLimits, setDiscoveringLimits] = useState(false);
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const refreshAllRef = useRef(refreshAll);
  refreshAllRef.current = refreshAll;
  const lastDiscoveredRef = useRef<Map<string, number>>(new Map());
  const discoverLimitsInFlightRef = useRef(false);

  const discoverLimitsProfiles = useCallback(async (force: boolean) => {
    if (discoverLimitsInFlightRef.current) return;
    const now = Date.now();
    const targets = profilesRef.current.filter((p) => {
      if (p.status !== "ready") return false;
      if (force) return true;
      const lastAttempt = lastDiscoveredRef.current.get(p.id) ?? 0;
      if (now - lastAttempt < LIMITS_DISCOVER_COOLDOWN_MS) return false;
      const quota = parseQuota(p);
      const missingWindows = !quota?.windows || quota.windows.length === 0;
      const stale = now - p.updatedAt > LIMITS_DISCOVER_COOLDOWN_MS;
      return missingWindows || stale;
    });
    if (targets.length === 0) return;
    discoverLimitsInFlightRef.current = true;
    for (const p of targets) lastDiscoveredRef.current.set(p.id, now);
    setDiscoveringLimits(true);
    try {
      await Promise.allSettled(targets.map((p) => api.discover(p.id)));
      await refreshAllRef.current?.();
    } finally {
      discoverLimitsInFlightRef.current = false;
      setDiscoveringLimits(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== "limits") return;
    setNowMs(Date.now());
    void discoverLimitsProfiles(false);
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [tab, discoverLimitsProfiles]);

  const toggleHideSensitive = () => {
    setHideSensitive((prev) => {
      const next = !prev;
      writeLimitsPrivacyPref(next);
      return next;
    });
  };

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
      const tasks: Promise<unknown>[] = [
        loadSummary(true),
        loadContexts(),
        Promise.resolve(loadBrowserUsage()),
      ];
      if (tab === "limits") {
        tasks.push(discoverLimitsProfiles(true));
      } else {
        tasks.push(Promise.resolve(refreshAll?.()));
      }
      await Promise.allSettled(tasks);
    } finally {
      setRefreshing(false);
    }
  }, [tab, loadSummary, loadContexts, loadBrowserUsage, discoverLimitsProfiles, refreshAll]);

  // ---- derived usage data ----
  const metric: UsageMetric = tab === "cost" ? "cost" : "tokens";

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

  const quickStats = useMemo(() => {
    if (!summary) return [];
    return computeQuickOverviewStats(summary, metric, providerFilter);
  }, [summary, metric, providerFilter]);

  const tokenMixSegments = useMemo(() => {
    if (!summary) return [];
    return buildTokenMixSegments(summary.overall);
  }, [summary]);

  const costMixSegments = useMemo(() => {
    if (!summary) return [];
    return buildCostMixSegments(summary.byProvider).segments;
  }, [summary]);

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
    const leftPcts = profiles
      .map((p) => {
        const q = parseQuota(p);
        return q ? Math.min(100, Math.max(0, 100 - q.usedPct)) : null;
      })
      .filter((v): v is number => v !== null);
    const quotasReported = leftPcts.length;
    const lowestLeft = leftPcts.length > 0 ? Math.min(...leftPcts) : null;
    const lowestTone = quotaRemainingTone(lowestLeft);
    return [
      { label: "Providers reporting quota", value: `${quotasReported} / ${profiles.length}`, hint: "Accounts with a persisted quota snapshot" },
      {
        label: "Lowest quota left",
        value: lowestLeft === null ? "—" : formatRemainingPct(lowestLeft),
        hint: "Minimum remaining quota across provider accounts",
        valueClassName: lowestLeft === null ? undefined : quotaToneTextClass(lowestTone),
      },
      { label: "Context-reported threads", value: String(reported), hint: "Threads with harness-reported context usage" },
      { label: "Estimated (~) threads", value: String(estimated), hint: "Threads whose context is estimated from the model window" },
      { label: "Context not reported", value: String(unknown), hint: "Threads without any context usage data" },
    ];
  }, [threads, contexts, profiles]);

  const summaryUnavailable = summaryState === "missing" || summaryState === "error";
  const isCost = metric === "cost";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="mx-auto w-full max-w-6xl px-4 py-4 md:px-5 md:py-5">
        {/* ---- Header & controls (wireframe: compact title + right-side controls) ---- */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Usage</h1>
          <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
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
            {/* Token / Cost segmented toggle (prominent, top right — wireframe) */}
            <div
              className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5"
              role="group"
              aria-label="Usage metric"
            >
              {([["tokens", "Token"], ["cost", "Cost"]] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tab === id}
                  onClick={() => setTab(id as UsageTabId)}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    tab === id
                      ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-pressed={tab === "limits"}
              title="Quotas, thread context & browser agent usage"
              onClick={() => setTab(tab === "limits" ? "tokens" : "limits")}
              className={cn(
                "cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                tab === "limits"
                  ? "border-[var(--border-hairline)] bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                  : "border-[var(--border-hairline)] bg-[var(--surface-recessed)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
            >
              Limits
            </button>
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

        {/* ---- Tokens / Cost analytics (wireframe rows 1–4) ---- */}
        {tab !== "limits" ? (
          <BlockErrorBoundary key={`${metric}:${range}:${source}`} label={`Could not render ${isCost ? "Cost" : "Tokens"} usage view`}>
          <div role="tabpanel" id={`usage-panel-${metric}`} aria-labelledby={`usage-metric-${metric}`} className="flex flex-col gap-4">
            {summaryState === "loading" && !summary ? (
              <LoadingBlocks label="Aggregating persisted usage events…" />
            ) : summaryUnavailable ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
                {summaryState === "missing"
                  ? "Usage analytics endpoint not available on this server (older build). The Limits view still shows quotas and context."
                  : "Usage summary failed to load. Try Refresh."}
              </div>
            ) : summary && !hasUsageData(summary) ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center md:px-6 md:py-10">
                <BarChart3 className="mx-auto h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
                <p className="mt-2 text-sm font-medium text-[var(--foreground)]">
                  No harness reported usage events in this {usageRangeMeta(range).label} window.
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-[var(--muted-foreground)]">
                  {isCost
                    ? "Cost data appears only when harnesses report real USD usage — never estimated."
                    : "Charts appear only when real persisted events exist — nothing here is fabricated or sampled."}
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
                {/* Row 1 — hero total + top providers LEFT · area trend chart RIGHT */}
                <section aria-label="Usage overview" className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)]">
                  <UsageHeroCard
                    metric={metric}
                    overall={summary.overall}
                    providerRows={providerRows}
                    totalForShare={isCost ? costShareDenominator : providerShareDenominator}
                  />
                  <ChartCard
                    title={isCost ? "Cost by provider over time" : "Token usage by provider"}
                    note={isCost ? "reported USD only" : usageRangeMeta(range).granularity === "hour" ? "hourly" : "daily"}
                  >
                    {isCost ? (
                      <UsageCostChart buckets={summary.buckets} providers={providerRows} height={240} />
                    ) : (
                      <UsageTrendChart buckets={summary.buckets} providers={providerRows} height={240} />
                    )}
                  </ChartCard>
                </section>

                {/* Row 2 — quick overview LEFT · day×hour heatmap RIGHT */}
                <section aria-label="Quick overview and heatmap" className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)]">
                  <UsageQuickOverview
                    stats={quickStats}
                    note={providerFilter ? "Heatmap covers all providers — per-provider heatmaps are not persisted." : usageRangeMeta(range).tooltip}
                  />
                  <ChartCard title="Activity heatmap" note="day × hour">
                    <UsageHeatmap heatmap={summary.heatmap} metric={metric} />
                  </ChartCard>
                </section>

                {/* Row 3 — full-width Thinking / Input / Cache read / Output mix strip */}
                {isCost ? (
                  <UsageTokenMixBar
                    title="Cost mix by provider"
                    note="harnesses do not report per-token-category USD — honest provider cost share"
                    segments={costMixSegments}
                    emptyNote="No provider reported USD cost in this window — cost data is never estimated."
                  />
                ) : (
                  <UsageTokenMixBar
                    title="Thinking / Input / Cache read / Output"
                    note="share of reported tokens — cache read is additive on top of input"
                    segments={tokenMixSegments}
                    emptyNote="No token categories reported in this window — nothing is fabricated."
                  />
                )}

                {/* Row 4 — full-width searchable/sortable breakdown */}
                <section aria-label="Full breakdown">
                  <UsageSectionTitle>Full breakdown</UsageSectionTitle>
                  <UsageBreakdownTable
                    summary={summary}
                    metric={metric}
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

        {/* ---- Limits view (Accumulated sub-tab + Accounts & Context sub-tab + privacy toggle) ---- */}
        {tab === "limits" ? (
          <BlockErrorBoundary key="limits" label="Could not render Limits usage view">
          <div role="tabpanel" id="usage-panel-limits" aria-labelledby="usage-metric-limits" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5"
                role="tablist"
                aria-label="Limits view"
              >
                {([["accumulated", "Accumulated"], ["accounts", "Accounts & Context"]] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={limitsSubTab === id}
                    onClick={() => setLimitsSubTab(id)}
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      limitsSubTab === id
                        ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2.5">
                {discoveringLimits ? (
                  <span className="text-[11px] text-[var(--subtle-foreground)]" role="status">
                    Refreshing provider limits…
                  </span>
                ) : null}
                <Button
                  variant="secondary"
                  size="xs"
                  aria-pressed={hideSensitive}
                  onClick={toggleHideSensitive}
                  title={hideSensitive ? "Show emails and account details" : "Hide emails and account details"}
                >
                  {hideSensitive ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>{hideSensitive ? "Show details" : "Hide details"}</span>
                </Button>
              </div>
            </div>

            {limitsSubTab === "accumulated" ? (
              <AccumulatedLimitsView profiles={profiles} hideSensitive={hideSensitive} nowMs={nowMs} />
            ) : (
              <div className="flex flex-col gap-5">
                <UsageKpiStrip items={limitsKpis} />
                <section aria-label="Provider accounts and quotas">
                  <UsageSectionTitle>Provider Accounts &amp; Quotas</UsageSectionTitle>
                  <QuotaCards profiles={profiles} hideSensitive={hideSensitive} nowMs={nowMs} />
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
              </div>
            )}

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