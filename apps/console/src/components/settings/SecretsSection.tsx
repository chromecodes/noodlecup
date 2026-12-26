import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { api } from "../../api.js";
import type { SecretRequestRecord } from "../../lib/connectionsTypes.js";
import { formatTimestamp } from "../../lib/cronLabel.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";

const SCOPE_LABELS: Record<string, string> = {
  mcp_env: "MCP env",
  mcp_header: "MCP header",
  global: "Global",
  database: "Database",
  project: "Project",
};

/**
 * Settings → Secrets: pending agent secret requests (Phase T4–T7 blueprint §4.4).
 *
 * Honesty rules: the write-only value input is cleared the instant a request
 * is fulfilled; stored values are never fetched, rendered, or kept in state
 * beyond the active input; a missing Track A backend renders a calm notice
 * instead of an error.
 */
export function SecretsSection() {
  const [requests, setRequests] = useState<SecretRequestRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSecretRequests("pending");
      setRequests(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRequests(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFulfill = async (req: SecretRequestRecord) => {
    const value = values[req.id] ?? "";
    if (!value) return;
    setBusyId(req.id);
    setError(null);
    try {
      await api.fulfillSecretRequest(req.id, value);
      // Clear the write-only input IMMEDIATELY — the value never lives on here.
      setValues((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
      setRequests((prev) => (prev ? prev.filter((r) => r.id !== req.id) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (req: SecretRequestRecord) => {
    setBusyId(req.id);
    setError(null);
    try {
      await api.cancelSecretRequest(req.id);
      setValues((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
      setRequests((prev) => (prev ? prev.filter((r) => r.id !== req.id) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--muted-foreground)]">
          Agents that hit a missing key mid-turn raise a request here. Paste the value once — it goes
          straight to SecretStore and never enters chat, SQLite, or logs.
        </p>
        <Button variant="secondary" size="sm" disabled={loading} onClick={() => void load()}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>Refresh</span>
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {loading ? (
        <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading secret requests…</span>
        </Card>
      ) : requests === null ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          <ShieldCheck className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
          <p>Not available on this server yet.</p>
          <p className="mt-1">The agent secret-request registry ships with a newer Noodlecup server.</p>
        </Card>
      ) : requests.length === 0 ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          <CheckCircle2 className="mx-auto mb-2 h-5 w-5 text-[var(--success)]" aria-hidden="true" />
          <p>No pending secret requests.</p>
          <p className="mx-auto mt-1 max-w-md">
            When an agent needs a missing API key, token, or password mid-turn, its request appears
            here for you to fulfill. Values never enter chat or the database — only SecretStore.
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {requests.map((req) => {
            const isBusy = busyId === req.id;
            const value = values[req.id] ?? "";
            return (
              <Card key={req.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <KeyRound className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                      <span className="text-sm font-medium text-[var(--foreground)]">{req.label}</span>
                      <Badge variant="outline">{SCOPE_LABELS[req.targetScope] ?? req.targetScope}</Badge>
                      {req.envName ? (
                        <Badge variant="muted" className="font-mono">
                          {req.envName}
                        </Badge>
                      ) : null}
                      {req.threadId ? (
                        <Badge variant="muted" title={req.threadId}>
                          thread {req.threadId.slice(0, 8)}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-1.5 text-xs text-[var(--muted-foreground)]">{req.reason}</p>
                    <p className="mt-1 text-[11px] text-[var(--subtle-foreground)]">
                      Requested {formatTimestamp(req.createdAt)}
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Input
                    className="min-w-[220px] flex-1 font-mono text-xs"
                    type="password"
                    autoComplete="off"
                    placeholder="Secret value (write-only — stored in SecretStore)"
                    value={value}
                    disabled={isBusy}
                    onChange={(e) => setValues((prev) => ({ ...prev, [req.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && value) void handleFulfill(req);
                    }}
                  />
                  <Button
                    variant="default"
                    size="sm"
                    disabled={isBusy || !value}
                    onClick={() => void handleFulfill(req)}
                  >
                    {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                    <span>Save to SecretStore</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleCancel(req)}
                  >
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Cancel</span>
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="p-4">
        <div className="text-xs font-medium text-[var(--foreground)]">Where secrets live</div>
        <ul className="mt-2 space-y-1.5 text-xs text-[var(--muted-foreground)]">
          <li>
            <span className="text-[var(--foreground)]">Provider API keys</span> — managed in{" "}
            <span className="text-[var(--foreground)]">Providers</span> (per profile, SecretStore-backed).
          </li>
          <li>
            <span className="text-[var(--foreground)]">MCP env &amp; header secrets</span> — managed in{" "}
            <span className="text-[var(--foreground)]">Tools</span> (write-only per server).
          </li>
          <li>
            <span className="text-[var(--foreground)]">Database DSNs &amp; passwords</span> — managed in{" "}
            <span className="text-[var(--foreground)]">Databases &amp; Services</span>.
          </li>
        </ul>
      </Card>
    </div>
  );
}
