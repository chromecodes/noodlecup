import { useMemo, useState } from "react";
import { Check, ChevronDown, Layers, LoaderCircle, Search, Star, StarOff } from "lucide-react";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { cn } from "../lib/cn.js";
import {
  EFFORT_LEVELS,
  availableEffortsForEntry,
  detectModelEffort,
  filterModels,
  flattenModels,
  mergeModelsForDisplay,
  resolveModelForEffort,
  uniqueHarnesses,
  type ModelEntry,
} from "../lib/models.js";
import {
  isProviderFavorite,
  providerFavoriteKey,
  readProviderFavorites,
  sortFavoritesFirst,
  toggleProviderFavorite,
  writeProviderFavorites,
} from "../lib/providerFavorites.js";
import { Badge } from "./ui/badge.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { ProviderIcon } from "./ProviderIcon.js";

const ALL_TAB = "all";

export function ModelSelector({
  profiles,
  activeProfileId,
  activeModel,
  discoveries,
  discoverLoading,
  effort,
  onOpenModelSelector,
  onSelectModel,
  onEffortChange,
}: {
  profiles: ProfileRecord[];
  activeProfileId: string | null;
  activeModel: string | null;
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  effort: string | null;
  onOpenModelSelector: () => void;
  onSelectModel: (selection: { profileId: string; model: string; effort: string | null }) => void;
  onEffortChange: (effort: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  /** Tier 1: ALL_TAB or a harnessId — one icon per unique provider. */
  const [providerTab, setProviderTab] = useState<string>(ALL_TAB);
  /** Tier 2: ALL_TAB or a specific profile.id (config). */
  const [configTab, setConfigTab] = useState<string>(ALL_TAB);
  const [query, setQuery] = useState("");
  /** Client-only favorite models (blueprint §5 P1-3): per-browser localStorage. */
  const [favorites, setFavorites] = useState<string[]>(() => readProviderFavorites());

  const entries = useMemo(() => flattenModels(profiles, discoveries), [profiles, discoveries]);
  const harnesses = useMemo(() => uniqueHarnesses(profiles), [profiles]);
  const configsForProvider = useMemo(
    () => (providerTab === ALL_TAB ? profiles : profiles.filter((profile) => profile.harnessId === providerTab)),
    [profiles, providerTab],
  );
  const visible = useMemo(
    () => filterModels(entries, { query, profileId: configTab, harnessId: providerTab }),
    [entries, query, configTab, providerTab],
  );
  const preferredConfigId = configTab === ALL_TAB ? null : configTab;
  const merged = useMemo(() => mergeModelsForDisplay(visible, preferredConfigId), [visible, preferredConfigId]);

  /** A merged row is favorite when any of its configs owns a favorite wire id. */
  const isRowFavorite = (row: (typeof merged)[number]): boolean =>
    row.configs.some((config) => isProviderFavorite(favorites, providerFavoriteKey(row.harnessId, config.modelId)));
  const toggleRowFavorite = (row: (typeof merged)[number]) => {
    const key = providerFavoriteKey(row.harnessId, row.primary.modelId);
    setFavorites((cur) => {
      const next = toggleProviderFavorite(cur, key);
      writeProviderFavorites(next);
      return next;
    });
  };
  // Favorites float to the top; everything else keeps discovery order (stable).
  const sortedMerged = sortFavoritesFirst(merged, isRowFavorite);

  const defaultModel = profiles.find((profile) => profile.id === activeProfileId)?.defaultModel ?? null;
  const effectiveModel = activeModel ?? defaultModel;

  /** Match a wire model ID to its canonical row (exact, base, or effort-variant ID). */
  const findEntry = (profileId: string | null, wireModel: string | null): ModelEntry | null => {
    if (!profileId || !wireModel) return null;
    return (
      entries.find(
        (entry) =>
          entry.profileId === profileId &&
          (entry.modelId === wireModel ||
            entry.baseModelId === wireModel ||
            detectModelEffort(entry, wireModel) !== null),
      ) ?? null
    );
  };

  const activeEntry = findEntry(activeProfileId, effectiveModel);
  const defaultEntry = findEntry(activeProfileId, defaultModel);

  // When the thread carries a variant-encoded wire model (e.g. `gemini-helium-high`)
  // but no explicit effort, infer the effort from the variant mapping so the
  // strip highlights it cleanly.
  const inferredEffort = activeEntry && effectiveModel ? detectModelEffort(activeEntry, effectiveModel) : null;
  const effectiveEffort: string | null = effort ?? inferredEffort;

  // Clean base label on the trigger + effort badge — never a redundant
  // `Gemini Helium (High)` next to a `[HIGH]` badge.
  const triggerLabel = activeModel
    ? (activeEntry?.label ?? activeModel)
    : defaultModel
      ? `Default (${defaultEntry?.label ?? defaultModel})`
      : "Default model";

  const anyDiscovering = profiles.some((profile) => discoverLoading.has(profile.id));
  const searching = query.trim().length > 0;

  // Effort pills: null means the active model is not effort-grouped, so every
  // standard pill stays enabled (pi/opencode-style models).
  const availableEfforts = activeEntry ? availableEffortsForEntry(activeEntry) : null;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      // Reopening highlights the user's current provider & config immediately.
      const activeProfile = profiles.find((profile) => profile.id === activeProfileId);
      setProviderTab(activeProfile?.harnessId ?? ALL_TAB);
      setConfigTab(activeProfileId ?? ALL_TAB);
      setQuery("");
      // Re-read favorites so stars set in Settings → Providers show up here.
      setFavorites(readProviderFavorites());
      onOpenModelSelector();
    }
  };

  const handleEffortPill = (level: (typeof EFFORT_LEVELS)[number]) => {
    if (activeEntry && availableEffortsForEntry(activeEntry) !== null) {
      // Grouped model: update BOTH the wire model (exact variant ID) and the
      // effort immediately, without closing the popover.
      const resolved = resolveModelForEffort(activeEntry, level.value);
      onSelectModel({ profileId: activeEntry.profileId, model: resolved.model, effort: resolved.effort });
      return;
    }
    onEffortChange(level.value);
  };

  const iconButtonClass = (active: boolean) =>
    cn(
      "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition",
      active
        ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
        : "border-transparent hover:bg-[var(--state-hover)]",
    );

  const configChipClass = (active: boolean) =>
    cn(
      "shrink-0 cursor-pointer rounded-lg border px-2 py-0.5 text-[11px] font-medium transition",
      active
        ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
        : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
    );

  // Clear empty-state message naming the current scope (config > provider > all).
  const scopeLabel =
    configTab !== ALL_TAB
      ? (profiles.find((profile) => profile.id === configTab)?.name ?? "this config")
      : providerTab !== ALL_TAB
        ? providerTab
        : "any provider";

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        aria-label="Select model"
        title="Choose model, provider profile, and effort"
        className={cn(
          "inline-flex h-8 max-w-[240px] min-w-0 cursor-pointer items-center gap-1.5 rounded-xl border border-transparent bg-transparent px-2.5 text-xs font-medium text-[var(--muted-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          open && "bg-[var(--state-hover)] text-[var(--foreground)]",
        )}
      >
        <span className="truncate">{triggerLabel}</span>
        {effectiveEffort ? (
          <Badge variant="outline" className="shrink-0 px-1 text-[10px] uppercase">
            {effectiveEffort}
          </Badge>
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
      </PopoverTrigger>

      <PopoverContent className="w-[380px] max-w-[calc(100vw-2rem)]">
        {/* Tier 1 — Provider icon list: icons ONLY, one per unique harnessId. */}
        <div className="flex h-10 items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] px-2">
          <button
            type="button"
            title="All providers"
            aria-label="All providers"
            onClick={() => {
              setProviderTab(ALL_TAB);
              setConfigTab(ALL_TAB);
            }}
            className={iconButtonClass(providerTab === ALL_TAB)}
          >
            <Layers className="h-4 w-4" />
          </button>
          {harnesses.map((harness) => {
            const discovering = harness.profiles.some((profile) => discoverLoading.has(profile.id));
            return (
              <button
                key={harness.harnessId}
                type="button"
                title={harness.harnessId}
                aria-label={harness.harnessId}
                onClick={() => {
                  setProviderTab(harness.harnessId);
                  setConfigTab(harness.profiles.length === 1 ? harness.profiles[0]!.id : ALL_TAB);
                }}
                className={iconButtonClass(providerTab === harness.harnessId)}
              >
                {discovering ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <ProviderIcon harnessId={harness.harnessId} className="h-4 w-4" />
                )}
              </button>
            );
          })}
        </div>

        {/* Tier 2 — Config name list: profile names for the selected provider. */}
        <div className="flex h-9 items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] px-2">
          {configsForProvider.length > 1 ? (
            <button
              type="button"
              onClick={() => setConfigTab(ALL_TAB)}
              className={configChipClass(configTab === ALL_TAB)}
            >
              All
            </button>
          ) : null}
          {configsForProvider.length === 1 ? (
            <button
              type="button"
              onClick={() => setConfigTab(configsForProvider[0]!.id)}
              className={configChipClass(configTab === configsForProvider[0]!.id || configTab === ALL_TAB)}
            >
              {configsForProvider[0]!.name}
            </button>
          ) : (
            configsForProvider.map((profile) => (
              <button
                key={profile.id}
                type="button"
                onClick={() => setConfigTab(profile.id)}
                className={configChipClass(configTab === profile.id)}
              >
                {profile.name}
              </button>
            ))
          )}
          {configsForProvider.length === 0 ? (
            <span className="text-[11px] text-[var(--subtle-foreground)]">No configs yet</span>
          ) : null}
        </div>

        {/* Tier 3 — Model name list: fixed height, merged per harnessId:baseModelId. */}
        <div className="h-[220px] overflow-y-auto p-1.5">
          {merged.length === 0 ? (
            anyDiscovering ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                <span>Discovering models…</span>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center">
                <span className="text-xs text-[var(--muted-foreground)]">
                  {searching ? "No models match your search." : `No models discovered for ${scopeLabel} yet.`}
                </span>
                {searching ? (
                  <span className="text-[11px] text-[var(--subtle-foreground)]">Try a different provider or model name.</span>
                ) : null}
              </div>
            )
          ) : (
            sortedMerged.map((row) => {
              const isActive =
                activeEntry !== null &&
                (configTab === ALL_TAB
                  ? row.configs.some((entry) => entry.key === activeEntry.key)
                  : row.primary.key === activeEntry.key);
              const rowFav = isRowFavorite(row);
              return (
                <div
                  key={row.key}
                  className={cn(
                    "flex w-full items-center gap-0.5 rounded-lg transition",
                    isActive ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      const resolved = resolveModelForEffort(row.primary, effectiveEffort);
                      onSelectModel({ profileId: row.primary.profileId, model: resolved.model, effort: resolved.effort });
                      setOpen(false);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    <span className="shrink-0 rounded border border-[var(--border-hairline)] px-1.5 py-0.5 text-[10px] text-[var(--subtle-foreground)]">
                      {row.configs.length > 1 ? `${row.configs.length} configs` : row.primary.profileName}
                    </span>
                    {isActive ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" /> : null}
                  </button>
                  <button
                    type="button"
                    aria-label={rowFav ? `Remove ${row.label} from favorites` : `Add ${row.label} to favorites`}
                    title={rowFav ? "Remove from favorites (saved in this browser)" : "Add to favorites (saved in this browser)"}
                    onClick={() => toggleRowFavorite(row)}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] outline-none transition hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                  >
                    {rowFav ? (
                      <Star className="h-3.5 w-3.5 fill-current text-[var(--warning)]" aria-hidden="true" />
                    ) : (
                      <StarOff className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Tier 4 — Reasoning selector: effort pills, popover stays open. */}
        <div className="flex h-9 items-center gap-1 overflow-x-auto border-t border-[var(--border-hairline)] px-2">
          <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">
            Effort
          </span>
          {EFFORT_LEVELS.map((level) => {
            const offered =
              availableEfforts === null || (level.value !== null && availableEfforts.includes(level.value));
            const isActive = offered && effectiveEffort === level.value;
            return (
              <button
                key={level.label}
                type="button"
                disabled={!offered}
                title={offered ? undefined : "Not offered for this model"}
                onClick={() => handleEffortPill(level)}
                className={cn(
                  "shrink-0 cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium transition",
                  isActive
                    ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  !offered && "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-[var(--muted-foreground)]",
                )}
              >
                {level.label}
              </button>
            );
          })}
        </div>

        {/* Bottom: cross-provider search */}
        <div className="relative border-t border-[var(--border-hairline)] p-1.5">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search models across providers…"
            aria-label="Search models across providers"
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--foreground)] outline-none transition placeholder:text-[var(--subtle-foreground)] focus:border-[var(--ring)]"
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}