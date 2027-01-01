import { z } from "zod";
import type { SecretStore } from "../secrets/store.js";

/**
 * The ONLY payload shape ever sent to FCM / UnifiedPush.
 * `.strictObject` rejects any extra key, so plaintext fields
 * (message text, titles, notes) can never ride along.
 */
export const WakePayloadSchema = z.strictObject({
  type: z.literal("wake"),
  hostHintId: z.string().trim().min(1).max(128),
  event: z.enum(["message", "permission", "status"]),
  ts: z.number().int().nonnegative().finite(),
});

export type WakePayload = z.infer<typeof WakePayloadSchema>;
export type WakeEvent = WakePayload["event"];

export const WakeTargetSchema = z.strictObject({
  hostHintId: z.string().trim().min(1).max(128),
  kind: z.enum(["unifiedpush", "fcm"]),
  /** SecretStore ref holding the push endpoint URL. Never a raw URL. */
  endpointRef: z.string().trim().min(1).max(256),
  /** Optional SecretStore ref holding the provider server key. Never a raw value. */
  serverKeyRef: z.string().trim().min(1).max(256).optional(),
});

export type WakeTarget = z.infer<typeof WakeTargetSchema>;

export type WakeDispatchResult =
  | { ok: true; configured: true; hostHintId: string; event: WakeEvent; status: number }
  | {
      ok: false;
      configured: boolean;
      code: string;
      reason: string;
      hostHintId: string | null;
      event: WakeEvent | null;
      retryAfterMs: number | null;
    };

export interface RelayPushWakeOptions {
  secretStore?: SecretStore | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  cooldownMs?: number;
  timeoutMs?: number;
  /** Loopback http:// endpoints are accepted only when this is true (tests). */
  allowLoopbackHttp?: boolean;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export const DEFAULT_WAKE_COOLDOWN_MS = 30_000;
export const DEFAULT_WAKE_TIMEOUT_MS = 5_000;

export function createWakePayload(input: unknown): WakePayload {
  return WakePayloadSchema.parse(input);
}

function validateEndpoint(raw: string, allowLoopbackHttp: boolean): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && allowLoopbackHttp && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return url.toString();
  }
  return null;
}

function failed(
  code: string,
  reason: string,
  configured: boolean,
  hostHintId: string | null,
  event: WakeEvent | null,
  retryAfterMs: number | null = null,
): WakeDispatchResult {
  return { ok: false, configured, code, reason, hostHintId, event, retryAfterMs };
}

/**
 * Zero-plaintext wake-ping dispatcher (Phase 4, blueprint §2.5).
 * Sends only the strict wake payload; secrets are read via SecretStore
 * refs and never appear in results, errors, or logs produced here.
 */
export class RelayPushWakeDispatcher {
  private readonly secretStore: SecretStore | null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly cooldownMs: number;
  private readonly timeoutMs: number;
  private readonly allowLoopbackHttp: boolean;
  private readonly lastSentByHost = new Map<string, number>();

  constructor(opts: RelayPushWakeOptions = {}) {
    this.secretStore = opts.secretStore ?? null;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? (() => Date.now());
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_WAKE_COOLDOWN_MS;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_WAKE_TIMEOUT_MS;
    this.allowLoopbackHttp = opts.allowLoopbackHttp ?? false;
  }

  async dispatch(rawPayload: unknown, rawTarget: unknown): Promise<WakeDispatchResult> {
    const payloadParsed = WakePayloadSchema.safeParse(rawPayload);
    if (!payloadParsed.success) {
      return failed("invalid_payload", "wake payload must contain only type, hostHintId, event, ts", false, null, null);
    }
    const payload = payloadParsed.data;
    const targetParsed = WakeTargetSchema.safeParse(rawTarget);
    if (!targetParsed.success || targetParsed.data.hostHintId !== payload.hostHintId) {
      return failed("invalid_target", "wake target is invalid or does not match hostHintId", false, payload.hostHintId, payload.event);
    }
    const target = targetParsed.data;

    if (!this.secretStore) {
      return failed("secret_store_not_configured", "no SecretStore configured", false, payload.hostHintId, payload.event);
    }

    const nowMs = this.now();
    const last = this.lastSentByHost.get(payload.hostHintId);
    if (last !== undefined && nowMs - last < this.cooldownMs) {
      return failed("cooldown", "wake ping suppressed by per-host cooldown", true, payload.hostHintId, payload.event, this.cooldownMs - (nowMs - last));
    }

    let endpointRaw: string | null = null;
    let serverKey: string | null = null;
    try {
      endpointRaw = await this.secretStore.get(target.endpointRef);
      if (target.serverKeyRef) serverKey = await this.secretStore.get(target.serverKeyRef);
    } catch {
      return failed("secret_store_error", "SecretStore lookup failed", false, payload.hostHintId, payload.event);
    }
    if (!endpointRaw || !endpointRaw.trim()) {
      return failed("endpoint_not_configured", "push endpoint is not configured", false, payload.hostHintId, payload.event);
    }
    const endpoint = validateEndpoint(endpointRaw.trim(), this.allowLoopbackHttp);
    if (!endpoint) {
      return failed("invalid_endpoint", "push endpoint must use https", true, payload.hostHintId, payload.event);
    }

    const headers: Record<string, string> = { "content-type": "application/json" };
    if (serverKey) headers.authorization = `Bearer ${serverKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok && res.status !== 202) {
        return failed("push_rejected", `push endpoint returned HTTP ${res.status}`, true, payload.hostHintId, payload.event);
      }
      this.lastSentByHost.set(payload.hostHintId, this.now());
      return { ok: true, configured: true, hostHintId: payload.hostHintId, event: payload.event, status: res.status };
    } catch {
      return failed("push_failed", "push endpoint request failed", true, payload.hostHintId, payload.event);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Test/integration seam: forget cooldown state for one host. */
  resetCooldown(hostHintId?: string): void {
    if (hostHintId === undefined) this.lastSentByHost.clear();
    else this.lastSentByHost.delete(hostHintId);
  }
}

export function createRelayPushWakeDispatcher(opts: RelayPushWakeOptions = {}): RelayPushWakeDispatcher {
  return new RelayPushWakeDispatcher(opts);
}
