/** Pure display helpers shared by App/Settings — no React, no RPC. */

/** Honest byte size for humans (1024 base); never fabricates beyond rounding. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

/** Display label for the pinned relay URL: bare host when parseable, raw value otherwise. */
export function relayHostLabel(url: string | null | undefined): string {
  if (!url) return "—";
  try {
    const parsed = new URL(url);
    return parsed.host || url;
  } catch {
    return url;
  }
}
