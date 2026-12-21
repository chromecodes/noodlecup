import { FlaskConical, Terminal } from "lucide-react";
import { cn } from "../lib/cn.js";

/**
 * Unified provider/harness icon.
 *
 * One shared mark for every Noodlecup harness: crisp inline SVG brand
 * silhouettes drawn with `currentColor` only (no hex colors, no external
 * image CDNs), plus a safe `Terminal` fallback so an icon is never missing
 * or `null`.
 */

/**
 * pi — Pi coding agent's exact pixelated 4×4 block brand mark
 * (`▀▀█ / █▀ █`): six sharp-edged rects on a 5px cell grid with origin
 * (2,2). No strokes, no rounding — the pixels stay crisp at 14–16px.
 */
function PiMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      {/* Row 0: cols 0–2 */}
      <rect x="2" y="2" width="15" height="5" />
      {/* Row 1: col 2 */}
      <rect x="12" y="7" width="5" height="5" />
      {/* Row 2: cols 0, 1, 3 */}
      <rect x="2" y="12" width="10" height="5" />
      <rect x="17" y="12" width="5" height="5" />
      {/* Row 3: cols 0, 3 */}
      <rect x="2" y="17" width="5" height="5" />
      <rect x="17" y="17" width="5" height="5" />
    </svg>
  );
}

/**
 * antigravity — Google Antigravity's filled logo silhouette: an open,
 * rounded-apex "A"-arch without a crossbar, thick through the shoulders and
 * tapering into softly outward-flared curved feet.
 */
function AntigravityMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M2.6 21.5C3.1 15.5 4.6 9.6 7.4 5.6 8.9 3.4 15.1 3.4 16.6 5.6 19.4 9.6 20.9 15.5 21.4 21.5H19C18.3 16.2 17 11.1 14.7 7.6 13.9 6.2 10.1 6.2 9.3 7.6 7 11.1 5.7 16.2 5 21.5Z" />
    </svg>
  );
}

/**
 * opencode — OpenCode's nested-square brand mark: a bold outer square frame
 * with a crisp inner square cutout (`fillRule="evenodd"`), sharp minimal
 * geometry matching opencode.ai/brand.
 */
function OpencodeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M2 2h20v20H2V2Zm5 5v10h10V7H7Z"
      />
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