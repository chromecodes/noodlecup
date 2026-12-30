import { useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unplug,
} from "lucide-react";
import { api } from "../../api.js";
import type {
  McpOauthHealthSnapshot,
  McpServerRecordExtended,
} from "../../lib/connectionsTypes.js";
import {
  deriveOauthHealthBadge,
  formatTokenExpiry,
} from "../../lib/mcpOauthUi.js";
import { keyValueNames, parseKeyValueRows } from "../../lib/mcpPresets.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";

export interface McpServerSecretsPanelProps {
  server: McpServerRecordExtended;
  /** Called with the fresh record after a successful patch/refresh/probe. */
  onUpdated: (updated: McpServerRecordExtended) => void;
  /** Called after OAuth disconnect so the parent reloads the authoritative list. */
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
  /** Auto-open OAuth credential inputs when a provider requires manual Client ID. */
  defaultExpandOauthCredentials?: boolean;
}

interface HeaderRow {
  key: string;
  value: string;
}

/**
 * Expandable "Headers & OAuth" panel for an HTTP MCP server (Phase T4–T7 +
 * App Connect MCP blueprint §4.4).
 *
 * Honesty rules: header secret values and OAuth client secrets are write-only
 * (stored strictly in SecretStore and cleared the instant a request succeeds).
 * Disconnect uses an explicit Dialog confirm (zero `window.confirm`).
 */
export function McpServerSecretsPanel({
  server,
  onUpdated,
  onRefresh,
  onError,
  defaultExpandOauthCredentials = false,
}: McpServerSecretsPanelProps) {
  const existingHeaderNames = server.headerNames ?? [];
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(
    existingHeaderNames.map((key) => ({ key, value: "" })),
  );
  const [savingHeaders, setSavingHeaders] = useState(false);

  const [health, setHealth] = useState<McpOauthHealthSnapshot | null>(null);
  const [showAdvancedOauth, setShowAdvancedOauth] = useState(
    defaultExpandOauthCredentials || Boolean(server.oauthClientId && !server.oauthConnected),
  );
  const [oauthClientId, setOauthClientId] = useState(server.oauthClientId ?? "");
  const [oauthAuthUrl, setOauthAuthUrl] = useState(server.oauthAuthUrl ?? "");
  const [oauthTokenUrl, setOauthTokenUrl] = useState(server.oauthTokenUrl ?? "");
  const [oauthScopes, setOauthScopes] = useState((server.oauthScopes ?? []).join(" "));
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [savingOauth, setSavingOauth] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [waitingConsent, setWaitingConsent] = useState(false);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [checkingOauth, setCheckingOauth] = useState(false);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    setOauthClientId(server.oauthClientId ?? "");
    setOauthAuthUrl(server.oauthAuthUrl ?? "");
    setOauthTokenUrl(server.oauthTokenUrl ?? "");
    setOauthScopes((server.oauthScopes ?? []).join(" "));
    if (server.oauthConnected) setWaitingConsent(false);
  }, [server.id, server.oauthClientId, server.oauthAuthUrl, server.oauthTokenUrl, server.oauthScopes, server.oauthConnected]);

  useEffect(() => {
    let cancelled = false;
    api
      .getMcpOauthHealth(server.id)
      .then((res) => {
        if (!cancelled && res.ok) setHealth(res.data);
      })
      .catch(() => {
        /* older server — degrade gracefully */
      });
    return () => {
      cancelled = true;
    };
  }, [server.id, server.oauthConnected, server.updatedAt]);

  const badge = deriveOauthHealthBadge(health?.state, Boolean(server.oauthConnected));
  const expiresLabel = formatTokenExpiry(health?.expiresAt);
  const effectiveToolCount = health?.lastToolCount ?? server.lastToolCount ?? null;
  const effectiveError = health?.lastError ?? server.oauthLastError ?? null;

  const handleSaveHeaders = async () => {
    const entries = parseKeyValueRows(headerRows);
    const headerNames = keyValueNames(headerRows);
    const headerValues: Record<string, string> = {};
    for (const entry of entries) {
      if (entry.value.length > 0) headerValues[entry.key] = entry.value;
    }
    setSavingHeaders(true);
    try {
      const updated = await api.patchMcpServer(server.id, { headerNames, headerValues });
      onUpdated(updated);
      setHeaderRows((prev) => prev.map((row) => ({ key: row.key, value: "" })));
      setStatusNote("Headers saved to SecretStore.");
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingHeaders(false);
    }
  };

  const handleSaveOauth = async () => {
    const scopes = oauthScopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    setSavingOauth(true);
    setStatusNote(null);
    try {
      const updated = await api.patchMcpServer(server.id, {
        oauthClientId: oauthClientId.trim() || null,
        oauthAuthUrl: oauthAuthUrl.trim() || null,
        oauthTokenUrl: oauthTokenUrl.trim() || null,
        oauthScopes: scopes,
        ...(oauthClientSecret ? { oauthClientSecret } : {}),
      });
      onUpdated(updated);
      setOauthClientSecret("");
      setStatusNote("OAuth credentials saved.");
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingOauth(false);
    }
  };

  const handleDiscoverAndConnect = async () => {
    setConnecting(true);
    setStatusNote(null);
    try {
      const started = await api.startMcpOauth(server.id);
      setWaitingConsent(true);
      window.open(started.authUrl, "_blank", "noopener,noreferrer");
      setStatusNote(
        started.registeredClient
          ? "Registered OAuth client automatically — complete sign-in in your browser."
          : "Opened sign-in in your browser — waiting for callback…",
      );
      await onRefresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/client id|client_id_required/i.test(msg)) {
        setShowAdvancedOauth(true);
      }
      onError(msg);
    } finally {
      setConnecting(false);
    }
  };

  const handleRefreshToken = async () => {
    setRefreshingToken(true);
    setStatusNote(null);
    try {
      const res = await api.refreshMcpOauth(server.id);
      onUpdated(res.server);
      setHealth(res.health);
      setStatusNote("Access token refreshed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshingToken(false);
    }
  };

  const handleCheckOauth = async () => {
    setCheckingOauth(true);
    setStatusNote(null);
    try {
      const updated = await api.updateMcpOauthStatus(server.id, { oauthConnected: server.oauthConnected });
      onUpdated(updated);
      if (updated.health) setHealth(updated.health);
      if (updated.oauthConnected) setWaitingConsent(false);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckingOauth(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setStatusNote(null);
    try {
      await api.disconnectMcpOauth(server.id);
      setOauthClientSecret("");
      setHealth(null);
      setWaitingConsent(false);
      setConfirmDisconnectOpen(false);
      await onRefresh();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="mt-3 space-y-4 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
      {/* ---- OAuth health & primary actions ---- */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
            <span className="text-xs font-medium text-[var(--foreground)]">OAuth connection</span>
            <Badge variant={badge.variant}>{badge.label}</Badge>
            {effectiveToolCount !== null ? (
              <Badge variant="muted">{effectiveToolCount} tool{effectiveToolCount === 1 ? "" : "s"}</Badge>
            ) : null}
            {expiresLabel !== "Unknown" && server.oauthConnected ? (
              <span className="text-[11px] text-[var(--muted-foreground)]">{expiresLabel}</span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant={server.oauthConnected ? "secondary" : "default"}
              size="xs"
              disabled={connecting}
              onClick={handleDiscoverAndConnect}
            >
              {connecting ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{server.oauthConnected ? "Reconnect" : "Discover & Connect"}</span>
            </Button>
            {server.oauthConnected && health?.hasRefreshToken ? (
              <Button variant="secondary" size="xs" disabled={refreshingToken} onClick={handleRefreshToken}>
                {refreshingToken ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                )}
                <span>Refresh token</span>
              </Button>
            ) : null}
            <Button variant="ghost" size="xs" disabled={checkingOauth} onClick={handleCheckOauth}>
              {checkingOauth ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="h-3 w-3" aria-hidden="true" />
              )}
              <span>Check status</span>
            </Button>
            {server.oauthConnected ? (
              <Button
                variant="ghost"
                size="xs"
                disabled={disconnecting}
                onClick={() => setConfirmDisconnectOpen(true)}
                className="text-[var(--destructive)] hover:text-[var(--destructive)]"
              >
                <Unplug className="h-3 w-3" aria-hidden="true" />
                <span>Disconnect</span>
              </Button>
            ) : null}
          </div>
        </div>

        {waitingConsent ? (
          <Alert variant="info" className="text-xs">
            Finish signing in inside the browser tab we opened. Status updates automatically once the callback completes.
          </Alert>
        ) : null}
        {statusNote ? (
          <p className="text-[11px] text-[var(--muted-foreground)]">{statusNote}</p>
        ) : null}
        {effectiveError ? (
          <Alert variant="destructive" className="text-xs">
            {effectiveError}
          </Alert>
        ) : null}

        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowAdvancedOauth((v) => !v)}
            className="cursor-pointer text-[11px] text-[var(--muted-foreground)] underline-offset-2 hover:text-[var(--foreground)] hover:underline"
          >
            {showAdvancedOauth ? "Hide OAuth app credentials" : "OAuth app credentials (optional / manual setup)"}
          </button>
        </div>

        {showAdvancedOauth ? (
          <div className="space-y-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--background)] p-2.5">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                className="w-full font-mono text-xs"
                placeholder="Client ID"
                value={oauthClientId}
                onChange={(e) => setOauthClientId(e.target.value)}
                aria-label="OAuth Client ID"
              />
              <Input
                className="w-full font-mono text-xs"
                type="password"
                autoComplete="off"
                placeholder="Client Secret (write-only)"
                value={oauthClientSecret}
                onChange={(e) => setOauthClientSecret(e.target.value)}
                aria-label="OAuth Client Secret"
              />
              <Input
                className="w-full font-mono text-xs"
                placeholder="Authorize URL (auto-discovered if empty)"
                value={oauthAuthUrl}
                onChange={(e) => setOauthAuthUrl(e.target.value)}
                aria-label="OAuth Authorization URL"
              />
              <Input
                className="w-full font-mono text-xs"
                placeholder="Token URL (auto-discovered if empty)"
                value={oauthTokenUrl}
                onChange={(e) => setOauthTokenUrl(e.target.value)}
                aria-label="OAuth Token URL"
              />
            </div>
            <Input
              className="w-full font-mono text-xs"
              placeholder="Scopes (space-separated, optional)"
              value={oauthScopes}
              onChange={(e) => setOauthScopes(e.target.value)}
              aria-label="OAuth Scopes"
            />
            <div className="flex justify-end">
              <Button variant="secondary" size="xs" disabled={savingOauth} onClick={handleSaveOauth}>
                {savingOauth ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
                <span>Save OAuth credentials</span>
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {/* ---- HTTP header secrets ---- */}
      <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[var(--muted-foreground)]">
            HTTP header secrets — key names shown, values write-only (stored in SecretStore)
          </span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setHeaderRows((prev) => [...prev, { key: "", value: "" }])}
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>Add header</span>
          </Button>
        </div>

        {headerRows.length === 0 ? (
          <p className="text-[11px] text-[var(--subtle-foreground)]">No custom headers configured.</p>
        ) : (
          <div className="space-y-1.5">
            {headerRows.map((row, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  className="w-44 font-mono text-xs"
                  placeholder="Authorization"
                  value={row.key}
                  onChange={(e) =>
                    setHeaderRows((prev) =>
                      prev.map((r, i) => (i === index ? { ...r, key: e.target.value } : r)),
                    )
                  }
                />
                <Input
                  className="min-w-0 flex-1 font-mono text-xs"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    existingHeaderNames.includes(row.key.trim())
                      ? "Stored — enter to replace"
                      : "Header value (write-only)"
                  }
                  value={row.value}
                  onChange={(e) =>
                    setHeaderRows((prev) =>
                      prev.map((r, i) => (i === index ? { ...r, value: e.target.value } : r)),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label="Remove header row"
                  onClick={() => setHeaderRows((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end">
          <Button variant="secondary" size="xs" disabled={savingHeaders} onClick={handleSaveHeaders}>
            {savingHeaders ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
            <span>Save headers</span>
          </Button>
        </div>
      </div>

      {/* ---- Explicit disconnect confirm ---- */}
      <Dialog open={confirmDisconnectOpen} onOpenChange={setConfirmDisconnectOpen}>
        <DialogContent title={`Disconnect ${server.name}?`} className="max-w-md">
          <DialogDescription>
            This revokes the OAuth session (when supported by the provider) and clears all stored tokens for{" "}
            <span className="font-medium text-[var(--foreground)]">{server.name}</span> from SecretStore.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirmDisconnectOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" size="sm" disabled={disconnecting} onClick={handleDisconnect}>
              {disconnecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Disconnect</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
