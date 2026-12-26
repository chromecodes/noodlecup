import type { MeshNode, MeshStatus } from "./phaseT9Types.js";

/**
 * Pure defensive normalizers for Settings → Connections API responses.
 * Ensures UI cards never crash when a server returns a wrapped envelope
 * (`{ ok, nodes: [...] }` or `{ headscale, tailscale, nodes }`) instead of a
 * flat array/object.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Return `value` as an array, or `[]` when malformed / non-array. */
export function normalizeArrayResponse<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * Normalize `GET /api/mesh/nodes`.
 * Handles both a bare `MeshNode[]` array and the server's
 * `HeadscaleNodeSyncResult` envelope (`{ ok, installed, synced, nodes: [...] }`).
 */
export function normalizeMeshNodes(raw: unknown): MeshNode[] {
  if (Array.isArray(raw)) return raw as MeshNode[];
  if (isRecord(raw) && Array.isArray(raw.nodes)) {
    return raw.nodes as MeshNode[];
  }
  return [];
}

function asMeshMode(value: unknown): MeshStatus["mode"] {
  if (value === "tailscale_saas" || value === "headscale_self_hosted") return value;
  return "local_only";
}

/**
 * Normalize `GET /api/mesh/status`.
 * Handles both flat `MeshStatus` and the server's `fullStatus()` shape:
 * `{ mode, settings, headscale: { installed, version, managedRunning, error }, tailscale: { installed }, nodes: [...] }`.
 */
export function normalizeMeshStatus(raw: unknown): MeshStatus | null {
  if (!isRecord(raw)) return null;

  // Flat MeshStatus shape.
  if (typeof raw.installed === "boolean" && typeof raw.running === "boolean") {
    return {
      installed: raw.installed,
      running: raw.running,
      mode: asMeshMode(raw.mode),
      ...(raw.submode === "managed" || raw.submode === "external" ? { submode: raw.submode } : {}),
      version: typeof raw.version === "string" ? raw.version : null,
      nodeCount: typeof raw.nodeCount === "number" ? raw.nodeCount : null,
      ...(typeof raw.tailscaleInstalled === "boolean" ? { tailscaleInstalled: raw.tailscaleInstalled } : {}),
      ...(typeof raw.exposeMcp === "boolean" ? { exposeMcp: raw.exposeMcp } : {}),
      error: typeof raw.error === "string" ? raw.error : null,
    };
  }

  // Nested fullStatus() shape returned by apps/server HeadscaleService.
  const headscale = isRecord(raw.headscale) ? raw.headscale : null;
  const tailscale = isRecord(raw.tailscale) ? raw.tailscale : null;
  const settings = isRecord(raw.settings) ? raw.settings : null;
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : null;
  if (headscale) {
    return {
      installed: headscale.installed === true,
      running: headscale.managedRunning === true || headscale.running === true,
      mode: asMeshMode(raw.mode ?? settings?.mode),
      ...(headscale.submode === "managed" || headscale.submode === "external" ? { submode: headscale.submode } : {}),
      version: typeof headscale.version === "string" ? headscale.version : null,
      nodeCount: nodes ? nodes.length : null,
      ...(tailscale ? { tailscaleInstalled: tailscale.installed === true } : {}),
      ...(typeof settings?.exposeMcp === "boolean" ? { exposeMcp: settings.exposeMcp } : {}),
      error: typeof headscale.error === "string" ? headscale.error : null,
    };
  }

  return null;
}
