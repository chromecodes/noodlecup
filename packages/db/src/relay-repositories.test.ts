import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  DB_STATUS_TABLE_ALLOWLIST,
  MIGRATION_VERSIONS,
  RelayRepository,
  getDbStatus,
  openDb,
} from "./index.js";

describe("relay MIGRATION_021 + RelayRepository", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "noodlecup-relay-db-"));
    dbPath = join(dir, "relay.db");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("applies migration 021 idempotently across reopens", () => {
    const db1 = openDb(dbPath);
    const repo1 = new RelayRepository(db1);
    const cfg = repo1.getConfig(1000);
    expect(cfg.enabled).toBe(false);
    expect(cfg.relayUrl).toBeNull();
    expect(cfg.roomId.length).toBeGreaterThanOrEqual(8);
    expect(cfg.epoch).toBe(0);
    db1.close();

    const db2 = openDb(dbPath);
    const migrations = db2
      .prepare(`SELECT version FROM schema_migrations ORDER BY version ASC`)
      .all() as Array<{ version: string }>;
    expect(migrations.map((m) => m.version)).toContain("021");
    expect(MIGRATION_VERSIONS).toContain("021");
    for (const table of ["relay_config", "relay_devices", "relay_pairing_tokens"]) {
      expect(DB_STATUS_TABLE_ALLOWLIST).toContain(table);
    }
    const status = getDbStatus(db2, dbPath);
    expect(status.appliedMigrations).toContain("021");
    expect(status.tableCounts.relay_config).toBe(1);
    // Singleton row survives reopen with the same room.
    expect(new RelayRepository(db2).getConfig(2000).roomId).toBe(cfg.roomId);
    db2.close();
  });

  it("patches config, preserves room by default, rotates on request", () => {
    const db = openDb(dbPath);
    const repo = new RelayRepository(db);
    const initial = repo.getConfig(1000);
    const patched = repo.patchConfig({ enabled: true, relayUrl: "wss://relay.example.com" }, 2000);
    expect(patched.enabled).toBe(true);
    expect(patched.relayUrl).toBe("wss://relay.example.com");
    expect(patched.roomId).toBe(initial.roomId);
    expect(patched.epoch).toBe(initial.epoch);

    const rotated = repo.patchConfig({ rotateRoom: true }, 3000);
    expect(rotated.roomId).not.toBe(initial.roomId);
    expect(rotated.epoch).toBe(initial.epoch + 1);
    expect(rotated.relayUrl).toBe("wss://relay.example.com");

    expect(repo.bumpEpoch(4000)).toBe(rotated.epoch + 1);
    db.close();
  });

  it("device CRUD, re-pair upsert clears revocation, revoke stamps once", () => {
    const db = openDb(dbPath);
    const repo = new RelayRepository(db);
    const created = repo.upsertDevice({
      id: "dev-1",
      label: "Phone",
      devicePubJwk: '{"kty":"EC","x":"a","y":"b"}',
      epoch: 0,
      scopes: ["chat"],
      now: 1000,
    });
    expect(created.label).toBe("Phone");
    expect(created.revokedAt).toBeNull();
    expect(repo.countActiveDevices()).toBe(1);
    expect(repo.getDevice("dev-1")?.scopes).toEqual(["chat"]);

    expect(repo.revokeDevice("dev-1", 2000)).toBe(true);
    expect(repo.revokeDevice("dev-1", 3000)).toBe(false);
    expect(repo.getDevice("dev-1")?.revokedAt).toBe(2000);
    expect(repo.countActiveDevices()).toBe(0);
    expect(repo.touchLastSeen("dev-1", 4000)).toBe(false);

    const repaired = repo.upsertDevice({
      id: "dev-1",
      label: "Phone again",
      devicePubJwk: '{"kty":"EC","x":"c","y":"d"}',
      epoch: 1,
      now: 5000,
    });
    expect(repaired.revokedAt).toBeNull();
    expect(repaired.label).toBe("Phone again");
    expect(repaired.devicePubJwk).toContain('"c"');
    expect(repo.touchLastSeen("dev-1", 6000)).toBe(true);
    expect(repo.listDevices()).toHaveLength(1);
    db.close();
  });

  it("pairing tokens are single-use and expire", () => {
    const db = openDb(dbPath);
    const repo = new RelayRepository(db);
    repo.createPairingToken({ codeHash: "hash-a", label: "phone", expiresAt: 5000, now: 1000 });
    repo.createPairingToken({ codeHash: "hash-b", expiresAt: 1500, now: 1000 });

    const consumed = repo.consumePairingToken("hash-a", 2000);
    expect(consumed?.codeHash).toBe("hash-a");
    expect(consumed?.consumedAt).toBe(2000);
    // Single-use: second consume fails.
    expect(repo.consumePairingToken("hash-a", 2000)).toBeNull();
    // Expired token cannot be consumed.
    expect(repo.consumePairingToken("hash-b", 2000)).toBeNull();
    expect(repo.consumePairingToken("hash-b", 1499)?.codeHash).toBe("hash-b");

    repo.createPairingToken({ codeHash: "hash-c", expiresAt: 9000, now: 3000 });
    expect(repo.deleteUnconsumedPairingTokens()).toBe(1);
    expect(repo.getPairingTokenByHash("hash-c")).toBeNull();
    expect(repo.getPairingTokenByHash("hash-a")?.consumedAt).toBe(2000);

    repo.createPairingToken({ codeHash: "hash-d", expiresAt: 4000, now: 3000 });
    expect(repo.purgeExpiredPairingTokens(5000)).toBe(3); // hash-a, hash-b, hash-d all expired by 5000
    db.close();
  });
});
