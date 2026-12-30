import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  DB_STATUS_TABLE_ALLOWLIST,
  MIGRATION_VERSIONS,
  createRepositories,
  getDbStatus,
  openDb,
} from "./index.js";

describe("mobile connect v2 migration + repositories", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "noodlecup-mobile-db-"));
    dbPath = join(dir, "mobile.db");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("applies migration 016 idempotently and exposes tables in DB_STATUS_TABLE_ALLOWLIST", () => {
    const db1 = openDb(dbPath);
    const repos1 = createRepositories(db1);
    repos1.notificationSettings.get(1000);
    db1.close();

    const db2 = openDb(dbPath);
    const migrations = db2
      .prepare(`SELECT version FROM schema_migrations ORDER BY version ASC`)
      .all() as Array<{ version: string }>;
    expect(migrations.map((m) => m.version)).toContain("016");
    expect(MIGRATION_VERSIONS).toContain("016");

    for (const table of [
      "paired_devices",
      "pairing_tokens",
      "push_subscriptions",
      "notification_settings",
    ]) {
      expect(DB_STATUS_TABLE_ALLOWLIST).toContain(table);
    }

    const status = getDbStatus(db2, dbPath);
    expect(status.appliedMigrations).toContain("016");
    expect(status.tableCounts.paired_devices).toBe(0);
    expect(status.tableCounts.pairing_tokens).toBe(0);
    expect(status.tableCounts.push_subscriptions).toBe(0);
    expect(status.tableCounts.notification_settings).toBe(1);

    const indexes = (
      db2.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_paired_devices_actor",
        "idx_pairing_tokens_expires",
        "idx_push_subscriptions_device",
        "idx_pairing_tokens_pin_hash",
      ]),
    );
    db2.close();
  });

  it("consumes pairing tokens atomically (single-use + expiry) for codeHash and pinHash", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);

    // Code consume: valid once, then null.
    const tok1 = repos.pairingTokens.create({
      actorId: "local-user",
      codeHash: "code_hash_1",
      pinHash: "pin_hash_1",
      expiresAt: 5000,
      now: 1000,
    });
    expect(tok1.consumedAt).toBeNull();
    const consumed1 = repos.pairingTokens.consumeByCodeHash("code_hash_1", 2000);
    expect(consumed1?.id).toBe(tok1.id);
    expect(consumed1?.consumedAt).toBe(2000);
    expect(repos.pairingTokens.consumeByCodeHash("code_hash_1", 2001)).toBeNull();
    expect(repos.pairingTokens.consumeByPinHash("pin_hash_1", 2001)).toBeNull();

    // PIN consume: valid once, then null.
    const tok2 = repos.pairingTokens.create({
      actorId: "local-user",
      codeHash: "code_hash_2",
      pinHash: "pin_hash_2",
      expiresAt: 5000,
      now: 1000,
    });
    const consumed2 = repos.pairingTokens.consumeByPinHash("pin_hash_2", 2500);
    expect(consumed2?.id).toBe(tok2.id);
    expect(consumed2?.consumedAt).toBe(2500);
    expect(repos.pairingTokens.consumeByPinHash("pin_hash_2", 2501)).toBeNull();
    expect(repos.pairingTokens.consumeByCodeHash("code_hash_2", 2501)).toBeNull();

    // Duplicate pinHash consumes only the newest single row per call.
    const dupA = repos.pairingTokens.create({
      actorId: "local-user",
      codeHash: "code_hash_dup_a",
      pinHash: "pin_dup",
      expiresAt: 9000,
      now: 1000,
    });
    const dupB = repos.pairingTokens.create({
      actorId: "local-user",
      codeHash: "code_hash_dup_b",
      pinHash: "pin_dup",
      expiresAt: 9000,
      now: 2000,
    });
    expect(repos.pairingTokens.consumeByPinHash("pin_dup", 3000)?.id).toBe(dupB.id);
    expect(repos.pairingTokens.consumeByPinHash("pin_dup", 3001)?.id).toBe(dupA.id);
    expect(repos.pairingTokens.consumeByPinHash("pin_dup", 3002)).toBeNull();

    // Expired tokens cannot be consumed and are purged.
    repos.pairingTokens.create({
      actorId: "local-user",
      codeHash: "code_expired",
      pinHash: "pin_expired",
      expiresAt: 4000,
      now: 1000,
    });
    expect(repos.pairingTokens.consumeByCodeHash("code_expired", 4000)).toBeNull();
    expect(repos.pairingTokens.consumeByPinHash("pin_expired", 4500)).toBeNull();
    const purged = repos.pairingTokens.purgeExpired(5000);
    expect(purged).toBe(3); // tok1, tok2, code_expired (expiresAt <= 5000)
    db.close();
  });

  it("handles paired device lookup, touch, revoke, and never exposes tokenHash", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);

    const d1 = repos.pairedDevices.create({
      actorId: "user-a",
      name: "iPhone",
      tokenHash: "tok_hash_1",
      now: 1000,
    });
    const d2 = repos.pairedDevices.create({
      actorId: "user-b",
      name: "Pixel",
      tokenHash: "tok_hash_2",
      scopes: ["chat"],
      now: 2000,
    });
    expect(d1.scopes).toEqual(["chat", "permissions", "cancel"]);
    expect(d2.scopes).toEqual(["chat"]);
    expect("tokenHash" in d1).toBe(false);

    const all = repos.pairedDevices.list();
    expect(all.map((d) => d.id)).toEqual([d2.id, d1.id]);
    expect(all.every((d) => !("tokenHash" in d) && !("token_hash" in d))).toBe(true);
    expect(repos.pairedDevices.list("user-a").map((d) => d.id)).toEqual([d1.id]);

    expect(repos.pairedDevices.findActiveByTokenHash("tok_hash_1")?.id).toBe(d1.id);
    expect(repos.pairedDevices.touchLastSeen(d1.id, 3000)).toBe(true);
    expect(repos.pairedDevices.getById(d1.id)?.lastSeenAt).toBe(3000);

    expect(repos.pairedDevices.revoke(d1.id, 4000)).toBe(true);
    expect(repos.pairedDevices.revoke(d1.id, 5000)).toBe(false);
    expect(repos.pairedDevices.getById(d1.id)?.revokedAt).toBe(4000);
    expect(repos.pairedDevices.findActiveByTokenHash("tok_hash_1")).toBeNull();
    expect(repos.pairedDevices.touchLastSeen(d1.id, 6000)).toBe(false);
    db.close();
  });

  it("handles push subscription upsert, listing, touch, and delete helpers", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const d1 = repos.pairedDevices.create({
      actorId: "local-user",
      name: "Device 1",
      tokenHash: "h1",
      now: 1000,
    });
    const d2 = repos.pairedDevices.create({
      actorId: "local-user",
      name: "Device 2",
      tokenHash: "h2",
      now: 1001,
    });

    const s1 = repos.pushSubscriptions.upsert({
      deviceId: d1.id,
      endpoint: "https://web.push.apple.com/sub1",
      p256dh: "p1",
      auth: "a1",
      platform: "ios",
      now: 2000,
    });
    expect(s1.platform).toBe("ios");
    expect(s1.createdAt).toBe(2000);

    // Upsert on same endpoint updates keys, deviceId, platform, lastSeenAt while keeping id/createdAt.
    const s1Updated = repos.pushSubscriptions.upsert({
      deviceId: d2.id,
      endpoint: "https://web.push.apple.com/sub1",
      p256dh: "p2",
      auth: "a2",
      platform: "android",
      now: 3000,
    });
    expect(s1Updated.id).toBe(s1.id);
    expect(s1Updated.createdAt).toBe(2000);
    expect(s1Updated.deviceId).toBe(d2.id);
    expect(s1Updated.p256dh).toBe("p2");
    expect(s1Updated.auth).toBe("a2");
    expect(s1Updated.platform).toBe("android");
    expect(s1Updated.lastSeenAt).toBe(3000);

    repos.pushSubscriptions.upsert({
      deviceId: d1.id,
      endpoint: "https://fcm.googleapis.com/fcm/send/2",
      p256dh: "p3",
      auth: "a3",
      now: 3500,
    });

    expect(repos.pushSubscriptions.listAll()).toHaveLength(2);
    expect(repos.pushSubscriptions.listByDevice(d1.id)).toHaveLength(1);
    expect(repos.pushSubscriptions.listByDevice(d2.id)).toHaveLength(1);
    expect(
      repos.pushSubscriptions.touchLastSeen("https://fcm.googleapis.com/fcm/send/2", 4000),
    ).toBe(true);
    expect(repos.pushSubscriptions.listByDevice(d1.id)[0]?.lastSeenAt).toBe(4000);

    expect(repos.pushSubscriptions.deleteByEndpoint("https://fcm.googleapis.com/fcm/send/2")).toBe(
      true,
    );
    expect(repos.pushSubscriptions.deleteByEndpoint("https://fcm.googleapis.com/fcm/send/2")).toBe(
      false,
    );
    expect(repos.pushSubscriptions.deleteByDevice(d2.id)).toBe(1);
    expect(repos.pushSubscriptions.listAll()).toEqual([]);
    db.close();
  });

  it("seeds default notification settings and supports partial patches", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);

    const initial = repos.notificationSettings.get(1000);
    expect(initial).toEqual({
      id: "default",
      defaultLevel: "all",
      childLevel: "input-only",
      webEnabled: true,
      mobileEnabled: true,
      activeDeviceFirst: false,
      updatedAt: 1000,
    });

    const patched1 = repos.notificationSettings.patch(
      { activeDeviceFirst: true, defaultLevel: "input-only" },
      2000,
    );
    expect(patched1).toEqual({
      id: "default",
      defaultLevel: "input-only",
      childLevel: "input-only",
      webEnabled: true,
      mobileEnabled: true,
      activeDeviceFirst: true,
      updatedAt: 2000,
    });

    const patched2 = repos.notificationSettings.patch(
      { mobileEnabled: false, childLevel: "muted" },
      3000,
    );
    expect(patched2).toEqual({
      id: "default",
      defaultLevel: "input-only",
      childLevel: "muted",
      webEnabled: true,
      mobileEnabled: false,
      activeDeviceFirst: true,
      updatedAt: 3000,
    });

    // Empty patch retains everything and updates timestamp.
    expect(repos.notificationSettings.patch({}, 4000)).toEqual({
      ...patched2,
      updatedAt: 4000,
    });
    db.close();
  });
});
