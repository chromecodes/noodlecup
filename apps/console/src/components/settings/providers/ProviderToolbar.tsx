import { Plus, RefreshCw, Search } from "lucide-react";
import type { HarnessInfo } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";

/**
 * Providers workspace toolbar (blueprint §2.1 + §2.9): left — the section
 * title plus the honest status-count summary strip (`aria-live="polite"`);
 * right — search `Input`, harness filter via the `Select` primitive (never a
 * native select element), a "Refresh all" icon button with `aria-busy`
 * re-entry guard (T3 V1 pattern), and the section's primary "Add provider"
 * action. Wraps cleanly at 390px (controls drop to a second row).
 */
export function ProviderToolbar({
  title,
  summary,
  query,
  onQueryChange,
  harnessFilter,
  onHarnessFilterChange,
  harnesses,
  onRefreshAll,
  refreshingAll,
  onAdd,
}: {
  /** Section title shown beside the summary strip (e.g. "Providers"). */
  title: string;
  /** Honest status-count strip, e.g. "4 of 6 ready · 2 needs sign-in". */
  summary: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** `""` = all harnesses; otherwise a harnessId. */
  harnessFilter: string;
  onHarnessFilterChange: (harnessId: string) => void;
  harnesses: HarnessInfo[];
  onRefreshAll: () => void;
  refreshingAll: boolean;
  onAdd: () => void;
}) {
  const filterOptions = [
    { value: "", label: "All harnesses" },
    ...harnesses.map((h) => ({ value: h.harnessId, label: h.displayName })),
  ];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <div className="mr-auto flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 pr-2">
        <h2 className="text-sm font-semibold tracking-tight text-[var(--foreground)]">{title}</h2>
        <p aria-live="polite" className="truncate text-xs text-[var(--muted-foreground)]">
          {summary}
        </p>
      </div>
      <div className="relative w-full sm:w-52">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
          aria-hidden="true"
        />
        <Input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search providers…"
          aria-label="Search providers"
          className="w-full pl-8"
        />
      </div>
      <Select
        value={harnessFilter}
        onValueChange={(value) => onHarnessFilterChange(value ?? "")}
        items={toSelectItems(filterOptions)}
      >
        <SelectTrigger aria-label="Filter by harness" title="Filter accounts by harness" className="w-[150px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {filterOptions.slice(1).map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        variant="secondary"
        size="icon"
        aria-label="Refresh provider status"
        title="Refresh all provider status"
        disabled={refreshingAll}
        aria-busy={refreshingAll || undefined}
        onClick={onRefreshAll}
      >
        <RefreshCw className={cn("h-4 w-4", refreshingAll && "animate-spin")} aria-hidden="true" />
      </Button>
      <Button variant="default" size="md" onClick={onAdd}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        <span>Add provider</span>
      </Button>
    </div>
  );
}