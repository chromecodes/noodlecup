import { useEffect, useMemo, useRef, useState } from "react";
import type { PatchProfileInput, ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { AlertTriangle, KeyRound, SearchX } from "lucide-react";
import { api, type HarnessInfo } from "../../api.js";
import { cn } from "../../lib/cn.js";
import {
  filterProfiles,
  groupProfilesByHarness,
  type ProviderHarnessGroup,
} from "../../lib/providerGroups.js";
import {
  readProviderFavorites,
  toggleProviderFavorite,
  writeProviderFavorites,
} from "../../lib/providerFavorites.js";
import { summaryStripText } from "../../lib/profileSummary.js";
import { Alert } from "../ui/alert.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { AddAccountWizard } from "./providers/AddAccountWizard.js";
import { DeleteProfileDialog } from "./providers/DeleteProfileDialog.js";
import type { LoginFlowResult } from "./providers/LoginFlowPanel.js";
import { ProviderEmptyState } from "./providers/ProviderEmptyState.js";
import { ProviderGroupSection } from "./providers/ProviderGroupSection.js";
import { ProviderInstanceDetail } from "./providers/ProviderInstanceDetail.js";
import { ProviderToolbar } from "./providers/ProviderToolbar.js";
import { SigninDialog } from "./providers/SigninDialog.js";

/**
 * Provider profiles & account management — T3 Code-style two-pane
 * master-detail (blueprint `t3-provider-settings-ui-blueprint.md` §2.9).
 * Thin orchestrator: toolbar state (search, harness filter, selection,
 * resumable sign-in, busy/error) + a scrollable grouped master list beside
 * an always-populated detail inspector. Props are unchanged for every
 * existing caller; `discoveries`/`discoverLoading` are optional P1 seams
 * (default undefined → the section lazily caches explicit "Refresh &
 * discover" results). Selection auto-selects the first `ready` profile (or
 * the first profile) on mount and after the selected profile is deleted;
 * below `lg` the panes collapse to a single column with a back toggle.
 */
export function ProvidersSection({
  harnesses,
  profiles,
  notice,
  onDismissNotice,
  onChanged,
  discoveries,
  discoverLoading,
  onDiscoveryUpdated,
}: {
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  notice?: string | null;
  onDismissNotice?: () => void;
  onChanged: () => Promise<void>;
  /** P1 seam: live per-profile discoveries owned by the shell (App). */
  discoveries?: Record<string, ProfileDiscovery>;
  /** P1 seam: profile ids with an in-flight discover request. */
  discoverLoading?: ReadonlySet<string>;
  /** Sync explicit refresh results back into the shell cache (so ModelSelector stays fresh). */
  onDiscoveryUpdated?: (profileId: string, discovery: ProfileDiscovery) => void;
}) {
  const [wizard, setWizard] = useState(false);
  const [wizardHarnessId, setWizardHarnessId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [harnessFilter, setHarnessFilter] = useState("");
  /** Master-list selection (replaces the old accordion `expandedId`). */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Narrow-screen pane toggle: list OR detail (`lg:` shows both). */
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  /** Resumable sign-in (V6): closing the dialog never cancels the server login. */
  const [activeLogin, setActiveLogin] = useState<{ profileId: string; loginId: string } | null>(null);
  const [signinProfile, setSigninProfile] = useState<ProfileRecord | null>(null);
  const [deleteProfile, setDeleteProfile] = useState<ProfileRecord | null>(null);
  /** Explicit-refresh discovery cache (P0 catalog source; never auto-fires). */
  const [localDiscoveries, setLocalDiscoveries] = useState<Record<string, ProfileDiscovery>>({});
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [favorites, setFavorites] = useState<string[]>(() => readProviderFavorites());
  /** Profile id created by the wizard — selected after the post-create refresh. */
  const pendingSelectRef = useRef<string | null>(null);

  /**
   * Auto-selection (§2.9): keep a valid selection; otherwise pick the first
   * `ready` profile, else the first profile. Runs on mount (once profiles
   * load) and after deletions — functional updates avoid stale-closure
   * loops on `selectedId`.
   */
  useEffect(() => {
    setSelectedId((cur) => {
      if (profiles.length === 0) return null;
      if (cur && profiles.some((p) => p.id === cur)) return cur;
      const firstReady = profiles.find((p) => p.status === "ready");
      const fallback = firstReady ?? profiles[0];
      return fallback ? fallback.id : null;
    });
  }, [profiles]);

  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
      await onChanged();
    } catch (e: unknown) {
      setMsg(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const recordDiscovery = (profileId: string, d: ProfileDiscovery) => {
    setLocalDiscoveries((cur) => ({ ...cur, [profileId]: d }));
    onDiscoveryUpdated?.(profileId, d);
  };

  const refreshProfile = (p: ProfileRecord) =>
    void act(`refresh:${p.id}`, async () => {
      const d = await api.discover(p.id);
      recordDiscovery(p.id, d);
      if (d.error) setMsg(`${p.name}: ${d.error}`);
    });

  /** Sequential discover loop with one honest aggregated error (V1 re-entry guard). */
  const refreshAllProfiles = async () => {
    if (refreshingAll) return;
    setRefreshingAll(true);
    setMsg(null);
    const errors: string[] = [];
    for (const p of profiles) {
      try {
        const d = await api.discover(p.id);
        recordDiscovery(p.id, d);
        if (d.error) errors.push(`${p.name}: ${d.error}`);
      } catch (e: unknown) {
        errors.push(`${p.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setRefreshingAll(false);
    if (errors.length > 0) {
      setMsg(errors.length === 1 ? errors[0]! : `Refresh failed for ${errors.length} profiles — ${errors[0]}`);
    }
    await onChanged();
  };

  const patchProfile = (p: ProfileRecord, patch: PatchProfileInput, afterDiscover = false) =>
    act(`patch:${p.id}`, async () => {
      await api.patchProfile(p.id, patch);
      if (afterDiscover) {
        const d = await api.discover(p.id); // refresh discovery immediately (env-var change)
        recordDiscovery(p.id, d);
      }
    });

  /** Write-only key update → optional immediate discover (blueprint §2.4). */
  const updateSecret = (p: ProfileRecord, secret: string) =>
    act(`secret:${p.id}`, async () => {
      await api.setSecret(p.id, secret);
      const d = await api.discover(p.id);
      recordDiscovery(p.id, d);
    });

  const toggleFavorite = (key: string) => {
    setFavorites((cur) => {
      const next = toggleProviderFavorite(cur, key);
      writeProviderFavorites(next);
      return next;
    });
  };

  /** Master-list row click → select immediately + open the detail pane on mobile. */
  const selectProfile = (profileId: string) => {
    setSelectedId(profileId);
    setMobilePane("detail");
  };

  const handleLoginFinished = (result: LoginFlowResult) => {
    setActiveLogin((cur) => (cur?.loginId === result.loginId ? null : cur));
    if (result.exitCode === 0) {
      if (result.error) setMsg(`Discover after sign-in: ${result.error}`);
      void onChanged();
    }
  };

  const isFiltering = query.trim().length > 0 || harnessFilter !== "";
  const filtered = useMemo(
    () => filterProfiles(profiles, { query, harnessId: harnessFilter || null }),
    [profiles, query, harnessFilter],
  );
  const groups = useMemo(() => groupProfilesByHarness(filtered, harnesses), [filtered, harnesses]);

  /** A filter selecting a harness with zero profiles still shows its empty group (§2.1). */
  const displayGroups = useMemo(() => {
    if (!harnessFilter || groups.some((g) => g.harnessId === harnessFilter)) return groups;
    const harness = harnesses.find((h) => h.harnessId === harnessFilter);
    if (!harness) return groups;
    const empty: ProviderHarnessGroup = {
      harnessId: harness.harnessId,
      displayName: harness.displayName,
      authMethodLabels: harness.authMethods.map((m) => m.label),
      unknown: false,
      profiles: [],
    };
    return [...groups, empty];
  }, [groups, harnessFilter, harnesses]);

  const refreshingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of profiles) {
      if (busy === `refresh:${p.id}` || discoverLoading?.has(p.id)) ids.add(p.id);
    }
    return ids;
  }, [profiles, busy, discoverLoading]);

  const profileBusy = (id: string) =>
    busy === `refresh:${id}` || busy === `patch:${id}` || busy === `secret:${id}`;

  const openWizard = (harnessId?: string) => {
    setWizardHarnessId(harnessId);
    setWizard(true);
  };

  const selectedProfile = selectedId ? profiles.find((p) => p.id === selectedId) ?? null : null;
  const summary = summaryStripText(profiles);
  const summaryWithFilter = isFiltering && summary ? `${summary} · showing ${filtered.length} of ${profiles.length}` : summary;

  const renderDetail = (profile: ProfileRecord) => (
    <ProviderInstanceDetail
      profile={profile}
      harness={harnesses.find((h) => h.harnessId === profile.harnessId)}
      discovery={localDiscoveries[profile.id] ?? discoveries?.[profile.id] ?? null}
      discovering={refreshingIds.has(profile.id)}
      favorites={favorites}
      onToggleFavorite={toggleFavorite}
      busy={profileBusy(profile.id)}
      onRefresh={() => refreshProfile(profile)}
      onSignIn={() => setSigninProfile(profile)}
      hasActiveLogin={activeLogin?.profileId === profile.id}
      onPatch={(patch, afterDiscover) => patchProfile(profile, patch, afterDiscover)}
      onUpdateSecret={(secret) => updateSecret(profile, secret)}
      onRequestDelete={() => setDeleteProfile(profile)}
      onBack={() => setMobilePane("list")}
    />
  );

  return (
    <div>
      {notice ? (
        <Alert variant="warning" className="mb-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{notice}</span>
          {onDismissNotice ? (
            <button type="button" className="cursor-pointer text-xs underline" onClick={onDismissNotice}>
              dismiss
            </button>
          ) : null}
        </Alert>
      ) : null}

      {msg ? (
        <Alert variant="destructive" className="mb-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{msg}</span>
        </Alert>
      ) : null}

      {profiles.length === 0 ? (
        <ProviderEmptyState onAdd={() => openWizard()} />
      ) : (
        <>
          <ProviderToolbar
            title="Providers"
            summary={summaryWithFilter}
            query={query}
            onQueryChange={setQuery}
            harnessFilter={harnessFilter}
            onHarnessFilterChange={setHarnessFilter}
            harnesses={harnesses}
            onRefreshAll={() => void refreshAllProfiles()}
            refreshingAll={refreshingAll}
            onAdd={() => openWizard()}
          />

          {/* Two-pane master-detail (§2.9): grouped scrollable list beside an
              always-populated inspector; single pane below `lg`. */}
          <div className="lg:grid lg:grid-cols-[290px_minmax(0,1fr)] lg:items-start lg:gap-4">
            <aside
              className={cn(
                "min-w-0 lg:sticky lg:top-2",
                mobilePane === "detail" ? "hidden lg:block" : "block",
              )}
              aria-label="Provider accounts"
            >
              <Card className="flex flex-col overflow-hidden bg-[var(--surface-recessed)] lg:max-h-[calc(100dvh-13rem)]">
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-1.5">
                  {filtered.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
                      <SearchX className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden="true" />
                      <p className="text-xs text-[var(--muted-foreground)]">No providers match your search.</p>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setQuery("");
                          setHarnessFilter("");
                        }}
                      >
                        Clear search
                      </Button>
                    </div>
                  ) : (
                    displayGroups.map((group) => (
                      <ProviderGroupSection
                        key={group.harnessId}
                        group={group}
                        selectedId={selectedId}
                        onSelect={selectProfile}
                        onAddAccount={(harnessId) => openWizard(harnessId)}
                      />
                    ))
                  )}
                </div>
              </Card>
            </aside>

            <section
              className={cn("min-w-0", mobilePane === "detail" ? "block" : "hidden lg:block")}
              aria-label="Provider details"
            >
              {selectedProfile ? (
                renderDetail(selectedProfile)
              ) : (
                <div className="flex min-h-[240px] flex-col items-center justify-center gap-2 rounded-[var(--radius)] border border-dashed border-[var(--border-hairline)] px-6 py-12 text-center">
                  <KeyRound className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden="true" />
                  <p className="text-sm text-[var(--muted-foreground)]">
                    Select a provider account to view details.
                  </p>
                </div>
              )}
            </section>
          </div>
        </>
      )}

      <AddAccountWizard
        open={wizard}
        harnesses={harnesses}
        initialHarnessId={wizardHarnessId}
        onClose={() => setWizard(false)}
        onCreated={(profileId) => {
          pendingSelectRef.current = profileId;
        }}
        onDone={async () => {
          setWizard(false);
          const created = pendingSelectRef.current;
          pendingSelectRef.current = null;
          await onChanged();
          if (created) {
            setSelectedId(created);
            setMobilePane("detail");
          }
        }}
      />

      <SigninDialog
        profile={signinProfile}
        harness={harnesses.find((h) => h.harnessId === signinProfile?.harnessId)}
        resume={activeLogin?.profileId === signinProfile?.id ? activeLogin : null}
        onClose={() => setSigninProfile(null)}
        onLoginStarted={setActiveLogin}
        onFinished={handleLoginFinished}
      />

      <DeleteProfileDialog
        profile={deleteProfile}
        profiles={profiles}
        onClose={() => setDeleteProfile(null)}
        onDeleted={async () => {
          // Selection auto-repairs to the next ready/first profile (§2.9).
          await onChanged();
        }}
      />
    </div>
  );
}