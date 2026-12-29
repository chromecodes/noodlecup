/**
 * Generic HMAC-verified event webhooks (webhooks-tool-profiles-and-ui-debug
 * blueprint §1). Pure Node module — zero Fastify, zero SQL, zero secrets on
 * disk.
 *
 * Security posture:
 * - HMAC-SHA256 over the exact raw request bytes, compared with
   `crypto.timingSafeEqual` behind a length guard (constant-time; a dummy
   comparison burns the same time when lengths differ).
 * - Replay protection for the `generic` provider: an optional
   `x-noodlecup-timestamp` header (epoch seconds) is covered by the signature
   and must fall within ±5 minutes of "now".
 * - Per-source sliding-window rate limiting (default 60 req / 60 s).
 * - Sources persist as `secretRef`-only JSON — plaintext secrets live
   exclusively in `SecretStore`, never in the file, logs, or responses.
 */

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Hard cap for ingest payloads — enforced before verification. */
export const MAX_WEBHOOK_PAYLOAD_BYTES = 256 * 1024;

/** Default rate limit: requests per sliding window per source. */
export const DEFAULT_WEBHOOK_RATE_LIMIT = 60;
/** Default sliding window length (ms). */
export const DEFAULT_WEBHOOK_RATE_WINDOW_MS = 60_000;

/** `generic` provider replay window: ±5 minutes around now. */
export const WEBHOOK_REPLAY_WINDOW_MS = 5 * 60_000;

export const GENERIC_SIGNATURE_HEADER = "x-noodlecup-signature";
export const GENERIC_TIMESTAMP_HEADER = "x-noodlecup-timestamp";
export const GENERIC_EVENT_HEADER = "x-noodlecup-event";
export const GITHUB_SIGNATURE_HEADER = "x-hub-signature-256";
export const GITHUB_EVENT_HEADER = "x-github-event";
export const SENTRY_SIGNATURE_HEADER = "sentry-hook-signature";
export const SENTRY_EVENT_HEADER = "sentry_hook_resource_type";

// ---------------------------------------------------------------------------
// Source model
// ---------------------------------------------------------------------------

export type WebhookProvider = "generic" | "github" | "sentry";

export const WEBHOOK_PROVIDERS: readonly WebhookProvider[] = ["generic", "github", "sentry"];

export function isWebhookProvider(value: unknown): value is WebhookProvider {
  return typeof value === "string" && (WEBHOOK_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Persisted source record. `secretRef` points into `SecretStore`
 * (`webhook:<id>:secret`) — the plaintext secret value is NEVER persisted here.
 */
export interface WebhookSource {
  id: string;
  name: string;
  provider: WebhookProvider;
  enabled: boolean;
  /** Event-type allowlist (e.g. `["push", "pull_request"]`); empty = all events. */
  eventAllowlist: string[];
  /** SecretStore ref — never the secret value itself. */
  secretRef: string;
  createdAt: number;
  updatedAt: number;
}

export interface NewWebhookSource {
  name: string;
  provider: WebhookProvider;
  enabled?: boolean;
  eventAllowlist?: string[];
  id?: string;
  createdAt?: number;
}

/** SecretStore seam (structural subset of `apps/server/src/secrets/store.ts`). */
export interface WebhookSecretStore {
  get(ref: string): Promise<string | null>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

/** Canonical SecretStore ref for a source id. */
export function webhookSecretRef(sourceId: string): string {
  return `webhook:${sourceId}:secret`;
}

// ---------------------------------------------------------------------------
// WebhookSourceStore — clean interface + atomic JSON file adapter
// ---------------------------------------------------------------------------

export interface WebhookSourceStore {
  list(): WebhookSource[];
  get(id: string): WebhookSource | null;
  create(input: NewWebhookSource): WebhookSource;
  patch(id: string, patch: WebhookSourcePatch): WebhookSource | null;
  delete(id: string): boolean;
}

export interface WebhookSourcePatch {
  name?: string;
  provider?: WebhookProvider;
  enabled?: boolean;
  eventAllowlist?: string[];
}

interface WebhookSourceFile {
  version: 1;
  sources: WebhookSource[];
}

/**
 * Defensive strip: even if a caller smuggles a plaintext secret into a source
 * object, it never reaches disk. Only `secretRef` (a reference, not a value)
 * is allowed to survive.
 */
const SECRET_VALUE_KEYS = new Set(["secret", "secretValue", "webhookSecret", "secret_value"]);

function sanitizeSource(source: WebhookSource): WebhookSource {
  const clean: WebhookSource = { ...source };
  for (const key of SECRET_VALUE_KEYS) delete (clean as unknown as Record<string, unknown>)[key];
  return clean;
}

export function createFileWebhookSourceStore(opts: { file: string; now?: () => number }): WebhookSourceStore {
  const file = opts.file;
  const now = opts.now ?? Date.now;
  let sources: WebhookSource[] = loadSources(file);

  function persist(): void {
    writeSourcesAtomic(file, { version: 1, sources: sources.map(sanitizeSource) });
  }

  return {
    list: () => sources.map((s) => ({ ...s })),
    get: (id) => {
      const found = sources.find((s) => s.id === id);
      return found ? { ...found } : null;
    },
    create: (input) => {
      const ts = now();
      const id = input.id ?? randomUUID();
      const source: WebhookSource = {
        id,
        name: input.name,
        provider: input.provider,
        enabled: input.enabled ?? true,
        eventAllowlist: [...(input.eventAllowlist ?? [])],
        secretRef: webhookSecretRef(id),
        createdAt: input.createdAt ?? ts,
        updatedAt: ts,
      };
      sources = [...sources, source];
      persist();
      return { ...source };
    },
    patch: (id, patch) => {
      const index = sources.findIndex((s) => s.id === id);
      if (index === -1) return null;
      const current = sources[index]!;
      const next: WebhookSource = {
        ...current,
        ...("name" in patch && patch.name !== undefined ? { name: patch.name } : {}),
        ...("provider" in patch && patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...("enabled" in patch && patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...("eventAllowlist" in patch && patch.eventAllowlist !== undefined
          ? { eventAllowlist: [...patch.eventAllowlist] }
          : {}),
        updatedAt: now(),
      };
      const updated = sanitizeSource(next);
      sources = sources.map((s) => (s.id === id ? updated : s));
      persist();
      return { ...updated };
    },
    delete: (id) => {
      const before = sources.length;
      sources = sources.filter((s) => s.id !== id);
      if (sources.length === before) return false;
      persist();
      return true;
    },
  };
}

function loadSources(file: string): WebhookSource[] {
  try {
    const raw = readFileSyncUtf8(file);
    const parsed = JSON.parse(raw) as Partial<WebhookSourceFile>;
    if (!Array.isArray(parsed.sources)) return [];
    return parsed.sources
      .filter((s): s is WebhookSource => isWebhookProvider(s?.provider) && typeof s?.id === "string")
      .map((s) => ({
        id: s.id,
        name: typeof s.name === "string" ? s.name : s.id,
        provider: s.provider,
        enabled: s.enabled !== false,
        eventAllowlist: Array.isArray(s.eventAllowlist) ? s.eventAllowlist.filter((e): e is string => typeof e === "string") : [],
        secretRef: typeof s.secretRef === "string" ? s.secretRef : webhookSecretRef(s.id),
        createdAt: typeof s.createdAt === "number" ? s.createdAt : 0,
        updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : 0,
      }));
  } catch {
    // Missing or corrupt file → empty store (never throw on read).
    return [];
  }
}

// Sync helpers keep the store API synchronous and side-effect honest.
function readFileSyncUtf8(file: string): string {
  return readFileSync(file, "utf8");
}

/** Atomic write: temp file in the same directory (mode 0600) then rename. */
export function writeSourcesAtomic(file: string, data: WebhookSourceFile): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/**
 * Async atomic write variant (used by tests that assert the file mode).
 * Kept exported for future async adapters; the default store stays sync so
 * route handlers stay simple.
 */
export async function writeSourcesAtomicAsync(file: string, data: WebhookSourceFile): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

// ---------------------------------------------------------------------------
// HMAC verification
// ---------------------------------------------------------------------------

export interface WebhookVerificationInput {
  provider: WebhookProvider;
  /** Exact raw request bytes — never a re-serialized string. */
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  secret: string;
  /** Epoch ms; defaults to `Date.now()`. Injectable for replay-window tests. */
  now?: number;
}

export type WebhookVerificationFailure =
  | "missing_signature"
  | "invalid_signature_format"
  | "signature_mismatch"
  | "missing_timestamp"
  | "invalid_timestamp"
  | "replay_window_expired";

export interface WebhookVerificationResult {
  ok: boolean;
  reason?: WebhookVerificationFailure;
}

function headerString(headers: Record<string, string | string[] | undefined>, name: string): string | null {
  const raw = headers[name];
  if (typeof raw === "string" && raw.length > 0) return raw;
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "string") return raw[0]!;
  return null;
}

/**
 * Constant-time hex digest comparison. When lengths differ (a malformed
 * signature), a dummy same-length comparison keeps timing flat — comparison
 * duration must not leak how much of the digest prefix matched.
 */
function safeHexEqual(expectedHex: string, receivedHex: string): boolean {
  const expected = Buffer.from(expectedHex, "hex");
  const received = Buffer.from(receivedHex, "hex");
  if (received.length !== expected.length || expected.length === 0) {
    if (expected.length > 0) timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(expected, received);
}

function parseSha256Hex(value: string): string | null {
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(value.trim());
  return match ? match[1]! : null;
}

function parsePlainHex64(value: string): string | null {
  const trimmed = value.trim();
  return /^[0-9a-fA-F]{64}$/.test(trimmed) ? trimmed : null;
}

/** HMAC-SHA256 of `rawBody` as lowercase hex. */
export function computeWebhookHmac(secret: string, rawBody: Buffer): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/**
 * Verify an inbound webhook signature for the given provider. Comparison is
 * constant-time; failure reasons are machine-readable and secret-free.
 */
export function verifyWebhookSignature(input: WebhookVerificationInput): WebhookVerificationResult {
  const { provider, rawBody, secret } = input;
  const nowMs = input.now ?? Date.now();

  if (provider === "generic") {
    const sigHeader = headerString(input.headers, GENERIC_SIGNATURE_HEADER);
    if (sigHeader === null) return { ok: false, reason: "missing_signature" };
    const received = parseSha256Hex(sigHeader);
    if (received === null) return { ok: false, reason: "invalid_signature_format" };

    const tsHeader = headerString(input.headers, GENERIC_TIMESTAMP_HEADER);
    if (tsHeader !== null) {
      const ts = Number(tsHeader);
      if (!Number.isFinite(ts) || ts < 0) return { ok: false, reason: "invalid_timestamp" };
      const tsMs = ts < 1e12 ? ts * 1000 : ts; // accept epoch seconds or ms
      if (Math.abs(nowMs - tsMs) > WEBHOOK_REPLAY_WINDOW_MS) {
        return { ok: false, reason: "replay_window_expired" };
      }
      // Timestamp is covered by the signature: `<ts>.<body>`.
      const covered = Buffer.concat([Buffer.from(tsHeader, "utf8"), Buffer.from([0x2e]), rawBody]);
      const expected = computeWebhookHmac(secret, covered);
      return safeHexEqual(expected, received) ? { ok: true } : { ok: false, reason: "signature_mismatch" };
    }

    const expected = computeWebhookHmac(secret, rawBody);
    return safeHexEqual(expected, received) ? { ok: true } : { ok: false, reason: "signature_mismatch" };
  }

  if (provider === "github") {
    const sigHeader = headerString(input.headers, GITHUB_SIGNATURE_HEADER);
    if (sigHeader === null) return { ok: false, reason: "missing_signature" };
    const received = parseSha256Hex(sigHeader);
    if (received === null) return { ok: false, reason: "invalid_signature_format" };
    const expected = computeWebhookHmac(secret, rawBody);
    return safeHexEqual(expected, received) ? { ok: true } : { ok: false, reason: "signature_mismatch" };
  }

  // sentry — raw hex, no `sha256=` prefix.
  const sigHeader = headerString(input.headers, SENTRY_SIGNATURE_HEADER);
  if (sigHeader === null) return { ok: false, reason: "missing_signature" };
  const received = parsePlainHex64(sigHeader);
  if (received === null) return { ok: false, reason: "invalid_signature_format" };
  const expected = computeWebhookHmac(secret, rawBody);
  return safeHexEqual(expected, received) ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}

/** Provider-specific event-type header read (used for allowlist matching). */
export function readWebhookEventType(provider: WebhookProvider, headers: Record<string, string | string[] | undefined>): string | null {
  const name = provider === "github" ? GITHUB_EVENT_HEADER : provider === "sentry" ? SENTRY_EVENT_HEADER : GENERIC_EVENT_HEADER;
  return headerString(headers, name);
}

/** Empty allowlist = all events allowed. */
export function eventAllowed(source: Pick<WebhookSource, "eventAllowlist">, event: string | null): boolean {
  if (source.eventAllowlist.length === 0) return true;
  if (event === null) return false;
  return source.eventAllowlist.includes(event);
}

// ---------------------------------------------------------------------------
// Sliding-window rate limiter
// ---------------------------------------------------------------------------

export interface SlidingWindowLimiter {
  /** Consume one slot for `key`; `false` when the caller is over the limit. */
  take(key: string, now?: number): boolean;
  /** Seconds until `key` has a free slot (0 when available now). */
  retryAfterSec(key: string, now?: number): number;
  /** Test/ops seam: drop all recorded hits. */
  reset(): void;
}

export function createSlidingWindowLimiter(opts: {
  windowMs: number;
  max: number;
  /** Injectable clock; defaults to `Date.now`. */
  now?: () => number;
}): SlidingWindowLimiter {
  const windowMs = opts.windowMs;
  const max = opts.max;
  const now = opts.now ?? Date.now;
  const hits = new Map<string, number[]>();

  function prune(key: string, ts: number): number[] {
    const list = (hits.get(key) ?? []).filter((t) => ts - t < windowMs);
    hits.set(key, list);
    return list;
  }

  return {
    take(key, at) {
      const ts = at ?? now();
      const list = prune(key, ts);
      if (list.length >= max) return false;
      list.push(ts);
      return true;
    },
    retryAfterSec(key, at) {
      const ts = at ?? now();
      const list = prune(key, ts);
      if (list.length < max) return 0;
      const oldest = list[0]!;
      return Math.max(1, Math.ceil((windowMs - (ts - oldest)) / 1000));
    },
    reset: () => hits.clear(),
  };
}
