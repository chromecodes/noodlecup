import type { ThreadEventRecord } from "@noodlecup/domain";

export interface ParsedThreadEvent {
  seq: number;
  type: string;
  text: string | null;
  toolName: string | null;
  permissionRequestId: string | null;
  isPermission: boolean;
  collapsible: boolean;
  raw: Record<string, unknown>;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function pickText(p: Record<string, unknown>): string | null {
  for (const k of ["text", "content", "message", "body", "delta"]) {
    const v = p[k];
    if (typeof v === "string" && v.length > 0) return v;
    if (Array.isArray(v)) {
      const joined = v.map((x) => (typeof x === "string" ? x : asRecord(x).text)).filter((x): x is string => typeof x === "string").join("");
      if (joined) return joined;
    }
  }
  const nested = asRecord(p.payload);
  if (Object.keys(nested).length > 0) return pickText(nested);
  return null;
}

/** Defensively parse a persisted thread event (payloadJson) for display. */
export function parseThreadEvent(ev: ThreadEventRecord): ParsedThreadEvent {
  let payload: Record<string, unknown> = {};
  try { payload = asRecord(JSON.parse(ev.payloadJson)); } catch { payload = {}; }
  const type = typeof payload.type === "string" ? payload.type : ev.type;
  const tool = asRecord(payload.tool);
  const toolName = (typeof payload.toolName === "string" ? payload.toolName : null)
    ?? (typeof payload.name === "string" && /tool/i.test(type) ? payload.name : null)
    ?? (typeof tool.name === "string" ? tool.name : null);
  const isPermission = /permission/i.test(type);
  const reqId = (typeof payload.requestId === "string" ? payload.requestId : null)
    ?? (typeof payload.id === "string" && isPermission ? payload.id : null)
    ?? (typeof asRecord(payload.permission).requestId === "string" ? String(asRecord(payload.permission).requestId) : null);
  return {
    seq: ev.seq, type,
    text: pickText(payload),
    toolName,
    permissionRequestId: reqId,
    isPermission,
    collapsible: /tool|thinking|reason/i.test(type),
    raw: payload,
  };
}

/** Pending permission request ids visible in a parsed event list. */
export function pendingPermissionIds(events: readonly ParsedThreadEvent[]): string[] {
  const out: string[] = [];
  for (const e of events) if (e.isPermission && e.permissionRequestId && !out.includes(e.permissionRequestId)) out.push(e.permissionRequestId);
  return out;
}
