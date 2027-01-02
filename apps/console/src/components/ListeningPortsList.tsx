import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import type { ListeningPortRecord } from "../api.js";
import { cn } from "../lib/cn.js";

const CONFIRM_RESET_MS = 4_000;

export interface ListeningPortsListProps {
  /** `null` = endpoint unavailable (honest "unavailable" state, never zeros). */
  ports: readonly ListeningPortRecord[] | null;
  loading?: boolean;
  error?: string | null;
  /** Kill the listening process(es) on `port` (server enforces confirm + ownership). */
  onKillPort: (port: number) => Promise<void> | void;
  /** When provided, loopback/wildcard ports with a `url` get an Open button. */
  onOpenUrl?: (url: string) => void;
  /** Tighter row padding for the popover's Services tab. */
  compact?: boolean;
}

/**
 * Shared listening-ports list (listening-ports blueprint §3.2), reused by
 * `WorkspaceOverviewPopover` (Services tab) and Settings → `ProcessesCard`.
 * Inline two-click Kill confirm (no native browser dialogs); the Noodlecup server's
 * own port is disabled with a tooltip, never killable from the UI.
 */
export function ListeningPortsList({
  ports,
  loading = false,
  error = null,
  onKillPort,
  onOpenUrl,
  compact = false,
}: ListeningPortsListProps) {
  const [confirmPort, setConfirmPort] = useState<number | null>(null);
  const [busyPort, setBusyPort] = useState<number | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const clearConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearConfirmTimer, [clearConfirmTimer]);

  const handleKillClick = useCallback(
    (port: number) => {
      if (confirmPort !== port) {
        clearConfirmTimer();
        setConfirmPort(port);
        confirmTimerRef.current = window.setTimeout(() => {
          setConfirmPort((cur) => (cur === port ? null : cur));
          confirmTimerRef.current = null;
        }, CONFIRM_RESET_MS);
        return;
      }
      clearConfirmTimer();
      setConfirmPort(null);
      setBusyPort(port);
      void Promise.resolve(onKillPort(port)).finally(() => setBusyPort(null));
    },
    [confirmPort, clearConfirmTimer, onKillPort],
  );

  if (error) {
    return (
      <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--destructive-text)]">
        {error}
      </div>
    );
  }

  if (ports === null) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
        {loading ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" /> : null}
        <span className="mx-auto">Ports unavailable on this host</span>
      </div>
    );
  }

  if (ports.length === 0) {
    return (
      <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
        No listening TCP ports found
      </div>
    );
  }

  return (
    <div className={cn("space-y-1.5", compact && "space-y-1")}>
      {ports.map((port) => {
        const confirming = confirmPort === port.port;
        const busy = busyPort === port.port;
        return (
          <div
            key={`${port.protocol}:${port.bind}:${port.port}:${port.pid ?? "none"}`}
            className={cn(
              "flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)]",
              compact ? "px-2 py-1.5" : "px-2.5 py-2",
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[var(--foreground)]">
                :{port.port}
              </span>
              <span
                className="shrink-0 rounded bg-[var(--surface-recessed)] px-1 py-0 font-mono text-[9.5px] text-[var(--subtle-foreground)]"
                title={`${port.protocol} bind address`}
              >
                {port.bind}
              </span>
              <span className="truncate text-[11px] text-[var(--muted-foreground)]" title="Owning process (binary name only)">
                {port.processName ?? "—"}
                {port.pid !== null ? ` · pid ${port.pid}` : ""}
              </span>
              {port.serviceName ? (
                <span
                  className="shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--surface-selected)] px-1 py-0 text-[9.5px] font-medium text-[var(--foreground)]"
                  title={`Managed service: ${port.serviceName}`}
                >
                  {port.serviceName}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {port.url && onOpenUrl ? (
                <button
                  type="button"
                  onClick={() => onOpenUrl(port.url!)}
                  aria-label={`Open http service on port ${port.port}`}
                  title={`Open ${port.url}`}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[var(--border-hairline)] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                disabled={port.isSelf || busy}
                onClick={() => handleKillClick(port.port)}
                aria-label={
                  port.isSelf
                    ? `Port ${port.port} is owned by the Noodlecup server`
                    : confirming
                      ? `Confirm kill port ${port.port}`
                      : `Kill port ${port.port}`
                }
                title={port.isSelf ? "Noodlecup server" : "Kill listening process (SIGTERM → SIGKILL, audited)"}
                className={cn(
                  "shrink-0 cursor-pointer rounded border px-2 py-0.5 text-[10.5px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50",
                  confirming
                    ? "border-[var(--destructive)] bg-[var(--surface-selected)] text-[var(--destructive-text)]"
                    : "border-[var(--border-hairline)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--destructive-text)]",
                )}
              >
                {busy ? "…" : confirming ? "Confirm?" : "Kill"}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}