import { z } from "zod";

/**
 * Pure multi-node host/transport descriptors (Phase 4).
 * Aligned with docs/multi-node-fleet-blueprint.md §3-5: per-node
 * ordered transports, honest null latency, SecretStore refs only.
 * No inline key material is ever a valid field (strict objects).
 */

const SecretRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z][A-Za-z0-9._-]*$/, "secretRef must be a SecretStore reference name");

function endpointForKind(kind: string, raw: string): boolean {
  try {
    const url = new URL(raw);
    if (kind === "e2ee-relay") return url.protocol === "wss:" || url.protocol === "ws:";
    if (kind === "tailscale") return url.protocol === "https:";
    return ["http:", "https:", "ws:", "wss:"].includes(url.protocol);
  } catch {
    return false;
  }
}

export const TransportKindSchema = z.enum(["e2ee-relay", "direct-lan", "tailscale"]);
export type TransportKind = z.infer<typeof TransportKindSchema>;

export const TransportDescriptorSchema = z.strictObject({
  kind: TransportKindSchema,
  endpoint: z.string().trim().min(1).max(2048),
  roomId: z.string().trim().min(1).max(256).optional(),
  hostPubFingerprint: z.string().trim().min(1).max(256).optional(),
  /** SecretStore ref for any credential for this transport. Never a raw value. */
  secretRef: SecretRefSchema.optional(),
}).superRefine((t, ctx) => {
  if (!endpointForKind(t.kind, t.endpoint)) {
    ctx.addIssue({ code: "custom", path: ["endpoint"], message: `endpoint protocol does not match transport kind ${t.kind}` });
  }
});

export type TransportDescriptor = z.infer<typeof TransportDescriptorSchema>;

export const PeerHostRoleSchema = z.enum(["workstation", "inference", "vps", "mobile"]);
export type PeerHostRole = z.infer<typeof PeerHostRoleSchema>;

export const PeerHostDescriptorSchema = z.strictObject({
  id: z.string().trim().min(1).max(256),
  label: z.string().trim().min(1).max(256),
  role: PeerHostRoleSchema,
  transports: z.array(TransportDescriptorSchema).min(1).max(16),
  lastSeenAt: z.number().finite().nonnegative().nullable(),
  latencyMs: z.number().finite().nonnegative().nullable(),
});

export type PeerHostDescriptor = z.infer<typeof PeerHostDescriptorSchema>;

export const SelectTransportPrefsSchema = z.strictObject({
  preferredKinds: z.array(TransportKindSchema).max(3).optional(),
  now: z.number().finite().nonnegative().optional(),
  staleAfterMs: z.number().finite().positive().optional(),
  allowRelayFallback: z.boolean().optional(),
  requireFresh: z.boolean().optional(),
});

export type SelectTransportPrefs = z.infer<typeof SelectTransportPrefsSchema>;

export interface TransportSelection {
  transport: TransportDescriptor | null;
  reason: string;
  stale: boolean;
  latencyMs: number | null;
}

export const DEFAULT_STALE_AFTER_MS = 5 * 60 * 1000;
const DEFAULT_PRIORITY: TransportKind[] = ["direct-lan", "tailscale", "e2ee-relay"];

export function isHostStale(host: PeerHostDescriptor, now: number, staleAfterMs: number = DEFAULT_STALE_AFTER_MS): boolean {
  if (host.lastSeenAt === null) return true;
  return now - host.lastSeenAt > staleAfterMs;
}

/**
 * Deterministic transport selection. User preference order wins,
 * then direct-lan > tailscale > e2ee-relay. When the host looks
 * stale/offline, an e2ee-relay transport is still offered as a
 * fallback (unless disabled / requireFresh) but is labelled as
 * such — availability is never fabricated and latency stays as
 * reported (often null).
 */
export function selectBestTransport(rawHost: unknown, rawPrefs: SelectTransportPrefs = {}): TransportSelection {
  const hostParsed = PeerHostDescriptorSchema.safeParse(rawHost);
  if (!hostParsed.success) return { transport: null, reason: "invalid_host_descriptor", stale: true, latencyMs: null };
  const prefsParsed = SelectTransportPrefsSchema.safeParse(rawPrefs);
  if (!prefsParsed.success) return { transport: null, reason: "invalid_preferences", stale: true, latencyMs: hostParsed.data.latencyMs };
  const host = hostParsed.data;
  const prefs = prefsParsed.data;
  const now = prefs.now ?? Date.now();
  const stale = isHostStale(host, now, prefs.staleAfterMs ?? DEFAULT_STALE_AFTER_MS);
  const byKind = (kind: TransportKind) => host.transports.find((t) => t.kind === kind) ?? null;

  const orderedKinds: TransportKind[] = [];
  for (const kind of prefs.preferredKinds ?? []) if (!orderedKinds.includes(kind)) orderedKinds.push(kind);
  for (const kind of DEFAULT_PRIORITY) if (!orderedKinds.includes(kind)) orderedKinds.push(kind);

  if (stale && prefs.requireFresh) {
    return { transport: null, reason: "host_stale_requires_fresh", stale, latencyMs: host.latencyMs };
  }

  if (prefs.preferredKinds && prefs.preferredKinds.length > 0) {
    for (const kind of prefs.preferredKinds) {
      const t = byKind(kind);
      if (t && !(stale && kind !== "e2ee-relay" && prefs.requireFresh)) {
        return { transport: t, reason: stale && t.kind === "e2ee-relay" ? "relay_fallback_stale_host" : "user_preferred", stale, latencyMs: host.latencyMs };
      }
    }
    if (prefs.allowRelayFallback !== false) {
      const relay = byKind("e2ee-relay");
      if (relay) return { transport: relay, reason: "relay_fallback_preferred_unavailable", stale, latencyMs: host.latencyMs };
    }
    return { transport: null, reason: "no_preferred_transport_available", stale, latencyMs: host.latencyMs };
  }

  if (stale) {
    const relay = byKind("e2ee-relay");
    if (relay && prefs.allowRelayFallback !== false) {
      return { transport: relay, reason: "relay_fallback_stale_host", stale, latencyMs: host.latencyMs };
    }
    if (!relay) return { transport: null, reason: "host_offline_no_relay", stale, latencyMs: host.latencyMs };
    return { transport: null, reason: "host_offline_relay_fallback_disabled", stale, latencyMs: host.latencyMs };
  }

  for (const kind of orderedKinds) {
    const t = byKind(kind);
    if (t) return { transport: t, reason: kind === "e2ee-relay" ? "relay_only_available" : "best_available", stale, latencyMs: host.latencyMs };
  }
  return { transport: null, reason: "no_transport_available", stale, latencyMs: host.latencyMs };
}

export class RelayMultiNodeRegistry {
  private readonly hosts = new Map<string, PeerHostDescriptor>();

  register(rawHost: unknown): { ok: true; host: PeerHostDescriptor } | { ok: false; error: string } {
    const parsed = PeerHostDescriptorSchema.safeParse(rawHost);
    if (!parsed.success) return { ok: false, error: "invalid_host_descriptor" };
    this.hosts.set(parsed.data.id, parsed.data);
    return { ok: true, host: parsed.data };
  }

  get(id: string): PeerHostDescriptor | null {
    return this.hosts.get(id) ?? null;
  }

  list(): PeerHostDescriptor[] {
    return [...this.hosts.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  remove(id: string): boolean {
    return this.hosts.delete(id);
  }

  selectFor(id: string, prefs: SelectTransportPrefs = {}): TransportSelection {
    const host = this.hosts.get(id);
    if (!host) return { transport: null, reason: "unknown_host", stale: true, latencyMs: null };
    return selectBestTransport(host, prefs);
  }
}

export function createRelayMultiNodeRegistry(): RelayMultiNodeRegistry {
  return new RelayMultiNodeRegistry();
}
