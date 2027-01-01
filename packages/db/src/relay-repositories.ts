import { randomBytes, randomUUID } from "node:crypto";
import type { SqliteDb } from "./client.js";

/**
 * Noodlecup Mobile v2 E2EE relay persistence (MIGRATION_021_SQL).
 *
 * Mirrors the Mobile Connect v2 repository pattern (`mobile-repositories.ts`):
 * only SHA-256 hashes of pairing codes are stored, device rows carry the
 * public identity key (JWK JSON) only — never private material, never a
 * bearer token — and revocation is a soft `revoked_at` stamp.
 */

const nowMs = (): number => Date.now();
const uid = (): string => randomUUID();

/** 128-bit random room id, base64url (URL-safe, RoomIdSchema-compatible). */
function generateRoomId(): string {
  return randomBytes(16).toString("base64url");
}

export interface RelayConfigRecord {
  id: string;
  enabled: boolean;
  relayUrl: string | null;
  roomId: string;
  epoch: number;
  updatedAt: number;
}

export interface RelayDeviceRecord {
  id: string;
  label: string;
  /** Public identity key, JWK JSON string. Never private material. */
  devicePubJwk: string;
  epoch: number;
  scopes: string[];
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface RelayPairingTokenRecord {
  id: string;
  codeHash: string;
  label: string;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
}

export interface RelayConfigPatch {
  enabled?: boolean;
  relayUrl?: string | null;
  /** Explicitly rotate the room id (and bump epoch) instead of preserving it. */
  rotateRoom?: boolean;
}

function parseScopes(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

function toConfig(r: any): RelayConfigRecord {
  return {
    id: String(r.id),
    enabled: Number(r.enabled ?? 0) !== 0,
    relayUrl: r.relay_url === null || r.relay_url === undefined ? null : String(r.relay_url),
    roomId: String(r.room_id),
    epoch: Number(r.epoch ?? 0),
    updatedAt: Number(r.updated_at),
  };
}

function toDevice(r: any): RelayDeviceRecord {
  return {
    id: String(r.id),
    label: String(r.label ?? ""),
    devicePubJwk: String(r.device_pub_jwk),
    epoch: Number(r.epoch ?? 0),
    scopes: parseScopes(r.scopes_json),
    createdAt: Number(r.created_at),
    lastSeenAt:
      r.last_seen_at === null || r.last_seen_at === undefined ? null : Number(r.last_seen_at),
    revokedAt:
      r.revoked_at === null || r.revoked_at === undefined ? null : Number(r.revoked_at),
  };
}

function toPairingToken(r: any): RelayPairingTokenRecord {
  return {
    id: String(r.id),
    codeHash: String(r.code_hash),
    label: String(r.label ?? ""),
    expiresAt: Number(r.expires_at),
    consumedAt:
      r.consumed_at === null || r.consumed_at === undefined ? null : Number(r.consumed_at),
    createdAt: Number(r.created_at),
  };
}

const CONFIG_COLUMNS = "id, enabled, relay_url, room_id, epoch, updated_at";
const DEVICE_COLUMNS =
  "id, label, device_pub_jwk, epoch, scopes_json, created_at, last_seen_at, revoked_at";
const TOKEN_COLUMNS = "id, code_hash, label, expires_at, consumed_at, created_at";

export class RelayRepository {
  private static readonly SINGLETON_ID = "default";

  constructor(private readonly db: SqliteDb) {}

  // ---- Config (single row) -------------------------------------------------

  /** Lazily seed the singleton row (disabled, fresh room, epoch 0) on first read. */
  getConfig(now?: number): RelayConfigRecord {
    const existing = this.db
      .prepare(`SELECT ${CONFIG_COLUMNS} FROM relay_config WHERE id = ?`)
      .get(RelayRepository.SINGLETON_ID) as any;
    if (existing) return toConfig(existing);
    const ts = now ?? nowMs();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO relay_config (id, enabled, relay_url, room_id, epoch, updated_at)
         VALUES (?, 0, NULL, ?, 0, ?)`,
      )
      .run(RelayRepository.SINGLETON_ID, generateRoomId(), ts);
    const seeded = this.db
      .prepare(`SELECT ${CONFIG_COLUMNS} FROM relay_config WHERE id = ?`)
      .get(RelayRepository.SINGLETON_ID) as any;
    return toConfig(seeded);
  }

  patchConfig(patch: RelayConfigPatch, now?: number): RelayConfigRecord {
    const ts = now ?? nowMs();
    const cur = this.getConfig(ts);
    const nextRoomId = patch.rotateRoom ? generateRoomId() : cur.roomId;
    const nextEpoch = patch.rotateRoom ? cur.epoch + 1 : cur.epoch;
    this.db
      .prepare(
        `UPDATE relay_config
         SET enabled = ?, relay_url = ?, room_id = ?, epoch = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        (patch.enabled ?? cur.enabled) ? 1 : 0,
        patch.relayUrl !== undefined ? patch.relayUrl : cur.relayUrl,
        nextRoomId,
        nextEpoch,
        ts,
        RelayRepository.SINGLETON_ID,
      );
    return this.getConfig(ts);
  }

  /** Bump the room epoch (revocation / rotation). Returns the new epoch. */
  bumpEpoch(now?: number): number {
    const ts = now ?? nowMs();
    const cur = this.getConfig(ts);
    const next = cur.epoch + 1;
    this.db
      .prepare(`UPDATE relay_config SET epoch = ?, updated_at = ? WHERE id = ?`)
      .run(next, ts, RelayRepository.SINGLETON_ID);
    return next;
  }

  // ---- Devices -------------------------------------------------------------

  /**
   * Insert a freshly paired device, or re-register an existing row after a
   * fresh QR pairing (clears `revoked_at`, refreshes the pinned public key).
   */
  upsertDevice(input: {
    id: string;
    label?: string;
    devicePubJwk: string;
    epoch: number;
    scopes?: readonly string[];
    now?: number;
  }): RelayDeviceRecord {
    const ts = input.now ?? nowMs();
    const label = input.label ?? "";
    const scopes = JSON.stringify([...(input.scopes ?? [])]);
    this.db
      .prepare(
        `INSERT INTO relay_devices (id, label, device_pub_jwk, epoch, scopes_json, created_at, last_seen_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           device_pub_jwk = excluded.device_pub_jwk,
           epoch = excluded.epoch,
           scopes_json = excluded.scopes_json,
           last_seen_at = excluded.last_seen_at,
           revoked_at = NULL`,
      )
      .run(input.id, label, input.devicePubJwk, input.epoch, scopes, ts, ts);
    return this.getDevice(input.id) as RelayDeviceRecord;
  }

  getDevice(id: string): RelayDeviceRecord | null {
    const r = this.db
      .prepare(`SELECT ${DEVICE_COLUMNS} FROM relay_devices WHERE id = ?`)
      .get(id) as any;
    return r ? toDevice(r) : null;
  }

  listDevices(): RelayDeviceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT ${DEVICE_COLUMNS} FROM relay_devices ORDER BY created_at DESC, id DESC`,
      )
      .all() as any[];
    return rows.map(toDevice);
  }

  countActiveDevices(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS c FROM relay_devices WHERE revoked_at IS NULL`)
      .get() as any;
    return Number(row?.c ?? 0);
  }

  touchLastSeen(id: string, now?: number): boolean {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`UPDATE relay_devices SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(ts, id);
    return Number(res.changes ?? 0) > 0;
  }

  /** Soft-revoke: stamp `revoked_at`. Returns false when missing/already revoked. */
  revokeDevice(id: string, now?: number): boolean {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`UPDATE relay_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(ts, id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---- Pairing tokens ------------------------------------------------------

  createPairingToken(input: {
    id?: string;
    codeHash: string;
    label?: string;
    expiresAt: number;
    now?: number;
  }): RelayPairingTokenRecord {
    const ts = input.now ?? nowMs();
    const id = input.id ?? uid();
    const label = input.label ?? "";
    this.db
      .prepare(
        `INSERT INTO relay_pairing_tokens (id, code_hash, label, expires_at, consumed_at, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)`,
      )
      .run(id, input.codeHash, label, input.expiresAt, ts);
    return {
      id,
      codeHash: input.codeHash,
      label,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: ts,
    };
  }

  /** Atomically consume a single-use, unexpired pairing token by code hash. */
  consumePairingToken(codeHash: string, now?: number): RelayPairingTokenRecord | null {
    const ts = now ?? nowMs();
    const row = this.db
      .prepare(
        `UPDATE relay_pairing_tokens
         SET consumed_at = ?
         WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?
         RETURNING *`,
      )
      .get(ts, codeHash, ts) as any;
    return row ? toPairingToken(row) : null;
  }

  /** Look up a token row by hash (including consumed/expired) — counts only. */
  getPairingTokenByHash(codeHash: string): RelayPairingTokenRecord | null {
    const row = this.db
      .prepare(`SELECT ${TOKEN_COLUMNS} FROM relay_pairing_tokens WHERE code_hash = ?`)
      .get(codeHash) as any;
    return row ? toPairingToken(row) : null;
  }

  /** Invalidate every unconsumed token (new QR supersedes the previous one). */
  deleteUnconsumedPairingTokens(): number {
    const res = this.db
      .prepare(`DELETE FROM relay_pairing_tokens WHERE consumed_at IS NULL`)
      .run();
    return Number(res.changes ?? 0);
  }

  purgeExpiredPairingTokens(now?: number): number {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`DELETE FROM relay_pairing_tokens WHERE expires_at <= ?`)
      .run(ts);
    return Number(res.changes ?? 0);
  }
}
