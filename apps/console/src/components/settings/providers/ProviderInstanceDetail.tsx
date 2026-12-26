import { useState, type ReactNode } from "react";
import type { PatchProfileInput, ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { LoaderCircle, LogIn, RefreshCw, Search, Star, StarOff, Trash2 } from "lucide-react";
import { parseQuota, type HarnessInfo } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import { EFFORT_LEVELS } from "../../../lib/models.js";
import {
  discoveryCatalogRows,
  envVarOptionsForHarness,
  relativeUpdatedLabel,
  statusBadgeMeta,
} from "../../../lib/providerGroups.js";
import { isProviderFavorite, providerFavoriteKey } from "../../../lib/providerFavorites.js";
import { CopyButton } from "../../CopyButton.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";
import { UpdateApiKeyBlock } from "./UpdateApiKeyBlock.js";
import { useNow } from "./useNow.js";

function BlockCaption({ children }: { children: ReactNode }) {
  return (
    <div className="mb-1.5 text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
      {children}
    </div>
  );
}

/**
 * Expanded instance detail inspector (blueprint §2.3): status & health,
 * account, credentials (env Select + write-only key block + credentialDir
 * with CopyButton), defaults (model + effort Selects — `defaultEffort` is
 * fully supported by the existing PATCH API, G4), browsable model catalog
 * with client-only favorites (G7), honest quota line, and the danger zone.
 * Works crisply inside `max-w-3xl` and at 390px (blocks stack on mobile).
 * Never auto-fires a mutating discover on expand (G3/honesty).
 */
export function ProviderInstanceDetail({
  profile,
  harness,
  discovery,
  discovering,
  favorites,
  onToggleFavorite,
  busy,
  onRefresh,
  onSignIn,
  onPatch,
  onUpdateSecret,
  onRequestDelete,
}: {
  profile: ProfileRecord;
  harness: HarnessInfo | undefined;
  /** Latest discovery (threaded from the shell when available, else the section's explicit-refresh cache). */
  discovery: ProfileDiscovery | null | undefined;
  discovering: boolean;
  favorites: readonly string[];
  onToggleFavorite: (key: string) => void;
  busy: boolean;
  onRefresh: () => void;
  onSignIn: () => void;
  onPatch: (patch: PatchProfileInput, afterDiscover?: boolean) => void;
  onUpdateSecret: (secret: string) => Promise<void>;
  onRequestDelete: () => void;
}) {
  const now = useNow();
  const [catalogQuery, setCatalogQuery] = useState("");
  const status = statusBadgeMeta(profile.status);
  const catalog = discoveryCatalogRows(discovery);
  const favoriteKeyFor = (modelId: string) => providerFavoriteKey(profile.harnessId, modelId);
  const catalogNeedle = catalogQuery.trim().toLowerCase();
  const visibleCatalog = catalog
    .filter(
      (row) => !catalogNeedle || row.id.toLowerCase().includes(catalogNeedle) || row.label.toLowerCase().includes(catalogNeedle),
    )
    .sort((a, b) => {
      // Favorites first (stable); everything else keeps discovery order.
      const favA = isProviderFavorite(favorites, favoriteKeyFor(a.id)) ? 0 : 1;
      const favB = isProviderFavorite(favorites, favoriteKeyFor(b.id)) ? 0 : 1;
      return favA - favB;
    });

  const quota = discovery?.quota ?? parseQuota(profile);
  const hasQuotaData = Boolean(discovery) || quota !== null;

  const modelOptions = [
    { value: "", label: "Default model…" },
    ...catalog.map((row) => ({ value: row.id, label: row.label })),
    // Keep the current value visible even when absent from the latest catalog.
    ...(profile.defaultModel && !catalog.some((row) => row.id === profile.defaultModel)
      ? [{ value: profile.defaultModel, label: profile.defaultModel }]
      : []),
  ];
  // "Default" must stay SELECTABLE (it clears the override), so it uses a
  // real sentinel value instead of the `""` placeholder key.
  const effortOptions: Array<{ value: string; label: string }> = [
    { value: "default", label: "Default" },
    ...EFFORT_LEVELS.flatMap((level): Array<{ value: string; label: string }> =>
      level.value === null ? [] : [{ value: level.value, label: level.label }],
    ),
  ];

  const envVarOptions = envVarOptionsForHarness(harness);
  const currentEnvVar = profile.envVarName ?? "";
  const envOptions = [
    { value: "", label: "Env var…" },
    ...envVarOptions.map((v) => ({ value: v, label: v })),
    ...(currentEnvVar && !envVarOptions.includes(currentEnvVar) ? [{ value: currentEnvVar, label: currentEnvVar }] : []),
  ];

  return (
    <div className="grid gap-4 border-t border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-3 sm:grid-cols-2 sm:px-4">
      {/* 1 — Status & health */}
      <section aria-label="Status and health">
        <BlockCaption>Status &amp; health</BlockCaption>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={status.variant}>{status.label}</Badge>
          {Number.isFinite(profile.updatedAt) && profile.updatedAt > 0 ? (
            <span className="text-xs text-[var(--subtle-foreground)]">
              Updated {relativeUpdatedLabel(profile.updatedAt, now)}
            </span>
          ) : null}
          <Button
            variant="secondary"
            size="xs"
            className="ml-auto"
            disabled={discovering}
            aria-busy={discovering || undefined}
            onClick={onRefresh}
          >
            <RefreshCw className={cn("h-3 w-3", discovering && "animate-spin")} aria-hidden="true" />
            Refresh &amp; discover
          </Button>
        </div>
        {discovery?.error ? (
          <Alert variant="destructive" className="mt-2">
            {discovery.error}
          </Alert>
        ) : null}
      </section>

      {/* 2 — Account */}
      <section aria-label="Account">
        <BlockCaption>Account</BlockCaption>
        {profile.authMethod === "oauth_cli" ? (
          profile.accountLabel || profile.planLabel ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm text-[var(--foreground)]">{profile.accountLabel ?? "Signed in"}</span>
              {profile.planLabel ? <Badge variant="outline">{profile.planLabel}</Badge> : null}
            </div>
          ) : (
            <p className="text-xs text-[var(--muted-foreground)]">Not signed in.</p>
          )
        ) : (
          <p className="text-xs text-[var(--muted-foreground)]">Authenticated by API key — credentials below.</p>
        )}
        {profile.authMethod === "oauth_cli" ? (
          <Button variant="secondary" size="xs" className="mt-1.5" onClick={onSignIn}>
            <LogIn className="h-3 w-3" aria-hidden="true" />
            Sign in
          </Button>
        ) : null}
      </section>

      {/* 3 — Credentials */}
      <section aria-label="Credentials">
        <BlockCaption>Credentials</BlockCaption>
        {profile.authMethod === "api_key" ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-xs text-[var(--muted-foreground)]">Env var</span>
              <div className="min-w-0 flex-1">
                <Select
                  value={currentEnvVar}
                  onValueChange={(value) => onPatch({ envVarName: value || null }, true)}
                  items={toSelectItems(envOptions)}
                >
                  <SelectTrigger
                    aria-label={`API key env var for ${profile.name}`}
                    title="Env var this profile's API key is read from"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {envOptions.slice(1).map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <UpdateApiKeyBlock profileName={profile.name} busy={busy} onSave={onUpdateSecret} />
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-start gap-1.5">
              <code className="min-w-0 flex-1 break-all rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-[11px] text-[var(--muted-foreground)]">
                {profile.credentialDir}
              </code>
              <CopyButton text={profile.credentialDir} label="Copy credential directory" />
            </div>
            <p className="text-[11px] text-[var(--subtle-foreground)]">
              Credential directory — OAuth tokens live here; never written from the UI.
            </p>
          </div>
        )}
      </section>

      {/* 4 — Defaults */}
      <section aria-label="Defaults">
        <BlockCaption>Defaults</BlockCaption>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-xs text-[var(--muted-foreground)]">Model</span>
            <div className="min-w-0 flex-1">
              <Select
                value={profile.defaultModel ?? ""}
                onValueChange={(value) => onPatch({ defaultModel: value || null })}
                items={toSelectItems(modelOptions)}
              >
                <SelectTrigger aria-label={`Default model for ${profile.name}`} disabled={busy}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {modelOptions.slice(1).map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-xs text-[var(--muted-foreground)]">Effort</span>
            <div className="min-w-0 flex-1">
              <Select
                value={profile.defaultEffort ?? "default"}
                onValueChange={(value) => onPatch({ defaultEffort: value === "default" ? null : value })}
                items={toSelectItems(effortOptions)}
              >
                <SelectTrigger aria-label={`Default effort for ${profile.name}`} title="Seeds the composer's effort for new threads" disabled={busy}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {effortOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </section>

      {/* 5 — Model catalog */}
      <section aria-label="Model catalog" className="sm:col-span-2">
        <BlockCaption>Model catalog</BlockCaption>
        {!discovery ? (
          discovering ? (
            <p className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Discovering models…
            </p>
          ) : (
            <p className="text-xs text-[var(--subtle-foreground)]">
              No discovery data yet — run “Refresh &amp; discover” to load the model catalog.
            </p>
          )
        ) : (
          <div className="space-y-1.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
                aria-hidden="true"
              />
              <Input
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
                placeholder="Search models…"
                aria-label={`Search model catalog for ${profile.name}`}
                className="w-full pl-8"
              />
            </div>
            {visibleCatalog.length === 0 ? (
              <p className="text-xs text-[var(--subtle-foreground)]">
                {catalogNeedle ? "No models match your search." : "No models discovered for this account yet."}
              </p>
            ) : (
              <ul className="max-h-56 space-y-0.5 overflow-y-auto">
                {visibleCatalog.map((row) => {
                  const isFavorite = isProviderFavorite(favorites, favoriteKeyFor(row.id));
                  const isDefault = profile.defaultModel === row.id;
                  return (
                    <li
                      key={row.id}
                      className="flex items-center gap-1.5 rounded-md px-1.5 py-1 transition hover:bg-[var(--state-hover)]"
                    >
                      <button
                        type="button"
                        aria-label={isFavorite ? `Remove ${row.id} from favorites` : `Add ${row.id} to favorites`}
                        title={isFavorite ? "Remove from favorites (saved in this browser)" : "Add to favorites (saved in this browser)"}
                        onClick={() => onToggleFavorite(favoriteKeyFor(row.id))}
                        className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] outline-none transition hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                      >
                        {isFavorite ? (
                          <Star className="h-3.5 w-3.5 fill-current text-[var(--warning)]" aria-hidden="true" />
                        ) : (
                          <StarOff className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-xs text-[var(--foreground)]">{row.id}</span>
                        {row.label !== row.id ? (
                          <span className="block truncate text-[11px] text-[var(--muted-foreground)]">{row.label}</span>
                        ) : null}
                      </span>
                      {isDefault ? (
                        <Badge variant="accent">default</Badge>
                      ) : (
                        <Button variant="ghost" size="xs" disabled={busy} onClick={() => onPatch({ defaultModel: row.id })}>
                          Set default
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {quota && Number.isFinite(quota.usedPct) ? (
              <p className="text-xs text-[var(--muted-foreground)]">
                {quota.usedPct}% used
                {quota.summary ? ` · ${quota.summary}` : ""}
                {"resetsAt" in quota && quota.resetsAt ? ` · resets ${quota.resetsAt}` : ""}
              </p>
            ) : hasQuotaData ? (
              <p className="text-xs text-[var(--subtle-foreground)]">Quota not exposed by this harness.</p>
            ) : (
              <p className="text-xs text-[var(--subtle-foreground)]">Quota data appears after the first discovery.</p>
            )}
          </div>
        )}
      </section>

      {/* 6 — Danger zone */}
      <section aria-label="Danger zone" className="border-t border-[var(--border-hairline)] pt-3 sm:col-span-2">
        <BlockCaption>Danger zone</BlockCaption>
        <Button variant="destructive" size="sm" onClick={onRequestDelete}>
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          Remove profile
        </Button>
      </section>
    </div>
  );
}