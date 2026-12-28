import type { ThreadEventRecord } from "@noodlecup/domain";

/**
 * Pure helpers for the Timeline Raw / UI-processing testing toggle.
 * React-free, DOM-free (safe storage guards), data-driven (zero hardcoded
 * event type lists).
 */

export const TIMELINE_RAW_MODE_PREF_KEY = "noodlecup:timeline-raw-mode";

export interface RawEventTypeCount {
  type: string;
  count: number;
}

/** Pretty-print a `payloadJson` string; falls back to raw text if invalid JSON. */
export function formatRawPayload(payloadJson: string): { formatted: string; validJson: boolean } {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return { formatted: JSON.stringify(parsed, null, 2), validJson: true };
  } catch {
    return { formatted: payloadJson, validJson: false };
  }
}

/** Dynamic per-type counts ordered by descending frequency then name. */
export function countRawEventTypes(records: readonly ThreadEventRecord[]): RawEventTypeCount[] {
  const counts = new Map<string, number>();
  for (const rec of records) {
    counts.set(rec.type, (counts.get(rec.type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** Filter raw records by `"all"` or an exact event `type`. */
export function filterRawEvents(
  records: readonly ThreadEventRecord[],
  typeFilter: string,
): ThreadEventRecord[] {
  if (!typeFilter || typeFilter === "all") return [...records];
  return records.filter((rec) => rec.type === typeFilter);
}

/** Serialize records with parsed `payload` objects for copy-paste inspection. */
export function serializeRawEventsJson(records: readonly ThreadEventRecord[]): string {
  const expanded = records.map((rec) => {
    let payload: unknown = rec.payloadJson;
    try {
      payload = JSON.parse(rec.payloadJson);
    } catch {
      /* keep raw string honestly */
    }
    return {
      seq: rec.seq,
      id: rec.id,
      type: rec.type,
      actorId: rec.actorId,
      createdAt: rec.createdAt,
      payload,
    };
  });
  return JSON.stringify(expanded, null, 2);
}

export function readRawModePref(): boolean {
  try {
    return localStorage.getItem(TIMELINE_RAW_MODE_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeRawModePref(enabled: boolean): void {
  try {
    localStorage.setItem(TIMELINE_RAW_MODE_PREF_KEY, enabled ? "1" : "0");
  } catch {
    /* ignore storage errors */
  }
}
