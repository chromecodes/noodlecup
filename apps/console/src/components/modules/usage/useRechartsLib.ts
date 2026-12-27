import { useEffect, useState } from "react";
import type * as RechartsNS from "recharts";

/**
 * Lazy Recharts loader (same dynamic-import pattern as `ChartBlock`): the
 * chart library loads in its own Vite chunk only when a Usage chart mounts.
 * Type-only import above keeps the main bundle free of recharts at runtime.
 */
export type RechartsLib = typeof RechartsNS;

export function useRechartsLib(): RechartsLib | null {
  const [lib, setLib] = useState<RechartsLib | null>(null);
  useEffect(() => {
    if (lib) return;
    let cancelled = false;
    void import("recharts")
      .then((mod) => { if (!cancelled) setLib(mod as unknown as RechartsLib); })
      .catch(() => { /* chart lib unavailable: the section stays a calm placeholder */ });
    return () => { cancelled = true; };
  }, [lib]);
  return lib;
}