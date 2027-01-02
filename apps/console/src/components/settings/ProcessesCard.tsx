import { useCallback, useEffect, useState } from "react";
import { Activity, Eye, Loader2, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { api } from "../../api.js";
import type { ListeningPortRecord } from "../../api.js";
import type { ProcessListResult, ProcessRecord } from "../../lib/phaseT9Types.js";
import {
  formatCpuPct,
  formatMemoryBytes,
  formatProcessLoadLine,
  formatUptime,
} from "../../lib/perfFormat.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { CopyButton } from "../CopyButton.js";
import { ListeningPortsList } from "../ListeningPortsList.js";
import { SettingsEmptyState, SettingsGroup } from "./SettingsPrimitives.js";

/**
 * Phase T9 D7 — Processes & Memory card (Settings → Databases & Services).
 *
 * Unified view of managed services, detached PTY terminals, and Noodlecup
 * `tmux` sessions with honest per-process RSS/CPU/uptime (recursive child
 * tree from the server monitor; `null` stays `—`, never fabricated), plus
 * View Output, Copy `tmux attach`, and a confirmed Kill per row.
 */
export function ProcessesCard() {
  const [payload, setPayload] = useState<ProcessListResult | null>(null);
  const [ports, setPorts] = useState<readonly ListeningPortRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [portsError, setPortsError] = useState<string | null>(null);
  const [outputView, setOutputView] = useState<{ process: ProcessRecord; lines: string[] | null; loading: boolean; error: string | null } | null>(null);
  const [killTarget, setKillTarget] = useState<ProcessRecord | null>(null);
  const [killing, setKilling] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [processesRes, portsRes] = await Promise.allSettled([api.listProcesses(), api.listPorts()]);
    if (processesRes.status === "fulfilled") {
      setPayload(processesRes.value.ok ? processesRes.value.data : null);
    } else {
      setError(processesRes.reason instanceof Error ? processesRes.reason.message : String(processesRes.reason));
      setPayload(null);
    }
    if (portsRes.status === "fulfilled") {
      setPorts(portsRes.value.ok ? portsRes.value.data.ports : null);
      setPortsError(null);
    } else {
      setPortsError(portsRes.reason instanceof Error ? portsRes.reason.message : String(portsRes.reason));
      setPorts(null);
    }
    setLoading(false);
  }, []);

  const handleKillPort = useCallback(
    async (port: number) => {
      setPortsError(null);
      try {
        await api.killPort(port);
      } catch (e) {
        setPortsError(e instanceof Error ? e.message : String(e));
      }
      await load();
    },
    [load],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const openOutput = async (process: ProcessRecord) => {
    setOutputView({ process, lines: null, loading: true, error: null });
    try {
      const res = await api.getProcessOutput(process.id, 200);
      if (!res.ok) {
        setOutputView({ process, lines: null, loading: false, error: "Not available on this server yet." });
      } else {
        setOutputView({
          process,
          lines: res.data.lines,
          loading: false,
          error: res.data.error ?? null,
        });
      }
    } catch (e) {
      setOutputView({ process, lines: null, loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const handleKill = async () => {
    if (!killTarget) return;
    setKilling(true);
    setError(null);
    try {
      await api.killProcess(killTarget.id);
      setKillTarget(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setKilling(false);
    }
  };

  const summary = payload?.summary ?? null;
  const processes = payload?.processes ?? [];

  return (
    <SettingsGroup
      title="Processes & Memory"
      description="Managed services, detached terminals, and Noodlecup tmux sessions — recursive child-tree memory, CPU, and uptime. Unreported values stay honest dashes."
      divided={false}
      actions={
        <>
          {summary ? (
            <span className="font-mono text-[11px] text-[var(--muted-foreground)]" title="Active processes · RSS vs host RAM">
              {formatProcessLoadLine(summary)}
            </span>
          ) : null}
          {summary && !summary.tmuxAvailable ? (
            <Badge variant="muted" title="The tmux persistence backend needs the tmux binary installed.">
              tmux not installed
            </Badge>
          ) : null}
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void load()}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Refresh</span>
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-4">

      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {loading ? (
        <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading processes…</span>
        </Card>
      ) : payload === null ? (
        <SettingsEmptyState
          icon={<Activity />}
          title="Not available on this server yet."
          description="The process & memory monitor ships with a newer Noodlecup server."
        />
      ) : processes.length === 0 ? (
        <SettingsEmptyState
          icon={<Activity />}
          title="No background processes running."
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-left text-[10px] uppercase tracking-wider text-[var(--subtle-foreground)]">
                <th className="px-3 py-2 font-medium">Process</th>
                <th className="px-3 py-2 font-medium">Backend</th>
                <th className="px-3 py-2 font-medium">PID</th>
                <th className="px-3 py-2 font-medium">Children</th>
                <th className="px-3 py-2 font-medium">RSS</th>
                <th className="px-3 py-2 font-medium">CPU</th>
                <th className="px-3 py-2 font-medium">Uptime</th>
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {processes.map((process) => (
                <tr key={process.id} className="border-b border-[var(--border-hairline)] last:border-b-0">
                  <td className="max-w-[220px] px-3 py-2">
                    <span className="block truncate font-medium text-[var(--foreground)]" title={process.label}>
                      {process.label}
                    </span>
                    <span className="text-[10px] text-[var(--subtle-foreground)]">
                      {process.kind} · {process.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={process.backend === "tmux" ? "accent" : "muted"}>{process.backend}</Badge>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {process.pid ?? "—"}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {process.childCount ?? "—"}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {formatMemoryBytes(process.rssBytes)}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {formatCpuPct(process.cpuPct)}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {formatUptime(process.startedAt)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="icon-sm" aria-label={`View output of ${process.label}`} title="View recent output" onClick={() => void openOutput(process)}>
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      {process.backend === "tmux" && process.attachCommand ? (
                        <CopyButton text={process.attachCommand} label={`Copy tmux attach for ${process.label}`} />
                      ) : null}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Kill ${process.label}`}
                        title="Kill process (confirmed)"
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => setKillTarget(process)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* Listening ports (shared component, listening-ports blueprint §3.3) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">
          <span>Listening Ports</span>
          <span className="font-mono tabular-nums">
            {ports !== null ? new Set(ports.map((p) => p.port)).size : "—"}
          </span>
        </div>
        <ListeningPortsList ports={ports} loading={loading} error={portsError} onKillPort={handleKillPort} />
      </div>

      {/* View Output drawer */}
      <Dialog open={outputView !== null} onOpenChange={(open) => { if (!open) setOutputView(null); }}>
        <DialogContent title={outputView ? `Output — ${outputView.process.label}` : "Output"} className="max-w-3xl">
          <DialogDescription className="mb-2">
            Recent scrollback (bounded tail). {outputView?.process.backend === "tmux" ? "Captured via tmux capture-pane." : "Read from the process ring buffer."}
          </DialogDescription>
          {outputView?.loading ? (
            <div className="flex items-center gap-2 p-4 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading output…</span>
            </div>
          ) : outputView?.error ? (
            <Alert variant="warning" className="text-xs">{outputView.error}</Alert>
          ) : (outputView?.lines?.length ?? 0) === 0 ? (
            <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">No output captured.</Card>
          ) : (
            <div className="space-y-2">
              {outputView?.process.backend === "tmux" && outputView?.process.attachCommand ? (
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
                    {outputView.process.attachCommand}
                  </code>
                  <CopyButton text={outputView.process.attachCommand} label="Copy tmux attach command" />
                </div>
              ) : null}
              <pre className="max-h-[55vh] overflow-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 font-mono text-[11px] text-[var(--readback-foreground)]">
                {outputView?.lines?.join("\n")}
              </pre>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Kill confirmation */}
      <Dialog open={killTarget !== null} onOpenChange={(open) => { if (!open) setKillTarget(null); }}>
        <DialogContent title={`Kill "${killTarget?.label ?? ""}"?`}>
          <DialogDescription className="mb-3">
            The server stops this cleanly (SIGTERM → timeout → SIGKILL, or{" "}
            <span className="font-mono">tmux kill-session</span>) and audit-logs the action. Unsaved work
            in the process will be lost.
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setKillTarget(null)}>Cancel</Button>
            <Button variant="destructiveSolid" size="sm" disabled={killing} onClick={() => void handleKill()}>
              {killing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>Kill process</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      </div>
    </SettingsGroup>
  );
}