import { useEffect, useState } from "react";
import { Download, Loader2, ShieldAlert } from "lucide-react";
import { api, isMissingEndpoint } from "../../api.js";
import type { McpImportCandidate } from "../../lib/connectionsTypes.js";
import { filterImportableCandidates, importCandidateKey } from "../../lib/mcpPresets.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";

export interface McpImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful import so the caller can reload its server list. */
  onImported: () => void | Promise<void>;
}

/**
 * Settings → Tools: import MCP servers from host CLI configs (Claude, Codex,
 * Gemini, OpenCode) — Phase T4–T7 blueprint §4.5.
 *
 * Security banner is explicit: only server names, commands, URLs, and
 * env/header KEY NAMES are imported; raw secrets and auth tokens (including
 * `mcp-auth.json`) are never read. Candidates that already exist are shown
 * but cannot be re-imported.
 */
export function McpImportDialog({ open, onOpenChange, onImported }: McpImportDialogProps) {
  const [candidates, setCandidates] = useState<McpImportCandidate[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelected(new Set());
    setCandidates(null);
    api
      .previewMcpImport()
      .then((list) => {
        if (cancelled) return;
        setCandidates(list);
        // Pre-check everything importable (skip already-existing servers).
        setSelected(new Set(list.filter((c) => !c.alreadyExists).map(importCandidateKey)));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (isMissingEndpoint(e)) {
          setCandidates(null); // calm "not available yet" notice below
        } else {
          setError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleImport = async () => {
    if (!candidates) return;
    setImporting(true);
    setError(null);
    try {
      const picked = filterImportableCandidates(candidates, selected);
      await api.applyMcpImport(picked);
      await onImported();
      onOpenChange(false);
    } catch (e) {
      if (isMissingEndpoint(e)) {
        setError("Not available on this server yet.");
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setImporting(false);
    }
  };

  const selectedCount = candidates
    ? filterImportableCandidates(candidates, selected).length
    : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Import from host configs" className="max-w-2xl">
        <DialogDescription className="mb-3">
          Structural preview of Claude, Codex, Gemini, and OpenCode MCP configs on this machine.
        </DialogDescription>

        <Alert variant="warning" className="mb-3 text-xs">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Only server names, commands, URLs, and env/header key names are imported — never raw secrets
            or auth tokens. Credential files (like <span className="font-mono">mcp-auth.json</span>) are
            never read.
          </span>
        </Alert>

        {error ? (
          <Alert variant="destructive" className="mb-3 text-xs">
            {error}
          </Alert>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 p-4 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Scanning host configs…</span>
          </div>
        ) : candidates === null ? (
          <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
            Not available on this server yet — the config importer ships with a newer Noodlecup server.
          </Card>
        ) : candidates.length === 0 ? (
          <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
            No MCP servers found in host configs on this machine.
          </Card>
        ) : (
          <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-1">
            {candidates.map((candidate) => {
              const key = importCandidateKey(candidate);
              const disabled = candidate.alreadyExists;
              return (
                <label
                  key={key}
                  className={
                    disabled
                      ? "flex cursor-not-allowed items-start gap-2.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 opacity-60"
                      : "flex cursor-pointer items-start gap-2.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 transition hover:bg-[var(--state-hover)]"
                  }
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-3.5 w-3.5 accent-[var(--primary)]"
                    checked={selected.has(key) && !disabled}
                    disabled={disabled}
                    onChange={(e) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(key);
                        else next.delete(key);
                        return next;
                      })
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="accent">{candidate.source}</Badge>
                      <span className="text-sm font-medium text-[var(--foreground)]">{candidate.name}</span>
                      <Badge variant="outline" className="font-mono">{candidate.transport}</Badge>
                      {candidate.alreadyExists ? <Badge variant="muted">already exists</Badge> : null}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                      {candidate.transport === "stdio"
                        ? [candidate.command, ...candidate.args].filter(Boolean).join(" ")
                        : candidate.url}
                    </div>
                    {candidate.envNames.length > 0 || candidate.headerNames.length > 0 ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="text-[10.5px] text-[var(--subtle-foreground)]">keys:</span>
                        {candidate.envNames.map((k) => (
                          <Badge key={`env-${k}`} variant="muted" className="font-mono">{k}</Badge>
                        ))}
                        {candidate.headerNames.map((k) => (
                          <Badge key={`hdr-${k}`} variant="muted" className="font-mono">{k}</Badge>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </label>
              );
            })}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                variant="default"
                size="sm"
                disabled={importing || selectedCount === 0}
                onClick={() => void handleImport()}
              >
                {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Download className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>Import selected ({selectedCount})</span>
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
