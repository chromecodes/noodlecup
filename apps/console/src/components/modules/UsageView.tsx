import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { BrowserUsageSummary, ProfileRecord, ThreadRecord } from "@noodlecup/domain";
import { api, parseQuota, type ThreadContext } from "../../api.js";
import { formatTokens } from "../../lib/format.js";
import { cn } from "../../lib/cn.js";
import { ContextDonut } from "../ContextDonut.js";
import { ProviderIcon } from "../ProviderIcon.js";
import { Button } from "../ui/button.js";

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

/** Compact byte formatter for the browser-agent transfer stat. */
function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function BrowserStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2.5" title={title}>
      <div className="text-[11px] text-[var(--subtle-foreground)]">{label}</div>
      <div className="mt-0.5 font-mono text-sm tabular-nums text-[var(--foreground)]">{value}</div>
    </div>
  );
}

function QuotaBar({ usedPct }: { usedPct: number }) {
  const clamped = Math.min(100, Math.max(0, usedPct));
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-recessed)]" role="img" aria-label={`Quota ${Math.round(clamped)}% used`}>
      <div
        className={cn(
          "h-full rounded-full transition-all",
          clamped >= 90 ? "bg-[var(--destructive)]" : clamped >= 80 ? "bg-[var(--warning)]" : "bg-[var(--primary)]",
        )}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

/**
 * Usage module: provider quota cards (`parseQuota`, honest
 * "Quota not reported" when a harness does not report) plus a per-thread
 * context table reusing `ContextDonut`. Estimated values always carry a
 * `~` prefix — nothing here fabricates a number.
 */
export function UsageView({
  profiles,
  threads,
  threadContexts: seededContexts = {},
  openThread,
  onOpenThread,
  refreshAll,
}: UsageViewProps) {
  const open = onOpenThread ?? openThread;
  const [contexts, setContexts] = useState<Record<string, ThreadContext>>(() => ({ ...seededContexts }));
  const [loading, setLoading] = useState(false);
  const [browserUsage, setBrowserUsage] = useState<BrowserUsageSummary | null>(null);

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
    setLoading(true);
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
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadIdsKey]);

  useEffect(() => {
    void loadContexts();
  }, [loadContexts]);

  const handleRefresh = () => {
    void loadContexts();
    void loadBrowserUsage();
    void refreshAll?.();
  };

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  const sortedThreads = useMemo(
    () => [...threads].sort((a, b) => b.updatedAt - a.updatedAt),
    [threads],
  );

  const aggregate = useMemo(() => {
    let reported = 0;
    let estimated = 0;
    let unknown = 0;
    for (const t of threads) {
      const ctx = contexts[t.id];
      if (!ctx || (ctx.usedPct === null && ctx.usedTokens === null)) unknown += 1;
      else if (ctx.estimated) estimated += 1;
      else reported += 1;
    }
    const quotasReported = profiles.filter((p) => parseQuota(p) !== null).length;
    return { reported, estimated, unknown, quotasReported };
  }, [threads, contexts, profiles]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="mx-auto w-full max-w-5xl px-5 py-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h1 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Usage</h1>
          <Button variant="secondary" size="sm" onClick={handleRefresh} disabled={loading}>
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            <span>Refresh</span>
          </Button>
        </div>

        <section aria-label="Browser agent usage" className="mb-6">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">
            Browser Agent (this session)
            <span className="ml-2 font-normal text-[var(--subtle-foreground)]">
              lightweight counters — reset when the server restarts
            </span>
          </h2>
          {browserUsage === null ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-4 text-center text-xs text-[var(--muted-foreground)]">
              Browser agent stats unavailable.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <BrowserStat label="Tool calls" value={browserUsage.toolCalls.toLocaleString("en")} title="Browser tool calls + forwarded UI input this session" />
              <BrowserStat label="Screencast frames" value={browserUsage.frames.toLocaleString("en")} title="Frames streamed to open browser panels" />
              <BrowserStat label="Screenshots" value={browserUsage.screenshots.toLocaleString("en")} title="Frame captures (including screencast frames)" />
              <BrowserStat label="Open sessions" value={String(browserUsage.openSessions)} title="Currently registered browser sessions" />
              <BrowserStat
                label="Transferred"
                value={formatBytes(browserUsage.bytesTransferred)}
                title="Estimated screencast bytes sent this session"
              />
            </div>
          )}
        </section>

        <section aria-label="Provider accounts and quotas" className="mb-6">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">
            Provider Accounts &amp; Quotas
          </h2>
          {profiles.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
              No provider accounts yet.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {profiles.map((profile) => {
                const quota = parseQuota(profile);
                return (
                  <div
                    key={profile.id}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3.5"
                  >
                    <div className="flex items-center gap-2">
                      <ProviderIcon harnessId={profile.harnessId} className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--foreground)]" title={profile.name}>
                        {profile.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--subtle-foreground)]">{profile.status}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--subtle-foreground)]">
                      {[profile.accountLabel, profile.planLabel].filter(Boolean).join(" · ") || profile.harnessId}
                    </div>
                    {quota ? (
                      <div className="mt-2.5">
                        <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                          <span>Quota</span>
                          <span className="font-mono tabular-nums">{Math.round(quota.usedPct)}% used</span>
                        </div>
                        <QuotaBar usedPct={quota.usedPct} />
                        {quota.summary ? (
                          <div className="mt-1 truncate text-[11px] text-[var(--subtle-foreground)]" title={quota.summary}>
                            {quota.summary}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="mt-2.5 text-[11px] text-[var(--subtle-foreground)]">Quota not reported</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section aria-label="Thread context usage" className="mb-6">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">
            Thread Context Usage
          </h2>
          {sortedThreads.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
              No threads yet.
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[11px] text-[var(--subtle-foreground)]">
                    <th scope="col" className="px-3 py-2 font-medium">Thread</th>
                    <th scope="col" className="hidden px-3 py-2 font-medium sm:table-cell">Model</th>
                    <th scope="col" className="px-3 py-2 font-medium">Context</th>
                    <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Last compacted</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedThreads.map((thread) => {
                    const ctx = contexts[thread.id];
                    const usedPct = ctx?.usedPct ?? null;
                    const estimated = ctx?.estimated === true;
                    const prefix = estimated ? "~" : "";
                    const usageLabel =
                      ctx && (ctx.usedTokens !== null || usedPct !== null)
                        ? `${prefix}${formatTokens(ctx.usedTokens)}${ctx.limitTokens !== null ? ` / ${formatTokens(ctx.limitTokens)}` : ""}${usedPct !== null ? ` (${prefix}${Math.round(usedPct)}%)` : ""}`
                        : "—";
                    const profile = profileById.get(thread.profileId);
                    return (
                      <tr
                        key={thread.id}
                        onClick={() => open(thread.id)}
                        className="cursor-pointer border-b border-[var(--border-hairline)] transition last:border-b-0 hover:bg-[var(--state-hover)]"
                        title={thread.title}
                      >
                        <td className="max-w-[280px] px-3 py-2">
                          <span className="flex items-center gap-2">
                            <ProviderIcon harnessId={profile?.harnessId} className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                            <span className="min-w-0 truncate font-medium text-[var(--foreground)]">{thread.title}</span>
                          </span>
                        </td>
                        <td className="hidden max-w-[180px] truncate px-3 py-2 text-[var(--muted-foreground)] sm:table-cell">
                          {thread.model ?? profile?.defaultModel ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-[var(--muted-foreground)]">
                          <span className="inline-flex items-center gap-1.5">
                            <ContextDonut pct={usedPct} label={usedPct !== null ? `Context ${prefix}${Math.round(usedPct)}% used` : "Context not reported"} />
                            <span className="font-mono tabular-nums">{usageLabel}</span>
                          </span>
                        </td>
                        <td className="hidden px-3 py-2 text-[var(--subtle-foreground)] tabular-nums md:table-cell">
                          {ctx?.lastCompactedAt ? new Date(ctx.lastCompactedAt).toLocaleString() : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-label="Aggregate summary">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">Aggregate Summary</h2>
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-4 py-3 text-xs leading-relaxed text-[var(--muted-foreground)]">
            <p>
              Context: {aggregate.reported} thread{aggregate.reported === 1 ? "" : "s"} harness-reported,{" "}
              {aggregate.estimated} estimated (~), {aggregate.unknown} not reported. Quotas:{" "}
              {aggregate.quotasReported} of {profiles.length} provider{profiles.length === 1 ? "" : "s"} report a
              quota snapshot.
            </p>
            <p className="mt-1 text-[var(--subtle-foreground)]">
              Values prefixed with ~ are estimated from the conversation and model window — they are never presented
              as harness-reported.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
