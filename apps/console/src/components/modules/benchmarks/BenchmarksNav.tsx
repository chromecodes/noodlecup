import { Activity, Globe, KeyRound, RefreshCw, Sparkles, TableProperties } from "lucide-react";
import { benchmarkSourceLabel, formatBenchmarkAge } from "../../../lib/benchmarks.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { BENCHMARK_TABS, useBenchmarks, type BenchmarkTabId } from "./BenchmarksContext.js";

const TAB_ICONS: Record<BenchmarkTabId, typeof TableProperties> = {
  leaderboard: TableProperties,
  suggestions: Sparkles,
  live: Globe,
  local: Activity,
};

/**
 * Module Nav Column slot for Benchmarks: compact tab switcher, live source
 * health status, refresh button, and optional Artificial Analysis API key trigger.
 */
export function BenchmarksNav() {
  const {
    tab,
    setTab,
    data,
    sources,
    aaKeyConfigured,
    loading,
    refreshing,
    nowMs,
    reload,
    setKeyDialogOpen,
    recommendations,
  } = useBenchmarks();

  const modelCount = data?.models.length ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
      <nav aria-label="Benchmarks sections" className="flex flex-col gap-0.5">
        {BENCHMARK_TABS.map((item) => {
          const Icon = TAB_ICONS[item.id];
          const selected = item.id === tab;
          const badgeValue =
            item.id === "leaderboard" && modelCount > 0
              ? String(modelCount)
              : item.id === "suggestions" && recommendations.length > 0
                ? String(recommendations.length)
                : null;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={selected ? "page" : undefined}
              onClick={() => setTab(item.id)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                selected
                  ? "bg-[var(--surface-selected)] font-medium text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {badgeValue ? (
                <Badge variant="muted" className="font-mono text-[10px]">
                  {badgeValue}
                </Badge>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="flex flex-col gap-2">
        <span className="text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Sources
        </span>
        {sources.length === 0 ? (
          <p className="text-[11px] text-[var(--subtle-foreground)]">
            {loading ? "Fetching live sources…" : "No source status yet."}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {sources.map((src) => {
              const badgeVariant = src.ok
                ? "success"
                : src.requiresKey && !src.keyConfigured
                  ? "warning"
                  : "destructive";
              const badgeLabel = src.ok
                ? `${src.modelCount}`
                : src.requiresKey && !src.keyConfigured
                  ? "No key"
                  : "Error";
              return (
                <div
                  key={src.source}
                  className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[var(--foreground)]">
                      {benchmarkSourceLabel(src.source)}
                    </span>
                    <Badge variant={badgeVariant}>{badgeLabel}</Badge>
                  </div>
                  <div className="mt-1 truncate text-[10px] text-[var(--subtle-foreground)]">
                    {src.fetchedAt ? `Fetched ${formatBenchmarkAge(src.fetchedAt, nowMs)}` : src.requiresKey && !src.keyConfigured ? "Key optional" : "Not fetched"}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="mt-auto flex flex-col gap-1.5 border-t border-[var(--border-hairline)] pt-3">
        <Button
          variant="secondary"
          size="sm"
          className="w-full justify-start"
          disabled={loading || refreshing}
          onClick={() => void reload(true)}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} aria-hidden />
          {refreshing ? "Refreshing…" : "Refresh feeds"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start"
          onClick={() => setKeyDialogOpen(true)}
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden />
          {aaKeyConfigured ? "Manage AA Key" : "Set Artificial Analysis Key"}
        </Button>
      </div>
    </div>
  );
}
