import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, ShieldX, Users } from "lucide-react";
import { api } from "../../api.js";
import type { McpOauthClient } from "../../lib/phaseT9Types.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";

/**
 * Settings → Tools: OAuth Clients & Tokens sub-card for the exposed `/mcp`
 * endpoint (Phase T9.2). Lists dynamically-registered OAuth 2.0 clients with
 * their scopes and an explicit revoke flow.
 *
 * Honesty rules: tokens are stored server-side ONLY as SHA-256 hashes — this
 * card shows counts, never token material; a missing endpoint renders a calm
 * notice; revocation goes through a confirmation Dialog.
 */
export function McpOauthClientsCard() {
  const [clients, setClients] = useState<McpOauthClient[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<McpOauthClient | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMcpOauthClients();
      setClients(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setClients(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevoke = async (client: McpOauthClient) => {
    setRevokingId(client.id);
    setError(null);
    try {
      await api.revokeMcpOauthClient(client.id);
      setConfirmRevoke(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Users className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
            <span className="text-sm font-medium text-[var(--foreground)]">OAuth Clients &amp; Tokens</span>
            {loading ? null : clients === null ? (
              <Badge variant="muted">Unavailable</Badge>
            ) : (
              <Badge variant={clients.some((c) => c.revokedAt === null) ? "success" : "muted"}>
                {clients.filter((c) => c.revokedAt === null).length} active
              </Badge>
            )}
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--muted-foreground)]">
            Clients registered against the OAuth 2.0 authorization server for the exposed /mcp endpoint.
            Access and refresh tokens are stored only as SHA-256 hashes — raw tokens never appear here.
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Refresh OAuth clients" disabled={loading} onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive" className="mt-3 text-xs">
          {error}
        </Alert>
      ) : null}

      {loading ? (
        <div className="mt-3 flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <span>Loading registered clients…</span>
        </div>
      ) : clients === null ? (
        <div className="mt-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-[11px] text-[var(--subtle-foreground)]">
          Not available on this server yet — the /mcp OAuth authorization server ships with a newer
          Noodlecup server.
        </div>
      ) : clients.length === 0 ? (
        <div className="mt-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-[11px] text-[var(--subtle-foreground)]">
          No OAuth clients registered yet. Remote MCP clients register dynamically (PKCE) when they
          connect.
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {clients.map((client) => {
            const revoked = client.revokedAt !== null;
            return (
              <div
                key={client.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--foreground)]">{client.name}</span>
                    <Badge variant={revoked ? "muted" : "success"}>{revoked ? "Revoked" : "Active"}</Badge>
                    {client.tokenCount !== null && client.tokenCount !== undefined ? (
                      <Badge variant="outline">
                        {client.tokenCount} token{client.tokenCount === 1 ? "" : "s"}
                      </Badge>
                    ) : null}
                  </div>
                  {client.scopes.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {client.scopes.map((scope) => (
                        <Badge key={scope} variant="muted" className="font-mono">
                          {scope}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-1 truncate font-mono text-[10.5px] text-[var(--subtle-foreground)]" title={client.redirectUris.join("\n")}>
                    {client.redirectUris.length > 0 ? client.redirectUris.join(" · ") : "no redirect URIs"}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-[var(--subtle-foreground)]">
                    Registered {new Date(client.createdAt).toLocaleString()}
                    {revoked && client.revokedAt !== null ? ` · revoked ${new Date(client.revokedAt).toLocaleString()}` : ""}
                  </div>
                </div>
                {!revoked ? (
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={revokingId === client.id}
                    onClick={() => setConfirmRevoke(client)}
                    aria-label={`Revoke ${client.name}`}
                  >
                    {revokingId === client.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ShieldX className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Revoke</span>
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={confirmRevoke !== null} onOpenChange={(open) => { if (!open) setConfirmRevoke(null); }}>
        <DialogContent title={`Revoke "${confirmRevoke?.name ?? ""}"?`}>
          <DialogDescription className="mb-3">
            This immediately invalidates the client and every token it holds. The client must re-register
            (dynamic registration + consent) to connect again.
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirmRevoke(null)}>
              Cancel
            </Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={confirmRevoke === null || revokingId !== null}
              onClick={() => { if (confirmRevoke) void handleRevoke(confirmRevoke); }}
            >
              {revokingId !== null ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Revoke client</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}