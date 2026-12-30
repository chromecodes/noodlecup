import { useMemo, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Brain,
  Code2,
  Coins,
  FileText,
  KeyRound,
  RefreshCw,
  Search,
  Sparkles,
  UserCheck,
  Zap,
} from "lucide-react";
import type { BenchmarkSourceId, BenchmarkTaskKind } from "@noodlecup/domain";
import {
  benchmarkCreators,
  benchmarkSourceLabel,
  filterBenchmarkModels,
  formatBenchmarkAge,
  formatBenchmarkDate,
  formatBenchmarkNumber,
  formatBenchmarkSeconds,
  formatBenchmarkTokens,
  formatBenchmarkUsdPer1m,
  sortBenchmarkModels,
  type BenchmarkSortDir,
  type BenchmarkSortKey,
} from "../../../lib/benchmarks.js";
import { cn } from "../../../lib/cn.js";
import { CopyButton } from "../../CopyButton.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import { Input } from "../../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../../ui/select.js";
import { ArtificialAnalysisKeyDialog } from "./ArtificialAnalysisKeyDialog.js";
import { ArtificialAnalysisLiveTab } from "./ArtificialAnalysisLiveTab.js";
import { BENCHMARK_TABS, useBenchmarks } from "./BenchmarksContext.js";

const SORT_OPTIONS: ReadonlyArray<{ value: BenchmarkSortKey; label: string }> = [
  { value: "intelligenceIndex", label: "Intelligence Index" },
  { value: "codingIndex", label: "Coding Index" },
  { value: "agenticIndex", label: "Agentic Index" },
  { value: "outputTokensPerSec", label: "Speed (tok/s)" },
  { value: "ttftSeconds", label: "TTFT (latency)" },
  { value: "inputPricePer1m", label: "Input $/1M" },
  { value: "outputPricePer1m", label: "Output $/1M" },
  { value: "contextWindow", label: "Context window" },
  { value: "name", label: "Model name" },
  { value: "creator", label: "Creator" },
];

const TASK_META: Record<
  BenchmarkTaskKind,
  { title: string; subtitle: string; icon: typeof Code2 }
> = {
  coding: { title: "Coding", subtitle: "Code generation & editing", icon: Code2 },
  reasoning: { title: "Reasoning", subtitle: "General intelligence", icon: Brain },
  fast: { title: "Fast", subtitle: "Highest output throughput", icon: Zap },
  budget: { title: "Budget", subtitle: "Lowest output token cost", icon: Coins },
  long_context: { title: "Long Context", subtitle: "Largest token window", icon: FileText },
};

const ALL_TASK_KINDS: readonly BenchmarkTaskKind[] = ["coding", "reasoning", "fast", "budget", "long_context"];

function formatSuggestionMetric(taskKind: BenchmarkTaskKind, value: number): string {
  if (taskKind === "budget") return formatBenchmarkUsdPer1m(value);
  if (taskKind === "long_context") return `${formatBenchmarkTokens(value)} tokens`;
  if (taskKind === "fast") return `${formatBenchmarkNumber(value, 1)} tok/s`;
  return formatBenchmarkNumber(value, 1);
}

/**
 * Workspace Top Bar slot for the Benchmarks module.
 */
export function BenchmarksWorkspaceHeaderSlot() {
  const { sources, aaKeyConfigured, loading, refreshing, reload, setKeyDialogOpen, data, nowMs } = useBenchmarks();

  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 px-3 py-1 md:flex-nowrap">
      <span className="shrink-0 text-[13px] font-semibold tracking-tight text-[var(--foreground)]">
        Benchmarks
      </span>
      <div className="hidden min-w-0 items-center gap-1.5 overflow-x-auto sm:flex">
        {sources.map((src) => (
          <Badge
            key={src.source}
            variant={src.ok ? "success" : src.requiresKey && !src.keyConfigured ? "warning" : "destructive"}
            title={src.error ?? undefined}
          >
            {benchmarkSourceLabel(src.source)}:{" "}
            {src.ok ? `${src.modelCount}` : src.requiresKey && !src.keyConfigured ? "Key optional" : "Error"}
          </Badge>
        ))}
        {data?.fetchedAt ? (
          <span className="shrink-0 text-[10.5px] text-[var(--subtle-foreground)]">
            {formatBenchmarkAge(data.fetchedAt, nowMs)}
          </span>
        ) : null}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button variant="outline" size="sm" onClick={() => setKeyDialogOpen(true)}>
          <KeyRound className="h-3.5 w-3.5" aria-hidden />
          <span className="hidden sm:inline">{aaKeyConfigured ? "API Key ✓" : "API Key"}</span>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={loading || refreshing}
          onClick={() => void reload(true)}
          aria-label="Refresh benchmarks"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} aria-hidden />
          <span className="hidden sm:inline">{refreshing ? "Refreshing…" : "Refresh"}</span>
        </Button>
      </div>
    </div>
  );
}

/**
 * Main workspace slot for the Benchmarks module.
 */
export function BenchmarksView() {
  const { tab, setTab, error } = useBenchmarks();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Compact tab bar on narrow viewports where the Module Nav Column is collapsed */}
      <div
        role="tablist"
        aria-label="Benchmarks tabs"
        className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] px-3 py-1.5 md:hidden"
      >
        {BENCHMARK_TABS.map((item) => {
          const selected = item.id === tab;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setTab(item.id)}
              className={cn(
                "shrink-0 cursor-pointer rounded-md px-2.5 py-1 text-[11.5px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                selected
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
            >
              {item.shortLabel}
            </button>
          );
        })}
      </div>

      {error && tab !== "live" ? (
        <div className="px-4 pt-3">
          <Alert variant="destructive">{error}</Alert>
        </div>
      ) : null}

      {tab === "leaderboard" ? <LeaderboardTab /> : null}
      {tab === "suggestions" ? <SuggestionsTab /> : null}
      {tab === "live" ? <ArtificialAnalysisLiveTab active={tab === "live"} /> : null}
      {tab === "local" ? <LocalRunsTab /> : null}

      <ArtificialAnalysisKeyDialog />
    </div>
  );
}

function LeaderboardTab() {
  const {
    data,
    sources,
    aaKeyConfigured,
    loading,
    matchedModelIds,
    matchedProfilesByModelId,
    setKeyDialogOpen,
  } = useBenchmarks();

  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<BenchmarkSourceId | "all">("all");
  const [creatorFilter, setCreatorFilter] = useState<string>("all");
  const [matchedOnly, setMatchedOnly] = useState(false);
  const [sortKey, setSortKey] = useState<BenchmarkSortKey>(() =>
    aaKeyConfigured ? "intelligenceIndex" : "contextWindow",
  );
  const [sortDir, setSortDir] = useState<BenchmarkSortDir>("desc");

  const models = data?.models ?? [];
  const creators = useMemo(() => benchmarkCreators(models), [models]);

  const sourceOptions = useMemo(
    () => [
      { value: "all" as const, label: "All sources" },
      { value: "openrouter" as const, label: "OpenRouter" },
      { value: "artificial_analysis" as const, label: "Artificial Analysis" },
    ],
    [],
  );

  const creatorOptions = useMemo(
    () => [
      { value: "all", label: "All creators" },
      ...creators.map((c) => ({ value: c, label: c })),
    ],
    [creators],
  );

  const filtered = useMemo(
    () =>
      filterBenchmarkModels(models, {
        query,
        source: sourceFilter,
        creator: creatorFilter,
        matchedOnly,
        matchedModelIds,
      }),
    [models, query, sourceFilter, creatorFilter, matchedOnly, matchedModelIds],
  );

  const rows = useMemo(
    () => sortBenchmarkModels(filtered, sortKey, sortDir),
    [filtered, sortKey, sortDir],
  );

  const handleSortHeader = (key: BenchmarkSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "ttftSeconds" || key === "inputPricePer1m" || key === "outputPricePer1m" || key === "name" || key === "creator" ? "asc" : "desc");
    }
  };

  const renderSortIcon = (key: BenchmarkSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "desc" ? (
      <ArrowDown className="h-3 w-3 shrink-0" aria-hidden />
    ) : (
      <ArrowUp className="h-3 w-3 shrink-0" aria-hidden />
    );
  };

  const failedSources = sources.filter((s) => !s.ok && !(s.requiresKey && !s.keyConfigured));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      {!aaKeyConfigured ? (
        <Alert variant="info" className="items-center justify-between gap-3">
          <span>
            Showing live zero-key data from OpenRouter. Add a free Artificial Analysis API key to unlock Intelligence
            Index, Coding Index, output speed (tok/s), and latency (TTFT).
          </span>
          <Button variant="outline" size="xs" onClick={() => setKeyDialogOpen(true)}>
            Add API Key
          </Button>
        </Alert>
      ) : null}

      {failedSources.map((src) => (
        <Alert key={src.source} variant="warning">
          {benchmarkSourceLabel(src.source)}: {src.error ?? "source unavailable"}
        </Alert>
      ))}

      {/* Filter & sort bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models, slugs, creators…"
            aria-label="Search benchmark models"
            className="h-8 w-full pl-8 text-xs"
          />
        </div>

        <div className="w-[160px]">
          <Select
            value={sourceFilter}
            items={toSelectItems(sourceOptions)}
            onValueChange={(next) => {
              if (next === "all" || next === "openrouter" || next === "artificial_analysis") {
                setSourceFilter(next);
              }
            }}
          >
            <SelectTrigger aria-label="Filter by source" className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sourceOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="w-[160px]">
          <Select
            value={creatorFilter}
            items={toSelectItems(creatorOptions)}
            onValueChange={(next) => {
              if (typeof next === "string") setCreatorFilter(next);
            }}
          >
            <SelectTrigger aria-label="Filter by creator" className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {creatorOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="w-[170px]">
          <Select
            value={sortKey}
            items={toSelectItems(SORT_OPTIONS)}
            onValueChange={(next) => {
              if (typeof next === "string") setSortKey(next as BenchmarkSortKey);
            }}
          >
            <SelectTrigger aria-label="Sort models by" className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          variant="outline"
          size="icon"
          aria-label={`Sort direction: ${sortDir === "desc" ? "descending" : "ascending"}`}
          title={sortDir === "desc" ? "Descending (click for ascending)" : "Ascending (click for descending)"}
          onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
        >
          {sortDir === "desc" ? <ArrowDown className="h-3.5 w-3.5" aria-hidden /> : <ArrowUp className="h-3.5 w-3.5" aria-hidden />}
        </Button>

        <Button
          variant={matchedOnly ? "default" : "outline"}
          size="sm"
          className="h-8"
          aria-pressed={matchedOnly}
          onClick={() => setMatchedOnly((v) => !v)}
        >
          <UserCheck className="h-3.5 w-3.5" aria-hidden />
          Matched ({matchedModelIds.size})
        </Button>
      </div>

      {/* Results count */}
      <div className="flex items-center justify-between text-[11px] text-[var(--subtle-foreground)]">
        <span>
          Showing {rows.length} of {models.length} model{models.length === 1 ? "" : "s"}
          {matchedOnly ? " matched to your profiles" : ""}
        </span>
        <span>Missing metrics render as — (nulls always sort last)</span>
      </div>

      {/* Leaderboard table */}
      <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)]">
        {loading && models.length === 0 ? (
          <div className="flex h-48 items-center justify-center text-xs text-[var(--muted-foreground)]">
            Fetching live public benchmark feeds…
          </div>
        ) : rows.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-[var(--muted-foreground)]">
            <p>
              {models.length === 0
                ? "No benchmark models returned by the configured sources."
                : "No models match the active filters."}
            </p>
            {matchedOnly ? (
              <Button variant="outline" size="xs" onClick={() => setMatchedOnly(false)}>
                Show all models
              </Button>
            ) : null}
          </div>
        ) : (
          <table className="w-full min-w-[940px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--background)] text-[10.5px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
              <tr>
                <SortableTh label="Model" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("name")} />
                <SortableTh label="Creator" sortKey="creator" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("creator")} />
                <th className="px-3 py-2">Source</th>
                <SortableTh label="Intel" align="right" sortKey="intelligenceIndex" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("intelligenceIndex")} />
                <SortableTh label="Coding" align="right" sortKey="codingIndex" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("codingIndex")} />
                <SortableTh label="Agentic" align="right" sortKey="agenticIndex" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("agenticIndex")} />
                <SortableTh label="tok/s" align="right" sortKey="outputTokensPerSec" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("outputTokensPerSec")} />
                <SortableTh label="TTFT" align="right" sortKey="ttftSeconds" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("ttftSeconds")} />
                <SortableTh label="In $/1M" align="right" sortKey="inputPricePer1m" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("inputPricePer1m")} />
                <SortableTh label="Out $/1M" align="right" sortKey="outputPricePer1m" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("outputPricePer1m")} />
                <SortableTh label="Context" align="right" sortKey="contextWindow" activeKey={sortKey} dir={sortDir} onSort={handleSortHeader} icon={renderSortIcon("contextWindow")} />
                <th className="px-3 py-2 text-right">Released</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {rows.map((model) => {
                const matchedProfile = matchedProfilesByModelId.get(model.id) ?? null;
                return (
                  <tr
                    key={`${model.source}:${model.id}`}
                    className="transition hover:bg-[var(--state-hover)]"
                  >
                    <td className="max-w-[280px] px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium text-[var(--foreground)]" title={model.name}>
                          {model.name}
                        </span>
                        {matchedProfile ? (
                          <Badge variant="accent" title={`Matches profile: ${matchedProfile.name}`}>
                            <UserCheck className="h-2.5 w-2.5" aria-hidden />
                            {matchedProfile.name}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[10px] text-[var(--subtle-foreground)]" title={model.id}>
                        {model.id}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[var(--muted-foreground)]">
                      {model.creator ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant={model.source === "artificial_analysis" ? "success" : "muted"}>
                        {benchmarkSourceLabel(model.source)}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--foreground)]">
                      {formatBenchmarkNumber(model.intelligenceIndex, 1)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--foreground)]">
                      {formatBenchmarkNumber(model.codingIndex, 1)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--foreground)]">
                      {formatBenchmarkNumber(model.agenticIndex, 1)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--foreground)]">
                      {formatBenchmarkNumber(model.outputTokensPerSec, 1)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--muted-foreground)]">
                      {formatBenchmarkSeconds(model.ttftSeconds)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--muted-foreground)]">
                      {formatBenchmarkUsdPer1m(model.inputPricePer1m)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--muted-foreground)]">
                      {formatBenchmarkUsdPer1m(model.outputPricePer1m)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[var(--muted-foreground)]">
                      {formatBenchmarkTokens(model.contextWindow)}
                    </td>
                    <td className="px-3 py-2 text-right text-[11px] text-[var(--subtle-foreground)]">
                      {formatBenchmarkDate(model.releaseDate)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function SortableTh({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
  icon,
  align = "left",
}: {
  label: string;
  sortKey: BenchmarkSortKey;
  activeKey: BenchmarkSortKey;
  dir: BenchmarkSortDir;
  onSort: (key: BenchmarkSortKey) => void;
  icon: React.ReactNode;
  align?: "left" | "right";
}) {
  const active = sortKey === activeKey;
  return (
    <th
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className={cn("whitespace-nowrap px-3 py-2", align === "right" && "text-right")}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 uppercase transition hover:text-[var(--foreground)]",
          align === "right" && "ml-auto",
          active && "text-[var(--foreground)]",
        )}
      >
        <span>{label}</span>
        {icon}
      </button>
    </th>
  );
}

function SuggestionsTab() {
  const { recommendations, unavailableKinds, loading, aaKeyConfigured, setKeyDialogOpen, moduleCtx } = useBenchmarks();

  const recByKind = useMemo(
    () => new Map(recommendations.map((r) => [r.taskKind, r])),
    [recommendations],
  );
  const unavailableByKind = useMemo(
    () => new Map(unavailableKinds.map((u) => [u.taskKind, u])),
    [unavailableKinds],
  );

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
              <Sparkles className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden />
              Data-Driven Model Suggestions
            </h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Ranked strictly from live non-null metrics and matched against your {moduleCtx.profiles.length} configured
              profile{moduleCtx.profiles.length === 1 ? "" : "s"}. Unavailable criteria never fall back to guesses.
            </p>
          </div>
          {!aaKeyConfigured ? (
            <Button variant="outline" size="sm" onClick={() => setKeyDialogOpen(true)}>
              <KeyRound className="h-3.5 w-3.5" aria-hidden />
              Add Artificial Analysis Key
            </Button>
          ) : null}
        </div>

        {loading && recommendations.length === 0 && unavailableKinds.length === 0 ? (
          <div className="flex h-40 items-center justify-center text-xs text-[var(--muted-foreground)]">
            Computing suggestions from live benchmark feeds…
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {ALL_TASK_KINDS.map((kind) => {
              const meta = TASK_META[kind];
              const Icon = meta.icon;
              const rec = recByKind.get(kind) ?? null;
              const unavailable = unavailableByKind.get(kind) ?? null;

              return (
                <Card key={kind} className="flex flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--background)] text-[var(--muted-foreground)]">
                        <Icon className="h-3.5 w-3.5" aria-hidden />
                      </span>
                      <div>
                        <div className="text-[13px] font-semibold text-[var(--foreground)]">{meta.title}</div>
                        <div className="text-[11px] text-[var(--subtle-foreground)]">{meta.subtitle}</div>
                      </div>
                    </div>
                    {rec ? (
                      <Badge variant={rec.source === "artificial_analysis" ? "success" : "muted"}>
                        {benchmarkSourceLabel(rec.source)}
                      </Badge>
                    ) : (
                      <Badge variant="warning">Unavailable</Badge>
                    )}
                  </div>

                  {rec ? (
                    <div className="flex flex-1 flex-col gap-2">
                      <div>
                        <div className="text-sm font-semibold text-[var(--foreground)]">{rec.modelName}</div>
                        <div className="truncate font-mono text-[10.5px] text-[var(--subtle-foreground)]">
                          {rec.creator ? `${rec.creator} · ` : ""}
                          {rec.modelId}
                        </div>
                      </div>
                      <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-2.5 py-2">
                        <div className="text-[10px] tracking-wide text-[var(--subtle-foreground)] uppercase">
                          {rec.metricLabel}
                        </div>
                        <div className="font-mono text-base font-semibold text-[var(--foreground)]">
                          {formatSuggestionMetric(rec.taskKind, rec.metricValue)}
                        </div>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-[var(--muted-foreground)]">{rec.reason}</p>
                      <div className="mt-auto pt-1">
                        {rec.matchedProfileName ? (
                          <Badge variant="accent">
                            <UserCheck className="h-3 w-3" aria-hidden />
                            Matched profile: {rec.matchedProfileName}
                          </Badge>
                        ) : (
                          <Badge variant="outline">Not in current profiles</Badge>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-1 flex-col gap-2">
                      <p className="text-xs leading-relaxed text-[var(--warning-text)]">
                        {unavailable?.reason ?? "No fetched source reports the metric required for this criterion."}
                      </p>
                      {!aaKeyConfigured && (kind === "coding" || kind === "reasoning" || kind === "fast") ? (
                        <div className="mt-auto pt-1">
                          <Button variant="outline" size="xs" onClick={() => setKeyDialogOpen(true)}>
                            <KeyRound className="h-3 w-3" aria-hidden />
                            Configure AA Key
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function LocalRunsTab() {
  const blueprintPath = "docs/brainstorm-quota-benchmark-blueprint.md";
  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-2xl">
        <Card className="space-y-4 p-5">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--background)] text-[var(--muted-foreground)]">
              <Activity className="h-4 w-4" aria-hidden />
            </span>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--foreground)]">Local Runs & Telemetry Heatmap</h2>
                <Badge variant="outline">Planned · 0.2.5</Badge>
              </div>
              <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                Passive 24×7 local TTFT, output tok/s, and 429 rate-limit telemetry collection is not implemented yet.
                No placeholder charts or synthetic runs are shown here.
              </p>
            </div>
          </div>

          <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-[var(--foreground)]">Design Blueprint</div>
                <code className="block truncate font-mono text-[11px] text-[var(--muted-foreground)]">
                  {blueprintPath}
                </code>
              </div>
              <CopyButton text={blueprintPath} label="Copy path" showLabel />
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
