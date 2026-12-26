import { useState } from "react";
import { Check, Loader2, Plus, ShieldCheck, Trash2, Unplug } from "lucide-react";
import { api } from "../../api.js";
import type { McpServerRecordExtended } from "../../lib/connectionsTypes.js";
import { keyValueNames, parseKeyValueRows } from "../../lib/mcpPresets.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";

export interface McpServerSecretsPanelProps {
  server: McpServerRecordExtended;
  /** Called with the fresh record after a successful patch. */
  onUpdated: (updated: McpServerRecordExtended) => void;
  /** Called after OAuth disconnect so the parent reloads the authoritative list. */
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
}

interface HeaderRow {
  key: string;
  value: string;
}

/**
 * Expandable "Headers & OAuth" panel for an HTTP MCP server (Phase T4–T7
 * blueprint §4.5).
 *
 * Honesty rules: header secret values are write-only — existing keys render as
 * badges with an empty password field ("stored — enter to replace"), and every
 * input is cleared the moment a patch succeeds. OAuth metadata is editable;
 * the client secret is write-only; Disconnect clears the server-side refs.
 */
export function McpServerSecretsPanel({ server, onUpdated, onRefresh, onError }: McpServerSecretsPanelProps) {
  const existingHeaderNames = server.headerNames ?? [];
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(
    existingHeaderNames.map((key) => ({ key, value: "" })),
  );
  const [savingHeaders, setSavingHeaders] = useState(false);

  const [oauthClientId, setOauthClientId] = useState(server.oauthClientId ?? "");
  const [oauthAuthUrl, setOauthAuthUrl] = useState(server.oauthAuthUrl ?? "");
  const [oauthTokenUrl, setOauthTokenUrl] = useState(server.oauthTokenUrl ?? "");
  const [oauthScopes, setOauthScopes] = useState((server.oauthScopes ?? []).join(" "));
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [savingOauth, setSavingOauth] = useState(false);
  const [checkingOauth, setCheckingOauth] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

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
      // Clear every write-only value immediately; keys stay for context.
      setHeaderRows((prev) => prev.map((row) => ({ key: row.key, value: "" })));
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingHeaders(false);
    }
  };

  const handleSaveOauth = async () => {
    const scopes = oauthScopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    setSavingOauth(true);
    try {
      const updated = await api.patchMcpServer(server.id, {
        oauthClientId: oauthClientId.trim() || null,
        oauthAuthUrl: oauthAuthUrl.trim() || null,
        oauthTokenUrl: oauthTokenUrl.trim() || null,
        oauthScopes: scopes,
        ...(oauthClientSecret ? { oauthClientSecret } : {}),
      });
      onUpdated(updated);
      setOauthClientSecret(""); // write-only: cleared the instant it is stored
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingOauth(false);
    }
  };

  const handleCheckOauth = async () => {
    setCheckingOauth(true);
    try {
      const updated = await api.updateMcpOauthStatus(server.id, {});
      onUpdated(updated);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckingOauth(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      await api.disconnectMcpOauth(server.id);
      setOauthClientSecret("");
      await onRefresh();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="mt-3 space-y-4 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
      {/* ---- HTTP header secrets ---- */}
      <div className="space-y-2">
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
          <div className="text-[11px] text-[var(--subtle-foreground)]">No header secrets configured.</div>
        ) : (
          headerRows.map((row, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <Input
                className="w-44 font-mono text-xs"
                placeholder="HEADER_NAME"
                value={row.key}
                onChange={(e) =>
                  setHeaderRows((prev) => prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)))
                }
              />
              <Input
                className="min-w-0 flex-1 font-mono text-xs"
                type="password"
                autoComplete="off"
                placeholder={existingHeaderNames.includes(row.key.trim()) ? "stored — enter to replace" : "Secret value"}
                value={row.value}
                onChange={(e) =>
                  setHeaderRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))
                }
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Remove header row"
                onClick={() => setHeaderRows((prev) => prev.filter((_, i) => i !== idx))}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          ))
        )}
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" disabled={savingHeaders} onClick={() => void handleSaveHeaders()}>
            {savingHeaders ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Save headers</span>
          </Button>
        </div>
      </div>

      {/* ---- OAuth metadata ---- */}
      <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
          <span className="text-xs font-medium text-[var(--foreground)]">OAuth (optional)</span>
          {server.oauthConnected ? (
            <Badge variant="success">Connected</Badge>
          ) : server.oauthClientId || server.oauthAuthUrl ? (
            <Badge variant="outline">Configured</Badge>
          ) : (
            <Badge variant="muted">Not configured</Badge>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Client ID</span>
            <Input className="w-full font-mono text-xs" placeholder="client id" value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Client secret (write-only)</span>
            <Input
              className="w-full font-mono text-xs"
              type="password"
              autoComplete="off"
              placeholder={server.oauthConnected ? "stored — enter to replace" : "client secret"}
              value={oauthClientSecret}
              onChange={(e) => setOauthClientSecret(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Authorization URL</span>
            <Input className="w-full font-mono text-xs" placeholder="https://…/authorize" value={oauthAuthUrl} onChange={(e) => setOauthAuthUrl(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Token URL</span>
            <Input className="w-full font-mono text-xs" placeholder="https://…/token" value={oauthTokenUrl} onChange={(e) => setOauthTokenUrl(e.target.value)} />
          </label>
        </div>
        <label className="block space-y-1 text-xs">
          <span className="text-[var(--muted-foreground)]">Scopes (space or comma separated)</span>
          <Input className="w-full font-mono text-xs" placeholder="repo read:org" value={oauthScopes} onChange={(e) => setOauthScopes(e.target.value)} />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={checkingOauth} onClick={() => void handleCheckOauth()}>
            {checkingOauth ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            <span>Check status</span>
          </Button>
          {(server.oauthConnected || server.oauthClientId || server.oauthAuthUrl) ? (
            <Button variant="destructive" size="sm" disabled={disconnecting} onClick={() => void handleDisconnect()}>
              {disconnecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Unplug className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>Disconnect OAuth</span>
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" disabled={savingOauth} onClick={() => void handleSaveOauth()}>
            {savingOauth ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Save OAuth</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
