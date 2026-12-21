import { FlaskConical, Terminal } from "lucide-react";
import antigravityLogo from "../assets/logos/antigravity.svg";
import opencodeDarkLogo from "../assets/logos/opencode-dark.svg";
import opencodeLightLogo from "../assets/logos/opencode-light.svg";
import piLogo from "../assets/logos/pi.svg";
import { cn } from "../lib/cn.js";

/**
 * Unified provider/harness icon backed by the official original SVG logos
 * stored locally in `src/assets/logos/` (bundled by Vite — zero runtime
 * external network requests). Falls back to `Terminal` so an icon is never
 * missing or `null`.
 */
export function ProviderIcon({
  harnessId,
  className,
}: {
  harnessId?: string | null;
  className?: string;
}) {
  const cls = cn("h-3.5 w-3.5 shrink-0 select-none object-contain", className);
  switch (harnessId) {
    case "pi":
      return <img src={piLogo} alt="" aria-hidden="true" draggable={false} className={cls} />;
    case "antigravity":
      return <img src={antigravityLogo} alt="" aria-hidden="true" draggable={false} className={cls} />;
    case "opencode":
      return (
        <>
          <img src={opencodeDarkLogo} alt="" aria-hidden="true" draggable={false} className={cn(cls, "hidden dark:block")} />
          <img src={opencodeLightLogo} alt="" aria-hidden="true" draggable={false} className={cn(cls, "block dark:hidden")} />
        </>
      );
    case "mock":
      return <FlaskConical size={16} aria-hidden="true" className={cls} />;
    default:
      return <Terminal size={16} aria-hidden="true" className={cls} />;
  }
}
