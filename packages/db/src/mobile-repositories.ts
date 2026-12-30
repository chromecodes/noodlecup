import { randomUUID } from "node:crypto";
import {
  DEFAULT_DEVICE_SCOPES,
  DeviceScopeSchema,
  NotificationLevelSchema,
  NotificationSettingLevelSchema,
  NotificationSettingsSchema,
  PushPlatformSchema,
  type DeviceScope,
  type NotificationSettings,
  type PairedDevice,
  type PatchNotificationSettingsInput,
  type PushPlatform,
} from "@noodlecup/domain";
import type { SqliteDb } from "./client.js";

const nowMs = () => Date.now();
const uid = () => randomUUID();

export type PairedDeviceRecord = PairedDevice;

export interface PairingTokenRecord {
  id: string;
  actorId: string;
  codeHash: string;
  pinHash: string | null;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
}

export interface PushSubscriptionRecord {
  id: string;
  deviceId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  platform: PushPlatform | null;
  lastSeenAt: number | null;
  createdAt: number;
}

function parseScopes(raw: unknown): DeviceScope[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: DeviceScope[] = [];
    for (const entry of parsed) {
      const result = DeviceScopeSchema.safeParse(entry);
      if (result.success) out.push(result.data);
    }
    return out;
  } catch {
    return [];
  }
}

function parsePlatform(raw: unknown): PushPlatform | null {
  if (raw === null || raw === undefined) return null;
  const parsed = PushPlatformSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function toPairedDevice(r: any): PairedDeviceRecord {
  return {
    id: String(r.id),
    actorId: String(r.actor_id),
    name: String(r.name),
    scopes: parseScopes(r.scopes_json),
    lastSeenAt: r.last_seen_at === null || r.last_seen_at === undefined ? null : Number(r.last_seen_at),
    revokedAt: r.revoked_at === null || r.revoked_at === undefined ? null : Number(r.revoked_at),
    createdAt: Number(r.created_at),
  };
}

function toPairingToken(r: any): PairingTokenRecord {
  return {
    id: String(r.id),
    actorId: String(r.actor_id),
    codeHash: String(r.code_hash),
    pinHash: r.pin_hash === null || r.pin_hash === undefined ? null : String(r.pin_hash),
    expiresAt: Number(r.expires_at),
    consumedAt: r.consumed_at === null || r.consumed_at === undefined ? null : Number(r.consumed_at),
    createdAt: Number(r.created_at),
  };
}

function toPushSubscription(r: any): PushSubscriptionRecord {
  return {
    id: String(r.id),
    deviceId: String(r.device_id),
    endpoint: String(r.endpoint),
    p256dh: String(r.p256dh),
    auth: String(r.auth),
    platform: parsePlatform(r.platform),
    lastSeenAt: r.last_seen_at === null || r.last_seen_at === undefined ? null : Number(r.last_seen_at),
    createdAt: Number(r.created_at),
  };
}

function toNotificationSettings(r: any): NotificationSettings {
  const defaultLevel = NotificationSettingLevelSchema.safeParse(r.default_level);
  const childLevel = NotificationLevelSchema.safeParse(r.child_level);
  return {
    id: String(r.id),
    defaultLevel: defaultLevel.success ? defaultLevel.data : "all",
    childLevel: childLevel.success ? childLevel.data : "input-only",
    webEnabled: Number(r.web_enabled ?? 1) !== 0,
    mobileEnabled: Number(r.mobile_enabled ?? 1) !== 0,
    activeDeviceFirst: Number(r.active_device_first ?? 0) !== 0,
    updatedAt: Number(r.updated_at),
  };
}

const PAIRED_DEVICE_COLUMNS =
  "id, actor_id, name, scopes_json, last_seen_at, revoked_at, created_at";

export class PairedDevicesRepository {
  constructor(private db: SqliteDb) {}

  create(input: {
    id?: string;
    actorId: string;
    name: string;
    tokenHash: string;
    scopes?: readonly DeviceScope[];
    now?: number;
  }): PairedDeviceRecord {
    const ts = input.now ?? nowMs();
    const id = input.id ?? uid();
    const scopes = input.scopes ? [...input.scopes] : [...DEFAULT_DEVICE_SCOPES];
    this.db
      .prepare(
        `INSERT INTO paired_devices (id, actor_id, name, token_hash, scopes_json, last_seen_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(id, input.actorId, input.name, input.tokenHash, JSON.stringify(scopes), ts);
    return {
      id,
      actorId: input.actorId,
      name: input.name,
      scopes,
      lastSeenAt: null,
      revokedAt: null,
      createdAt: ts,
    };
  }

  list(actorId?: string): PairedDeviceRecord[] {
    const rows = (actorId === undefined
      ? this.db
          .prepare(
            `SELECT ${PAIRED_DEVICE_COLUMNS} FROM paired_devices ORDER BY created_at DESC, id DESC`,
          )
          .all()
      : this.db
          .prepare(
            `SELECT ${PAIRED_DEVICE_COLUMNS} FROM paired_devices WHERE actor_id = ? ORDER BY created_at DESC, id DESC`,
          )
          .all(actorId)) as any[];
    return rows.map(toPairedDevice);
  }

  getById(id: string): PairedDeviceRecord | null {
    const r = this.db
      .prepare(`SELECT ${PAIRED_DEVICE_COLUMNS} FROM paired_devices WHERE id = ?`)
      .get(id) as any;
    return r ? toPairedDevice(r) : null;
  }

  findActiveByTokenHash(tokenHash: string): PairedDeviceRecord | null {
    const r = this.db
      .prepare(
        `SELECT ${PAIRED_DEVICE_COLUMNS} FROM paired_devices WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1`,
      )
      .get(tokenHash) as any;
    return r ? toPairedDevice(r) : null;
  }

  touchLastSeen(id: string, now?: number): boolean {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`UPDATE paired_devices SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(ts, id);
    return Number(res.changes ?? 0) > 0;
  }

  revoke(id: string, now?: number): boolean {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`UPDATE paired_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(ts, id);
    return Number(res.changes ?? 0) > 0;
  }
}

export class PairingTokensRepository {
  constructor(private db: SqliteDb) {}

  create(input: {
    id?: string;
    actorId: string;
    codeHash: string;
    pinHash?: string | null;
    expiresAt: number;
    now?: number;
  }): PairingTokenRecord {
    const ts = input.now ?? nowMs();
    const id = input.id ?? uid();
    const pinHash = input.pinHash ?? null;
    this.db
      .prepare(
        `INSERT INTO pairing_tokens (id, actor_id, code_hash, pin_hash, expires_at, consumed_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(id, input.actorId, input.codeHash, pinHash, input.expiresAt, ts);
    return {
      id,
      actorId: input.actorId,
      codeHash: input.codeHash,
      pinHash,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: ts,
    };
  }

  /** Atomically consume a single-use, unexpired token by QR code SHA-256 hash. */
  consumeByCodeHash(codeHash: string, now?: number): PairingTokenRecord | null {
    const ts = now ?? nowMs();
    const row = this.db
      .prepare(
        `UPDATE pairing_tokens
         SET consumed_at = ?
         WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?
         RETURNING *`,
      )
      .get(ts, codeHash, ts) as any;
    return row ? toPairingToken(row) : null;
  }

  /** Atomically consume a single-use, unexpired token by 6-digit PIN SHA-256 hash. */
  consumeByPinHash(pinHash: string, now?: number): PairingTokenRecord | null {
    const ts = now ?? nowMs();
    const row = this.db
      .prepare(
        `UPDATE pairing_tokens
         SET consumed_at = ?
         WHERE id = (
           SELECT id FROM pairing_tokens
           WHERE pin_hash = ? AND consumed_at IS NULL AND expires_at > ?
           ORDER BY created_at DESC, id DESC
           LIMIT 1
         ) AND consumed_at IS NULL AND expires_at > ?
         RETURNING *`,
      )
      .get(ts, pinHash, ts, ts) as any;
    return row ? toPairingToken(row) : null;
  }

  purgeExpired(now?: number): number {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`DELETE FROM pairing_tokens WHERE expires_at <= ?`)
      .run(ts);
    return Number(res.changes ?? 0);
  }
}

export class PushSubscriptionsRepository {
  constructor(private db: SqliteDb) {}

  upsert(input: {
    id?: string;
    deviceId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    platform?: PushPlatform | null;
    now?: number;
  }): PushSubscriptionRecord {
    const ts = input.now ?? nowMs();
    const id = input.id ?? uid();
    const platform = input.platform ?? null;
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (id, device_id, endpoint, p256dh, auth, platform, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           device_id = excluded.device_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           platform = excluded.platform,
           last_seen_at = excluded.last_seen_at`,
      )
      .run(id, input.deviceId, input.endpoint, input.p256dh, input.auth, platform, ts, ts);
    const row = this.db
      .prepare(`SELECT * FROM push_subscriptions WHERE endpoint = ?`)
      .get(input.endpoint) as any;
    return toPushSubscription(row);
  }

  listAll(): PushSubscriptionRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM push_subscriptions ORDER BY created_at DESC, id DESC`)
        .all() as any[]
    ).map(toPushSubscription);
  }

  listByDevice(deviceId: string): PushSubscriptionRecord[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM push_subscriptions WHERE device_id = ? ORDER BY created_at DESC, id DESC`,
        )
        .all(deviceId) as any[]
    ).map(toPushSubscription);
  }

  deleteByEndpoint(endpoint: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`)
      .run(endpoint);
    return Number(res.changes ?? 0) > 0;
  }

  deleteByDevice(deviceId: string): number {
    const res = this.db
      .prepare(`DELETE FROM push_subscriptions WHERE device_id = ?`)
      .run(deviceId);
    return Number(res.changes ?? 0);
  }

  touchLastSeen(endpoint: string, now?: number): boolean {
    const ts = now ?? nowMs();
    const res = this.db
      .prepare(`UPDATE push_subscriptions SET last_seen_at = ? WHERE endpoint = ?`)
      .run(ts, endpoint);
    return Number(res.changes ?? 0) > 0;
  }
}

export class NotificationSettingsRepository {
  private static readonly SINGLETON_ID = "default";
  constructor(private db: SqliteDb) {}

  get(now?: number): NotificationSettings {
    const existing = this.db
      .prepare(`SELECT * FROM notification_settings WHERE id = ?`)
      .get(NotificationSettingsRepository.SINGLETON_ID) as any;
    if (existing) return toNotificationSettings(existing);

    const ts = now ?? nowMs();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO notification_settings
          (id, default_level, child_level, web_enabled, mobile_enabled, active_device_first, updated_at)
         VALUES (?, 'all', 'input-only', 1, 1, 0, ?)`,
      )
      .run(NotificationSettingsRepository.SINGLETON_ID, ts);
    const seeded = this.db
      .prepare(`SELECT * FROM notification_settings WHERE id = ?`)
      .get(NotificationSettingsRepository.SINGLETON_ID) as any;
    return toNotificationSettings(seeded);
  }

  patch(input: PatchNotificationSettingsInput, now?: number): NotificationSettings {
    const ts = now ?? nowMs();
    const cur = this.get(ts);
    const next = NotificationSettingsSchema.parse({
      id: NotificationSettingsRepository.SINGLETON_ID,
      defaultLevel: input.defaultLevel ?? cur.defaultLevel,
      childLevel: input.childLevel ?? cur.childLevel,
      webEnabled: input.webEnabled ?? cur.webEnabled,
      mobileEnabled: input.mobileEnabled ?? cur.mobileEnabled,
      activeDeviceFirst: input.activeDeviceFirst ?? cur.activeDeviceFirst,
      updatedAt: ts,
    });
    this.db
      .prepare(
        `UPDATE notification_settings
         SET default_level = ?, child_level = ?, web_enabled = ?, mobile_enabled = ?, active_device_first = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.defaultLevel,
        next.childLevel,
        next.webEnabled ? 1 : 0,
        next.mobileEnabled ? 1 : 0,
        next.activeDeviceFirst ? 1 : 0,
        next.updatedAt,
        NotificationSettingsRepository.SINGLETON_ID,
      );
    return this.get(ts);
  }
}
