import { useEffect, useState } from "react";

/**
 * Ticks `now` on an interval so relative "Updated … ago" labels re-render
 * without re-fetching anything (blueprint §5 P1-5 — the subscribe-in-label
 * pattern from T3 V1). Only the label consumes it; nothing else re-renders.
 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}