import { FlaskConical, Terminal } from "lucide-react";
import { cn } from "../lib/cn.js";

/**
 * Unified provider/harness icon.
 *
 * One shared mark for every Noodlecup harness: crisp 16×16 inline SVG drawn
 * with `currentColor` only (no hex colors, no external image CDNs), plus a
 * safe `Terminal` fallback so an icon is never missing or `null`.
 */

/** pi — bold geometric π with a softly curled right leg. */
function PiMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M3 4.9h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M6.1 4.9v7.7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path
        d="M10.1 4.9v6.2c0 1.5 1.05 2.5 2.6 2.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** antigravity — clean curved arch with a rounded apex (no harsh corners). */
function AntigravityMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path
        d="M3 13.25V9.5a5 5 0 0 1 10 0v3.75"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** opencode — crisp rounded frame with a terminal prompt glyph. */
function OpencodeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <rect x="2.1" y="2.1" width="11.8" height="11.8" rx="3.2" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M5.3 6.2l2.2 1.8-2.2 1.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M8.8 9.9h2.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function ProviderIcon({
  harnessId,
  className,
}: {
  harnessId?: string | null;
  className?: string;
}) {
  const cls = cn("h-3.5 w-3.5 shrink-0", className);
  switch (harnessId) {
    case "pi":
      return <PiMark className={cls} />;
    case "antigravity":
      return <AntigravityMark className={cls} />;
    case "opencode":
      return <OpencodeMark className={cls} />;
    case "mock":
      return <FlaskConical size={16} aria-hidden="true" className={cls} />;
    default:
      // Safe fallback: never returns null for missing/unknown harness ids.
      return <Terminal size={16} aria-hidden="true" className={cls} />;
  }
}