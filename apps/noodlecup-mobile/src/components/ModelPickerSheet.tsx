import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, RefreshCw, Search, X } from "lucide-react";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { EFFORT_OPTIONS } from "../lib/threadHelpers.js";
import { errorText, rpc } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import { Badge, BottomSheet, Button, EmptyState, IconButton, Input, SectionLabel } from "./ui/primitives.js";

export interface ModelSelection {
  profileId: string;
  model: string | null;
  effort: string | null;
}

export interface ModelPickerSheetProps {
  client: RelayClient;
  connected: boolean;
  profiles: ProfileRecord[];
  activeProfileId: string | null;
  activeModel: string | null;
  activeEffort: string | null;
  onSelect: (selection: ModelSelection) => void;
  onClose: () => void;
}

/** Session-level discovery cache keyed by profileId so reopening is instant. */
const discoveryCache = new Map<string, ProfileDiscovery>();

export function ModelPickerSheet({
  client,
  connected,
  profiles,
  activeProfileId,
  activeModel,
  activeEffort,
  onSelect,
  onClose,
}: ModelPickerSheetProps) {
  const [discoveries, setDiscoveries] = useState<Record<string, ProfileDiscovery>>(() => {
    const init: Record<string, ProfileDiscovery> = {};
    for (const p of profiles) {
      const cached = discoveryCache.get(p.id);
      if (cached) init[p.id] = cached;
    }
    return init;
  });
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [selectedEffort, setSelectedEffort] = useState<string>(activeEffort ?? "");

  const discoverProfile = useCallback(
    async (profileId: string, force: boolean) => {
      if (!connected) return;
      if (!force && discoveryCache.has(profileId)) {
        const cached = discoveryCache.get(profileId)!;
        setDiscoveries((prev) => ({ ...prev, [profileId]: cached }));
        return;
      }
      setLoadingMap((prev) => ({ ...prev, [profileId]: true }));
      setErrorMap((prev) => {
        if (!(profileId in prev)) return prev;
        const next = { ...prev };
        delete next[profileId];
        return next;
      });
      try {
        const res = await rpc<ProfileDiscovery>(
          client,
          "POST",
          `/api/profiles/${encodeURIComponent(profileId)}/discover`,
          {},
        );
        discoveryCache.set(profileId, res);
        setDiscoveries((prev) => ({ ...prev, [profileId]: res }));
      } catch (e) {
        setErrorMap((prev) => ({ ...prev, [profileId]: errorText(e) }));
      } finally {
        setLoadingMap((prev) => ({ ...prev, [profileId]: false }));
      }
    },
    [client, connected],
  );

  // Lazily discover all profiles missing from session cache when sheet opens.
  useEffect(() => {
    if (!connected) return;
    for (const p of profiles) {
      if (!discoveryCache.has(p.id)) {
        void discoverProfile(p.id, false);
      }
    }
  }, [connected, profiles, discoverProfile]);

  const anyLoading = useMemo(() => Object.values(loadingMap).some(Boolean), [loadingMap]);
  const query = search.trim().toLowerCase();

  const grouped = useMemo(() => {
    return profiles.map((p) => {
      const disc = discoveries[p.id];
      const modelMap = new Map<string, { id: string; label: string }>();
      for (const m of disc?.models ?? []) {
        modelMap.set(m.id, { id: m.id, label: m.label || m.id });
      }
      if (modelMap.size === 0 && p.defaultModel) {
        modelMap.set(p.defaultModel, { id: p.defaultModel, label: p.defaultModel });
      }
      const allModels = [...modelMap.values()];
      const filtered = query
        ? allModels.filter(
            (m) =>
              m.id.toLowerCase().includes(query) ||
              m.label.toLowerCase().includes(query) ||
              p.name.toLowerCase().includes(query) ||
              p.harnessId.toLowerCase().includes(query),
          )
        : allModels;
      return {
        profile: p,
        discovery: disc,
        models: filtered,
        totalModels: allModels.length,
        loading: loadingMap[p.id] === true,
        error: errorMap[p.id] ?? null,
      };
    });
  }, [profiles, discoveries, loadingMap, errorMap, query]);

  const handleRefreshAll = () => {
    for (const p of profiles) {
      void discoverProfile(p.id, true);
    }
  };

  const choose = (profileId: string, model: string | null) => {
    onSelect({
      profileId,
      model,
      effort: selectedEffort || null,
    });
    onClose();
  };

  return (
    <BottomSheet
      title="Provider, model & effort"
      onClose={onClose}
      maxHeight="90dvh"
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Search + Refresh row */}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
            <Search
              size={15}
              aria-hidden
              style={{
                position: "absolute",
                left: 11,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--subtle-foreground)",
                pointerEvents: "none",
              }}
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter models or providers…"
              aria-label="Filter models or providers"
              style={{ paddingLeft: 34, paddingRight: search ? 34 : 12, minHeight: 40, fontSize: 14 }}
            />
            {search ? (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setSearch("")}
                style={{
                  position: "absolute",
                  right: 6,
                  top: "50%",
                  transform: "translateY(-50%)",
                  background: "none",
                  border: "none",
                  color: "var(--muted-foreground)",
                  cursor: "pointer",
                  padding: 4,
                  display: "inline-flex",
                }}
              >
                <X size={14} aria-hidden />
              </button>
            ) : null}
          </div>
          <IconButton
            label="Refresh discovered models"
            size={40}
            variant="secondary"
            disabled={!connected || anyLoading}
            onClick={handleRefreshAll}
          >
            <RefreshCw size={15} aria-hidden className={anyLoading ? "nc-spin" : undefined} />
          </IconButton>
        </div>

        {/* Effort selector */}
        <div>
          <SectionLabel>Reasoning effort</SectionLabel>
          <div
            role="radiogroup"
            aria-label="Reasoning effort"
            style={{
              display: "flex",
              gap: 6,
              flexWrap: "wrap",
            }}
          >
            {EFFORT_OPTIONS.map((opt) => {
              const selected = selectedEffort === opt.value;
              return (
                <button
                  key={opt.value || "default"}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setSelectedEffort(opt.value)}
                  className="nc-press"
                  style={{
                    minHeight: 34,
                    padding: "4px 12px",
                    borderRadius: 999,
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: "pointer",
                    border: `1px solid ${selected ? "var(--surface-selected-border)" : "var(--border)"}`,
                    background: selected ? "var(--surface-selected)" : "var(--surface-recessed)",
                    color: selected ? "var(--primary)" : "var(--muted-foreground)",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Grouped providers / profiles */}
        {profiles.length === 0 ? (
          <EmptyState
            title="No profiles available"
            body="Connect a provider profile on the host first."
          />
        ) : (
          grouped.map(({ profile, discovery, models, totalModels, loading, error }) => {
            if (query && models.length === 0) return null;
            const isProfileSelected = profile.id === activeProfileId;
            return (
              <div key={profile.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "0 2px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        letterSpacing: "0.04em",
                        textTransform: "uppercase",
                        color: isProfileSelected ? "var(--primary)" : "var(--subtle-foreground)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {profile.name}
                    </span>
                    <Badge tone="muted" style={{ fontSize: 10.5, padding: "1px 6px" }}>
                      {profile.harnessId}
                    </Badge>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {profile.accountLabel || discovery?.accountLabel ? (
                      <span
                        style={{
                          fontSize: 11,
                          color: "var(--muted-foreground)",
                          maxWidth: 130,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {discovery?.accountLabel ?? profile.accountLabel}
                      </span>
                    ) : null}
                    {loading ? (
                      <RefreshCw size={12} aria-label="Discovering models" className="nc-spin" style={{ color: "var(--subtle-foreground)" }} />
                    ) : null}
                  </div>
                </div>

                {error ? (
                  <div style={{ fontSize: 12, color: "var(--destructive-text)", padding: "2px 4px" }}>
                    Discovery failed: {error}
                  </div>
                ) : null}

                <div
                  style={{
                    borderRadius: 12,
                    border: "1px solid var(--border-hairline)",
                    background: "var(--surface-recessed)",
                    overflow: "hidden",
                  }}
                >
                  {models.length === 0 ? (
                    <div style={{ padding: "10px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 13, color: "var(--muted-foreground)" }}>
                        {loading
                          ? "Discovering models…"
                          : totalModels === 0
                            ? "No models discovered — use profile default."
                            : "No matching models."}
                      </span>
                      {!loading && totalModels === 0 ? (
                        <Button
                          variant="secondary"
                          style={{ minHeight: 32, padding: "4px 10px", fontSize: 12 }}
                          onClick={() => choose(profile.id, profile.defaultModel ?? null)}
                        >
                          Use profile
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    models.map((m, i) => {
                      const selected =
                        isProfileSelected &&
                        (activeModel === m.id || (!activeModel && profile.defaultModel === m.id));
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => choose(profile.id, m.id)}
                          className="nc-press"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            width: "100%",
                            textAlign: "left",
                            padding: "10px 12px",
                            background: selected ? "var(--surface-selected)" : "transparent",
                            border: "none",
                            borderTop: i > 0 ? "1px solid var(--border-hairline)" : "none",
                            color: selected ? "var(--primary)" : "var(--foreground)",
                            cursor: "pointer",
                            fontSize: 13.5,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: selected ? 600 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {m.label}
                            </div>
                            {m.label !== m.id ? (
                              <div className="nc-code" style={{ fontSize: 11, color: "var(--subtle-foreground)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {m.id}
                              </div>
                            ) : null}
                          </div>
                          {selected ? <Check size={16} aria-hidden style={{ color: "var(--primary)", flexShrink: 0 }} /> : null}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </BottomSheet>
  );
}
