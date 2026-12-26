import { Plus, RefreshCw, Search } from "lucide-react";
import type { HarnessInfo } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";

/**
 * Providers section toolbar (blueprint §2.1): search Input, harness filter
 * via the `Select` primitive (never a native select element), a "Refresh all"
 * icon button with `aria-busy` re-entry guard (T3 V1 pattern), and the
 * section's primary "Add provider" action. Wraps cleanly at 390px.
 */
export function ProviderToolbar({
  query,
  onQueryChange,
  harnessFilter,
  onHarnessFilterChange,
  harnesses,
  onRefreshAll,
  refreshingAll,
  onAdd,
}: {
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
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <div className="relative min-w-[170px] flex-1">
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
        <SelectTrigger aria-label="Filter by harness" title="Filter accounts by harness" className="w-[160px]">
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