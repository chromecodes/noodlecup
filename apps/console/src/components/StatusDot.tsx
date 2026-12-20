export function StatusDot({ status }: { status: string }) {
  if (status === "running") {
    return <span className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" title="running" />;
  }
  if (status === "error") {
    return <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--destructive)]" title="error" />;
  }
  return <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--success)]" title="idle" />;
}
