import { useCallback, useEffect, useRef, useState } from "react";
import { Cpu, Loader2 } from "lucide-react";
import { api } from "../api.js";
import type { ProcessListResult } from "../lib/phaseT9Types.js";
import { formatProcessLoadLine } from "../lib/perfFormat.js";
import { cn } from "../lib/cn.js";

const REFRESH_INTERVAL_MS = 20_000;

/**
 * Phase T9 D7 — compact live process/memory pill.
 *
 * Shows the honest server-side summary (`4 running · 1.2 GB / 16.0 GB`) in
 * tab headers. When `/api/processes` is unavailable the pill renders an
 * em dash — never fabricated zeros. Click refreshes immediately; a gentle
 * 20s interval keeps it live while the tab is mounted.
 */
export function ProcessPill({ className }: { className?: string }) {
  const [payload, setPayload] = useState<ProcessListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listProcesses();
      if (mountedRef.current) setPayload(res.ok ? res.data : null);
    } catch {
      if (mountedRef.current) setPayload(null);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const timer = setInterval(() => void load(), REFRESH_INTERVAL_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
    };
  }, [load]);

  const summary = payload?.summary ?? null;
  const label = formatProcessLoadLine(summary);

  return (
    <button
      type="button"
      onClick={() => void load()}
      disabled={loading}
      title={
        summary === null
          ? "Process & memory monitor not available on this server yet — click to retry."
          : `${summary.activeCount} active background process(es) · ${formatProcessLoadLine(summary)}${
              summary.tmuxAvailable ? " · tmux backend available" : " · tmux not installed"
            }`
      }
      aria-label={`Background processes: ${label}`}
      className={cn(
        "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 font-mono text-[10px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-60",
        className,
      )}
    >
      {loading ? (
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
      ) : (
        <Cpu className="h-3 w-3" aria-hidden="true" />
      )}
      <span className="tabular-nums">{label}</span>
    </button>
  );
}