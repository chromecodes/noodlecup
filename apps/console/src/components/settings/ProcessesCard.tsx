import { useCallback, useEffect, useState } from "react";
import { Activity, Eye, Loader2, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { api } from "../../api.js";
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [outputView, setOutputView] = useState<{ process: ProcessRecord; lines: string[] | null; loading: boolean; error: string | null } | null>(null);
  const [killTarget, setKillTarget] = useState<ProcessRecord | null>(null);
  const [killing, setKilling] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listProcesses();
      setPayload(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }, []);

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
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
            <Activity className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
            Processes &amp; Memory
          </h2>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Managed services, detached terminals, and Noodlecup tmux sessions — recursive child-tree
            memory, CPU, and uptime. Unreported values stay honest dashes.
          </p>
        </div>
        <div className="flex items-center gap-2">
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
        </div>
      </div>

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
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          <p>Not available on this server yet.</p>
          <p className="mt-1">The process &amp; memory monitor ships with a newer Noodlecup server.</p>
        </Card>
      ) : processes.length === 0 ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          No background processes running.
        </Card>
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
    </section>
  );
}