import { useMemo, useState } from "react";
import { CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import {
  buildHarnessGuideMarkdown,
  deriveSnapshotStatuses,
} from "../../../lib/uiGuideHarness.js";
import { CopyButton } from "../../CopyButton.js";
import { MarkdownRenderer } from "../../markdown/MarkdownRenderer.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import { useHarnessSnapshot } from "./useHarnessSnapshot.js";

/** Relative refresh label — honest, coarse. */
function formatRefreshedAt(timestamp: number | null): string {
  if (timestamp === null) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

/** Live Environment: refreshable secret-free markdown preamble for agents. */
export function EnvSnapshotSection() {
  const { snapshot, loading, errors, refresh } = useHarnessSnapshot();
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  const markdown = useMemo(() => buildHarnessGuideMarkdown(snapshot), [snapshot]);
  const statuses = deriveSnapshotStatuses(snapshot);
  const allErrorNotes = Object.values(errors);

  const handleRefresh = () => {
    refresh();
    setRefreshedAt(Date.now());
    setTick((t) => t + 1); // re-render the relative timestamp
  };

  const lastRefreshed = refreshedAt ?? snapshot.generatedAt;

  return (
    <div className="flex flex-col gap-3" data-tick={tick}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Live Environment</h2>
          <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
            A secret-free snapshot of this Noodlecup instance — paste it into an agent thread as context. Built from
            live harnesses, profiles, MCP servers, and presets; names and counts only, never values.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={handleRefresh} disabled={loading}>
          <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden />
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {statuses.map((status) => (
            <Badge key={status.id} variant={status.loaded ? "success" : "destructive"}>
              {status.loaded ? (
                <CheckCircle2 className="h-3 w-3" aria-hidden />
              ) : (
                <XCircle className="h-3 w-3" aria-hidden />
              )}
              {status.label} {status.loaded ? "loaded" : "unavailable"}
            </Badge>
          ))}
          <span className="ml-auto text-[11px] text-[var(--subtle-foreground)]">
            Refreshed {formatRefreshedAt(lastRefreshed)}
          </span>
        </div>
      </Card>

      {allErrorNotes.length > 0 ? (
        <Alert variant="warning">
          Some sources degraded honestly: {allErrorNotes.join(" · ")} — the guide below notes what is missing.
        </Alert>
      ) : null}

      <Card className="p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
            Agent guide preamble
          </span>
          <CopyButton text={markdown} label="Copy agent guide" showLabel />
        </div>
        <div className="md-body max-h-[480px] overflow-y-auto text-[13px]">
          <MarkdownRenderer text={markdown} />
        </div>
      </Card>
    </div>
  );
}
