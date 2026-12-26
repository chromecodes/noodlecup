import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, RefreshCw, RotateCw, ShieldCheck, X } from "lucide-react";
import { api, isMissingEndpoint } from "../../api.js";
import type { McpExposeStatus } from "../../lib/connectionsTypes.js";
import { formatMcpExposeUrl } from "../../lib/mcpPresets.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { CopyButton } from "../CopyButton.js";
import { McpOauthClientsCard } from "./McpOauthClientsCard.js";

/**
 * Settings → Tools: the opt-in "Expose Noodlecup /mcp" card (Phase T4–T7
 * blueprint §4.5).
 *
 * Honesty rules: the bearer token is displayed exactly once after rotation and
 * kept only in component state (never localStorage, never re-fetched); a
 * missing Track A endpoint renders a calm notice; the raw token is never part
 * of `McpExposeStatus`.
 */
export function McpExposeCard() {
  // Phase T9.2: the OAuth Clients & Tokens sub-card rides along with the
  // expose card (same /mcp surface), rendered below it.
  return (
    <div className="space-y-4">
      <McpExposeCardInner />
      <McpOauthClientsCard />
    </div>
  );
}

function McpExposeCardInner() {
  const [status, setStatus] = useState<McpExposeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getMcpExposeStatus();
      setStatus(res.ok ? res.data : null);
    } catch (e) {
      if (isMissingEndpoint(e)) {
        setStatus(null);
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRotate = async () => {
    setRotating(true);
    setError(null);
    try {
      const res = await api.rotateMcpExposeToken();
      setOneTimeToken(res.token); // shown once; never persisted anywhere
      await load(); // refresh tokenConfigured / tool count honestly
    } catch (e) {
      if (isMissingEndpoint(e)) {
        setError("Not available on this server yet.");
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setRotating(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
            <span className="text-sm font-medium text-[var(--foreground)]">Expose Noodlecup /mcp</span>
            {loading ? null : status === null ? (
              <Badge variant="muted">Unavailable</Badge>
            ) : (
              <Badge variant={status.enabled ? "success" : "muted"}>
                {status.enabled ? "Enabled" : "Disabled"}
              </Badge>
            )}
            {status?.tokenConfigured ? (
              <Badge variant="outline">
                <KeyRound className="h-3 w-3" aria-hidden="true" />
                <span>Token configured</span>
              </Badge>
            ) : null}
          </div>

          {loading ? (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>Checking expose status…</span>
            </div>
          ) : status === null ? (
            <p className="mt-2 text-xs text-[var(--subtle-foreground)]">
              Not available on this server yet — the /mcp expose endpoint ships with a newer Noodlecup server.
            </p>
          ) : (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
                  {formatMcpExposeUrl(status)}
                </code>
                {status.url ? <CopyButton text={formatMcpExposeUrl(status)} label="Copy endpoint URL" /> : null}
                <span className="text-[11px] text-[var(--subtle-foreground)]">
                  {status.toolCount} tool{status.toolCount === 1 ? "" : "s"} exposed
                </span>
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--muted-foreground)]">
                Remote MCP clients connect with a bearer token. The token lives only in SecretStore on the
                server — this console never receives it again after rotation.
              </p>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" size="sm" disabled={loading || rotating} onClick={() => void handleRotate()}>
            {rotating ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Rotate Bearer Token</span>
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Refresh expose status" disabled={loading} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive" className="mt-3 text-xs">
          {error}
        </Alert>
      ) : null}

      {oneTimeToken !== null ? (
        <div className="mt-3 rounded-[var(--radius)] border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-[var(--warning-text)]">
                New bearer token — shown exactly once
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
                  {oneTimeToken}
                </code>
                <CopyButton text={oneTimeToken} label="Copy token" />
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--warning-text)]">
                Copy it now. Noodlecup never stores this token in the console — closing this box loses it
                forever (rotate again for a new one).
              </p>
            </div>
            <button
              type="button"
              aria-label="Dismiss token"
              onClick={() => setOneTimeToken(null)}
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--warning-text)] transition hover:bg-[var(--state-hover)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
