import type { BrowserUsageSummary } from "@noodlecup/domain";

/** Compact byte formatter for the browser-agent transfer stat. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function BrowserStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2.5" title={title}>
      <div className="text-[11px] text-[var(--subtle-foreground)]">{label}</div>
      <div className="mt-0.5 font-mono text-sm tabular-nums text-[var(--foreground)]">{value}</div>
    </div>
  );
}

/**
 * Browser Agent (this session) compact strip (Limits tab bottom): lightweight
 * current-process counters from `api.browserUsage()`; hidden calmly when the
 * browser agent is unavailable.
 */
export function BrowserUsageStrip({ usage }: { usage: BrowserUsageSummary | null }) {
  if (usage === null) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-4 text-center text-xs text-[var(--muted-foreground)]">
        Browser agent stats unavailable.
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      <BrowserStat label="Tool calls" value={usage.toolCalls.toLocaleString("en")} title="Browser tool calls + forwarded UI input this session" />
      <BrowserStat label="Screencast frames" value={usage.frames.toLocaleString("en")} title="Frames streamed to open browser panels" />
      <BrowserStat label="Screenshots" value={usage.screenshots.toLocaleString("en")} title="Frame captures (including screencast frames)" />
      <BrowserStat label="Open sessions" value={String(usage.openSessions)} title="Currently registered browser sessions" />
      <BrowserStat
        label="Transferred"
        value={formatBytes(usage.bytesTransferred)}
        title="Estimated screencast bytes sent this session"
      />
    </div>
  );
}