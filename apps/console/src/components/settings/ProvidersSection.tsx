import { useMemo, useState } from "react";
import type { PatchProfileInput, ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { AlertTriangle, SearchX } from "lucide-react";
import { api, type HarnessInfo } from "../../api.js";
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
import { AddAccountWizard } from "./providers/AddAccountWizard.js";
import { DeleteProfileDialog } from "./providers/DeleteProfileDialog.js";
import type { LoginFlowResult } from "./providers/LoginFlowPanel.js";
import { ProviderEmptyState } from "./providers/ProviderEmptyState.js";
import { ProviderGroupSection } from "./providers/ProviderGroupSection.js";
import { ProviderInstanceDetail } from "./providers/ProviderInstanceDetail.js";
import { ProviderToolbar } from "./providers/ProviderToolbar.js";
import { SigninDialog } from "./providers/SigninDialog.js";
import type { ProviderRowActions } from "./providers/ProviderInstanceRow.js";

/**
 * Provider profiles & account management — T3 Code-style rebuild
 * (blueprint `t3-provider-settings-ui-blueprint.md` §2, §4.2). Thin
 * orchestrator: toolbar state (search, harness filter, expanded row,
 * resumable sign-in, busy/error) + grouped instance rows with expandable
 * detail inspectors. Props are unchanged for every existing caller;
 * `discoveries`/`discoverLoading` are optional P1 seams (default undefined
 * → the section lazily caches explicit "Refresh & discover" results).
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
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /** Resumable sign-in (V6): closing the dialog never cancels the server login. */
  const [activeLogin, setActiveLogin] = useState<{ profileId: string; loginId: string } | null>(null);
  const [signinProfile, setSigninProfile] = useState<ProfileRecord | null>(null);
  const [deleteProfile, setDeleteProfile] = useState<ProfileRecord | null>(null);
  /** Explicit-refresh discovery cache (P0 catalog source; never auto-fires). */
  const [localDiscoveries, setLocalDiscoveries] = useState<Record<string, ProfileDiscovery>>({});
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [favorites, setFavorites] = useState<string[]>(() => readProviderFavorites());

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

  const toggleExpand = (profileId: string) => setExpandedId((cur) => (cur === profileId ? null : profileId));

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

  const rowActions: ProviderRowActions = {
    onRefresh: refreshProfile,
    onSignIn: (p) => setSigninProfile(p),
    onUpdateKey: (p) => setExpandedId(p.id),
    onDelete: (p) => setDeleteProfile(p),
  };

  const openWizard = (harnessId?: string) => {
    setWizardHarnessId(harnessId);
    setWizard(true);
  };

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
      onPatch={(patch, afterDiscover) => patchProfile(profile, patch, afterDiscover)}
      onUpdateSecret={(secret) => updateSecret(profile, secret)}
      onRequestDelete={() => setDeleteProfile(profile)}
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

      <ProviderToolbar
        query={query}
        onQueryChange={setQuery}
        harnessFilter={harnessFilter}
        onHarnessFilterChange={setHarnessFilter}
        harnesses={harnesses}
        onRefreshAll={() => void refreshAllProfiles()}
        refreshingAll={refreshingAll}
        onAdd={() => openWizard()}
      />

      {/* Summary strip — honest per-status counts, announced politely (§2.1, G9). */}
      {profiles.length > 0 ? (
        <p aria-live="polite" className="mb-3 text-xs text-[var(--muted-foreground)]">
          {summaryStripText(profiles)}
          {isFiltering ? ` · showing ${filtered.length} of ${profiles.length}` : ""}
        </p>
      ) : null}

      {profiles.length === 0 ? (
        <ProviderEmptyState onAdd={() => openWizard()} />
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-[var(--radius)] border border-dashed border-[var(--border-hairline)] px-6 py-10 text-center">
          <SearchX className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <p className="text-sm text-[var(--muted-foreground)]">No providers match your search.</p>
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
            expandedId={expandedId}
            refreshingIds={refreshingIds}
            hasActiveLoginFor={(profileId) => activeLogin?.profileId === profileId}
            actions={rowActions}
            onToggleExpand={toggleExpand}
            onAddAccount={(harnessId) => openWizard(harnessId)}
            renderDetail={renderDetail}
          />
        ))
      )}

      <AddAccountWizard
        open={wizard}
        harnesses={harnesses}
        initialHarnessId={wizardHarnessId}
        onClose={() => setWizard(false)}
        onDone={async () => {
          setWizard(false);
          await onChanged();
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
        onClose={() => setDeleteProfile(null)}
        onDeleted={async () => {
          if (deleteProfile && expandedId === deleteProfile.id) setExpandedId(null);
          await onChanged();
        }}
      />
    </div>
  );
}