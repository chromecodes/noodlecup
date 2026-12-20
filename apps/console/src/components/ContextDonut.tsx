/**
 * Crisp 15×15 inline SVG context-window ring — zero chart-lib dependencies.
 * Color shifts with usage: --muted-foreground → --warning-text (≥75%) →
 * --destructive-text (≥90%). Unknown usage renders a faint track only.
 */
export function ContextDonut({ pct, label }: { pct: number | null; label?: string }) {
  const stroke = 2;
  const r = 6.5;
  const circumference = 2 * Math.PI * r;
  const clamped =
    pct === null || !Number.isFinite(pct) ? null : Math.min(100, Math.max(0, pct));
  const color =
    clamped === null
      ? "var(--muted-foreground)"
      : clamped >= 90
        ? "var(--destructive-text)"
        : clamped >= 75
          ? "var(--warning-text)"
          : "var(--muted-foreground)";
  const ariaLabel =
    label ??
    (clamped === null ? "Context window usage not reported" : `Context window ${Math.round(clamped)}% used`);

  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 15 15"
      role="img"
      aria-label={ariaLabel}
      className="shrink-0"
    >
      <title>{ariaLabel}</title>
      <circle cx="7.5" cy="7.5" r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
      {clamped !== null && clamped > 0 ? (
        <circle
          cx="7.5"
          cy="7.5"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${(clamped / 100) * circumference} ${circumference}`}
          transform="rotate(-90 7.5 7.5)"
        />
      ) : null}
    </svg>
  );
}