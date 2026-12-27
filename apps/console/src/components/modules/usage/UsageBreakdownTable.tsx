import { useMemo, useState } from "react";
import type { ProfileRecord, UsageSummary } from "@noodlecup/domain";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { formatCostUsd, formatTokens } from "../../../lib/format.js";
import { cn } from "../../../lib/cn.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Input } from "../../ui/input.js";
import { filterBreakdownRows, isLocalUsageThread, sortBreakdownRows, type UsageMetric } from "../../../lib/usageAnalytics.js";

type SubTab = "thread" | "model" | "provider";

interface Column {
  key: string;
  label: string;
  numeric?: boolean;
  className?: string;
}

const THREAD_COLUMNS: Column[] = [
  { key: "title", label: "Thread" },
  { key: "model", label: "Model", className: "hidden md:table-cell" },
  { key: "provider", label: "Provider", className: "hidden sm:table-cell" },
  { key: "inputTokens", label: "Input", numeric: true },
  { key: "outputTokens", label: "Output", numeric: true },
  { key: "totalTokens", label: "Total", numeric: true },
  { key: "costUsd", label: "Cost", numeric: true },
  { key: "eventCount", label: "Turns", numeric: true },
  { key: "lastEventAt", label: "Last activity", numeric: true, className: "hidden lg:table-cell" },
];

const MODEL_COLUMNS: Column[] = [
  { key: "model", label: "Model" },
  { key: "harnessId", label: "Harness" },
  { key: "inputTokens", label: "Input", numeric: true },
  { key: "outputTokens", label: "Output", numeric: true },
  { key: "totalTokens", label: "Total", numeric: true },
  { key: "costUsd", label: "Cost", numeric: true },
  { key: "eventCount", label: "Turns", numeric: true },
];

const PROVIDER_COLUMNS: Column[] = [
  { key: "profileName", label: "Provider" },
  { key: "harnessId", label: "Harness" },
  { key: "accountLabel", label: "Account", className: "hidden sm:table-cell" },
  { key: "inputTokens", label: "Input", numeric: true },
  { key: "outputTokens", label: "Output", numeric: true },
  { key: "totalTokens", label: "Total", numeric: true },
  { key: "costUsd", label: "Cost", numeric: true },
  { key: "eventCount", label: "Turns", numeric: true },
  { key: "threadCount", label: "Threads", numeric: true },
];

function defaultSortFor(subTab: SubTab, metric: UsageMetric): { key: string; dir: "asc" | "desc" } {
  if (subTab === "thread") return { key: "lastEventAt", dir: "desc" };
  return metric === "cost" ? { key: "costUsd", dir: "desc" } : { key: "totalTokens", dir: "desc" };
}

/**
 * Full Breakdown (Tokens + Cost tabs): By Thread / By Model / By Provider
 * with search and sortable numeric columns. Thread rows open the thread.
 * Unreported fields render as an honest "—" — never a guessed zero.
 */
export function UsageBreakdownTable({
  summary,
  metric,
  profiles,
  onOpenThread,
  filterProfileId,
}: {
  summary: UsageSummary;
  metric: UsageMetric;
  profiles: readonly ProfileRecord[];
  onOpenThread: (threadId: string) => void;
  /** Provider filter id from the header (null = all providers). */
  filterProfileId: string | null;
}) {
  const [subTab, setSubTab] = useState<SubTab>("thread");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>(() => defaultSortFor("thread", metric));

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  const switchSubTab = (next: SubTab) => {
    setSubTab(next);
    setSort(defaultSortFor(next, metric));
  };

  const toggleSort = (key: string) => {
    setSort((cur) => (cur.key === key ? { key, dir: cur.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
  };

  const columns = subTab === "thread" ? THREAD_COLUMNS : subTab === "model" ? MODEL_COLUMNS : PROVIDER_COLUMNS;

  const rows = useMemo(() => {
    let base: Record<string, unknown>[];
    if (subTab === "thread") {
      base = summary.byThread
        .filter((r) => !filterProfileId || r.profileId === filterProfileId)
        .map((r) => ({
          ...r,
          provider: profileById.get(r.profileId)?.name ?? r.harnessId,
          modelLabel: r.model ?? "unknown",
        }));
    } else if (subTab === "model") {
      base = summary.byModel.map((r) => ({ ...r, modelLabel: r.model ?? "unknown" }));
    } else {
      base = summary.byProvider
        .filter((r) => !filterProfileId || r.profileId === filterProfileId)
        .map((r) => ({ ...r, accountLabel: r.accountLabel ?? "—" }));
    }
    const fields = subTab === "thread"
      ? ["title", "modelLabel", "provider", "harnessId"]
      : subTab === "model"
        ? ["modelLabel", "harnessId"]
        : ["profileName", "harnessId", "accountLabel"];
    const filtered = filterBreakdownRows(base, query, fields);
    const sortKey = (sort.key === "model" && subTab !== "thread" ? "modelLabel" : sort.key) as keyof (typeof base)[number] & string;
    return sortBreakdownRows(filtered, sortKey, sort.dir);
  }, [subTab, summary, query, sort, filterProfileId, profileById]);

  const metricNote =
    metric === "cost"
      ? "Costs stay blank when a harness does not report USD usage — values are never estimated."
      : "Token totals stay blank when a harness does not report them — nothing is guessed.";

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
        <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5" role="tablist" aria-label="Breakdown grouping">
          {([["thread", "By Thread"], ["model", "By Model"], ["provider", "By Provider"]] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={subTab === id}
              onClick={() => switchSubTab(id)}
              className={cn(
                "cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                subTab === id
                  ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {filterProfileId && subTab === "model" ? (
          <span className="text-[10px] text-[var(--subtle-foreground)]">Model breakdown spans all providers (models are not stored per provider).</span>
        ) : null}
        <div className="relative ml-auto w-44">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--subtle-foreground)]" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search breakdown…"
            aria-label="Search breakdown"
            className="h-7 w-full pl-7 text-xs"
          />
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] text-[11px] text-[var(--subtle-foreground)]">
              {columns.map((col) => {
                const active = sort.key === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                    className={cn("px-3 py-2 font-medium", col.className, col.numeric && "text-right")}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-0.5 transition hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] rounded",
                        active && "text-[var(--foreground)]",
                      )}
                    >
                      {col.label}
                      {active ? (sort.dir === "asc" ? <ArrowUp className="h-2.5 w-2.5" aria-hidden /> : <ArrowDown className="h-2.5 w-2.5" aria-hidden />) : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-3 py-6 text-center text-[11px] text-[var(--muted-foreground)]">
                  {query ? "No breakdown rows match the search." : "No rows in this window."}
                </td>
              </tr>
            ) : (
              rows.map((row, index) => {
                const r = row as any;
                const key = subTab === "thread" ? r.threadId : subTab === "model" ? `${r.model ?? "unknown"}:${r.harnessId}` : r.profileId;
                const isLocal = subTab === "thread" ? isLocalUsageThread(r) : subTab === "provider" ? r.origin === "local" : false;
                const clickable = subTab === "thread" && !isLocal;
                return (
                  <tr
                    key={`${key}:${index}`}
                    onClick={clickable ? () => onOpenThread(r.threadId) : undefined}
                    className={cn(
                      "border-b border-[var(--border-hairline)] transition last:border-b-0",
                      clickable && "cursor-pointer hover:bg-[var(--state-hover)]",
                    )}
                    title={clickable ? `Open thread: ${r.title}` : isLocal ? "Read-only local session (not imported into Noodlecup)" : undefined}
                  >
                    {subTab === "thread" ? (
                      <>
                        <td className="max-w-[260px] px-3 py-2">
                          <span className="flex items-center gap-1.5">
                            <ProviderIcon harnessId={r.harnessId} className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
                            <span className="min-w-0 truncate font-medium text-[var(--foreground)]">{r.title}</span>
                            <span
                              className={cn(
                                "shrink-0 rounded border px-1 py-0 text-[9px] font-medium uppercase tracking-wide",
                                isLocal
                                  ? "border-[var(--border-hairline)] bg-[var(--surface-recessed)] text-[var(--subtle-foreground)]"
                                  : "border-[var(--border-hairline)] text-[var(--muted-foreground)]",
                              )}
                            >
                              {isLocal ? "local" : "app"}
                            </span>
                          </span>
                        </td>
                        <td className="hidden max-w-[140px] truncate px-3 py-2 text-[var(--muted-foreground)] md:table-cell">{r.modelLabel}</td>
                        <td className="hidden max-w-[130px] truncate px-3 py-2 text-[var(--muted-foreground)] sm:table-cell">{r.provider}</td>
                      </>
                    ) : subTab === "model" ? (
                      <>
                        <td className="max-w-[180px] truncate px-3 py-2 font-medium text-[var(--foreground)]">{r.modelLabel}</td>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1.5 text-[var(--muted-foreground)]">
                            <ProviderIcon harnessId={r.harnessId} className="h-3 w-3 shrink-0" />
                            {r.harnessId}
                          </span>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="max-w-[200px] px-3 py-2">
                          <span className="flex items-center gap-1.5">
                            <ProviderIcon harnessId={r.harnessId} className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
                            <span className="min-w-0 truncate font-medium text-[var(--foreground)]">{r.profileName}</span>
                            {r.origin ? (
                              <span
                                className={cn(
                                  "shrink-0 rounded border px-1 py-0 text-[9px] font-medium uppercase tracking-wide",
                                  isLocal
                                    ? "border-[var(--border-hairline)] bg-[var(--surface-recessed)] text-[var(--subtle-foreground)]"
                                    : "border-[var(--border-hairline)] text-[var(--muted-foreground)]",
                                )}
                              >
                                {isLocal ? "local" : "app"}
                              </span>
                            ) : null}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-[var(--muted-foreground)]">{r.harnessId}</td>
                        <td className="hidden max-w-[130px] truncate px-3 py-2 text-[var(--muted-foreground)] sm:table-cell">{r.accountLabel}</td>
                      </>
                    )}
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--muted-foreground)]">{formatTokens(r.inputTokens)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--muted-foreground)]">{formatTokens(r.outputTokens)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--foreground)]">{formatTokens(r.totalTokens)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--foreground)]">{formatCostUsd(r.costUsd)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--muted-foreground)]">{r.eventCount}</td>
                    {subTab === "thread" ? (
                      <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[11px] tabular-nums text-[var(--subtle-foreground)] lg:table-cell">
                        {new Date(r.lastEventAt).toLocaleString()}
                      </td>
                    ) : null}
                    {subTab === "provider" ? (
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--muted-foreground)]">{r.threadCount}</td>
                    ) : null}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="border-t border-[var(--border-hairline)] px-3 py-2 text-[11px] text-[var(--subtle-foreground)]">
        {metricNote}
      </div>
    </div>
  );
}