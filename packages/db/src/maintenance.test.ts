import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  MIGRATION_VERSIONS,
  applySqliteHardeningPragmas,
  backupSqliteDb,
  checkpointSqliteWal,
  createRepositories,
  getDbStatus,
  openDb,
  pruneRetentionTables,
  recordMigrationVersions,
  runDbIntegrityCheck,
  type SqliteDb,
} from "./index.js";

let dir: string;
let dbPath: string;
let db: SqliteDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "noodlecup-maint-"));
  dbPath = join(dir, "app.db");
  db = openDb(dbPath);
});

afterEach(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("SQLite hardening + migration 009", () => {
  it("applies safe pragmas on open and is idempotent", () => {
    const journal = db.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
    const fk = db.prepare("PRAGMA foreign_keys").get() as Record<string, unknown>;
    const busy = db.prepare("PRAGMA busy_timeout").get() as Record<string, unknown>;
    const secure = db.prepare("PRAGMA secure_delete").get() as Record<string, unknown>;
    expect(String(journal.journal_mode).toLowerCase()).toBe("wal");
    expect(Number(fk.foreign_keys)).toBe(1);
    expect(Number(busy.timeout)).toBe(5000);
    expect(Number(secure.secure_delete)).toBe(1);
    applySqliteHardeningPragmas(db);
    expect(Number((db.prepare("PRAGMA foreign_keys").get() as any).foreign_keys)).toBe(1);
    expect(() => checkpointSqliteWal(db)).not.toThrow();
  });

  it("creates audit_events, waitlist_signups, schema_migrations and their indexes", () => {
    const tables = (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining(["audit_events", "waitlist_signups", "schema_migrations"]),
    );
    const indexes = (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type='index'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(indexes).toEqual(
      expect.arrayContaining(["idx_audit_events_created_at", "idx_audit_events_action"]),
    );
  });

  it("records every applied migration version idempotently", () => {
    const rows = db
      .prepare(`SELECT version, applied_at FROM schema_migrations ORDER BY version ASC`)
      .all() as Array<{ version: string; applied_at: number }>;
    expect(rows.map((r) => r.version)).toEqual([...MIGRATION_VERSIONS]);
    const before = rows.find((r) => r.version === "009")!.applied_at;
    recordMigrationVersions(db, ["009"], 12345);
    recordMigrationVersions(db, ["001", "009"], before);
    const after = db
      .prepare(`SELECT COUNT(*) AS c, MIN(applied_at) AS min_at FROM schema_migrations`)
      .get() as { c: number; min_at: number };
    expect(Number(after.c)).toBe(MIGRATION_VERSIONS.length);
    expect(
      (db.prepare(`SELECT applied_at FROM schema_migrations WHERE version='009'`).get() as any)
        .applied_at,
    ).toBe(before);
  });
});

describe("getDbStatus + runDbIntegrityCheck", () => {
  it("reports real pragma state, migrations, file size, and allowlisted table counts only", () => {
    const repos = createRepositories(db);
    repos.projects.create({ name: "Demo", rootPath: join(dir, "project") });
    repos.waitlist.add({ email: "User@Example.com" });
    repos.auditEvents.append({ action: "test.event", outcome: "ok" });
    // A table outside the static allowlist must never be counted or named.
    db.exec(`CREATE TABLE rogue_table (id TEXT PRIMARY KEY)`);
    db.prepare(`INSERT INTO rogue_table (id) VALUES ('x')`).run();

    const status = getDbStatus(db, dbPath);
    expect(status.engine).toBe("sqlite");
    expect(status.dbPath).toBe(dbPath);
    expect(status.sizeBytes).toBeGreaterThan(0);
    expect(status.walMode).toBe(true);
    expect(status.foreignKeys).toBe(true);
    expect(status.secureDelete).toBe(true);
    expect(status.appliedMigrations).toEqual([...MIGRATION_VERSIONS]);
    expect(status.tableCounts.projects).toBe(1);
    expect(status.tableCounts.waitlist_signups).toBe(1);
    expect(status.tableCounts.audit_events).toBe(1);
    expect(status.tableCounts.schema_migrations).toBe(MIGRATION_VERSIONS.length);
    expect(status.tableCounts.rogue_table).toBeUndefined();
    expect(status.tableCounts).not.toHaveProperty("rogue_table");
  });

  it("derives the db path from the handle when dbPath is omitted and returns null for memory DBs", () => {
    expect(getDbStatus(db).dbPath).toBe(dbPath);
    const mem = openDb(":memory:");
    try {
      const memStatus = getDbStatus(mem);
      expect(memStatus.dbPath).toBeNull();
      expect(memStatus.sizeBytes).toBe(0);
      expect(memStatus.walMode).toBe(false); // in-memory journal mode is "memory"
    } finally {
      mem.close();
    }
  });

  it("runs PRAGMA integrity_check and reports the real messages", () => {
    const res = runDbIntegrityCheck(db);
    expect(res.ok).toBe(true);
    expect(res.messages).toEqual(["ok"]);
  });
});

describe("backupSqliteDb", () => {
  it("creates a readable 0600 backup inside a 0700 parent and refuses unsafe overwrites", () => {
    const repos = createRepositories(db);
    repos.waitlist.add({ email: "backup@example.com" });
    const backupDir = join(dir, "nested", "backups");
    const dest = join(backupDir, "snapshot.db");

    const res = backupSqliteDb(db, dest);
    expect(res.ok).toBe(true);
    expect(res.path).toBe(dest);
    expect(res.sizeBytes).toBeGreaterThan(0);
    expect(Number.isFinite(res.createdAt)).toBe(true);
    expect(existsSync(dest)).toBe(true);
    expect(statSync(dest).mode & 0o777).toBe(0o600);
    expect(statSync(backupDir).mode & 0o777).toBe(0o700);

    const restored = new DatabaseSync(dest);
    try {
      const row = restored
        .prepare(`SELECT COUNT(*) AS c FROM waitlist_signups`)
        .get() as { c: number };
      expect(Number(row.c)).toBe(1);
    } finally {
      restored.close();
    }

    expect(() => backupSqliteDb(db, dest)).toThrow(/already exists/i);
    const replaced = backupSqliteDb(db, dest, { overwrite: true });
    expect(replaced.ok).toBe(true);
    expect(statSync(dest).mode & 0o777).toBe(0o600);
  });

  it("rejects the live database path, directories, and empty destinations", () => {
    expect(() => backupSqliteDb(db, dbPath)).toThrow(/differ from the live database path/i);
    const sub = join(dir, "adir");
    mkdirSync(sub);
    expect(() => backupSqliteDb(db, sub)).toThrow(/must be a file path/i);
    expect(() => backupSqliteDb(db, "")).toThrow(/required/i);
    expect(() => backupSqliteDb(db, join(dir, "bad\u0000name.db"))).toThrow(/invalid/i);
  });
});

describe("pruneRetentionTables", () => {
  it("prunes audit events beyond maxAuditRows keeping the newest", () => {
    const repos = createRepositories(db);
    for (let i = 0; i < 5; i++) {
      repos.auditEvents.append({ action: `event.${i}`, outcome: "ok" });
    }
    const rows = db
      .prepare(`SELECT id, action, created_at FROM audit_events ORDER BY action ASC`)
      .all() as Array<{ id: string; action: string; created_at: number }>;
    // Force distinct, deterministic timestamps.
    rows.forEach((r, idx) => {
      db.prepare(`UPDATE audit_events SET created_at=? WHERE id=?`).run(1000 + idx, r.id);
    });
    const res = pruneRetentionTables(db, { maxAuditRows: 2, now: 2000 });
    expect(res.deletedAuditEvents).toBe(3);
    expect(res.deletedSecretRequests).toBe(0);
    const remaining = repos.auditEvents.list();
    expect(remaining.map((e) => e.action).sort()).toEqual(["event.3", "event.4"]);
  });

  it("prunes old audit events and resolved secret requests while keeping pending/young rows", () => {
    const repos = createRepositories(db);
    const nowMs = 2_000_000_000_000;
    const day = 86_400_000;
    const oldAudit = repos.auditEvents.append({ action: "old.event", outcome: "ok" });
    const youngAudit = repos.auditEvents.append({ action: "young.event", outcome: "ok" });
    db.prepare(`UPDATE audit_events SET created_at=? WHERE id=?`).run(nowMs - 40 * day, oldAudit.id);
    db.prepare(`UPDATE audit_events SET created_at=? WHERE id=?`).run(nowMs - 1 * day, youngAudit.id);

    const oldResolved = repos.secretRequests.create({
      label: "OLD_KEY",
      reason: "test",
      targetScope: "global",
      envName: "OLD_KEY",
    });
    const oldPending = repos.secretRequests.create({
      label: "PENDING_KEY",
      reason: "test",
      targetScope: "global",
      envName: "PENDING_KEY",
    });
    repos.secretRequests.resolve(oldResolved.id, "fulfilled", nowMs - 40 * day);
    db.prepare(`UPDATE secret_requests SET created_at=? WHERE id IN (?, ?)`).run(
      nowMs - 40 * day,
      oldResolved.id,
      oldPending.id,
    );

    const res = pruneRetentionTables(db, {
      maxAuditAgeDays: 30,
      maxResolvedSecretAgeDays: 30,
      now: nowMs,
    });
    expect(res.deletedAuditEvents).toBe(1);
    expect(res.deletedSecretRequests).toBe(1);
    expect(repos.auditEvents.get(oldAudit.id)).toBeNull();
    expect(repos.auditEvents.get(youngAudit.id)).not.toBeNull();
    expect(repos.secretRequests.get(oldResolved.id)).toBeNull();
    expect(repos.secretRequests.get(oldPending.id)).not.toBeNull();
  });
});

describe("AuditEventsRepository", () => {
  it("appends, gets, filters (action/outcome/limit/beforeCreatedAt), counts, and prunes", () => {
    const repos = createRepositories(db);
    const a = repos.auditEvents.append({
      actorId: "tester",
      action: "secret.fulfill",
      targetType: "secret_request",
      targetId: "sr1",
      outcome: "ok",
      meta: { label: "KEY" },
    });
    const b = repos.auditEvents.append({
      action: "ssh.exec",
      targetType: "ssh_host",
      targetId: "h1",
      outcome: "error",
      meta: { exitCode: 1 },
    });
    expect(a.meta).toEqual({ label: "KEY" });
    expect(repos.auditEvents.get(a.id)).toEqual(a);
    expect(repos.auditEvents.get("missing")).toBeNull();
    expect(repos.auditEvents.count()).toBe(2);

    db.prepare(`UPDATE audit_events SET created_at=? WHERE id=?`).run(100, a.id);
    db.prepare(`UPDATE audit_events SET created_at=? WHERE id=?`).run(200, b.id);

    expect(repos.auditEvents.list().map((e) => e.id)).toEqual([b.id, a.id]);
    expect(repos.auditEvents.list({ action: "ssh.exec" }).map((e) => e.id)).toEqual([b.id]);
    expect(repos.auditEvents.list({ outcome: "ok" }).map((e) => e.id)).toEqual([a.id]);
    expect(repos.auditEvents.list({ beforeCreatedAt: 200 }).map((e) => e.id)).toEqual([a.id]);
    expect(repos.auditEvents.list({ limit: 1 }).map((e) => e.id)).toEqual([b.id]);

    expect(repos.auditEvents.prune({ maxRows: 1 })).toBe(1);
    expect(repos.auditEvents.count()).toBe(1);
    expect(repos.auditEvents.get(b.id)).not.toBeNull();
    expect(repos.auditEvents.prune({ maxAgeDays: 0, now: 1000 })).toBe(1);
    expect(repos.auditEvents.count()).toBe(0);
  });
});

describe("WaitlistRepository", () => {
  it("normalizes email, dedupes idempotently, and counts/lists", () => {
    const repos = createRepositories(db);
    const first = repos.waitlist.add({ email: "  Founder@Example.COM  " });
    expect(first.duplicate).toBe(false);
    expect(first.record.email).toBe("founder@example.com");
    expect(first.record.source).toBe("web");

    const again = repos.waitlist.add({ email: "founder@example.com", source: "landing" });
    expect(again.duplicate).toBe(true);
    expect(again.record.id).toBe(first.record.id);
    expect(again.record.source).toBe("web");
    expect(repos.waitlist.count()).toBe(1);
    expect(repos.waitlist.getByEmail("FOUNDER@example.com")?.id).toBe(first.record.id);
    expect(repos.waitlist.getByEmail("nobody@example.com")).toBeNull();

    const second = repos.waitlist.add({ email: "second@example.com", source: "  launch  " });
    expect(second.duplicate).toBe(false);
    expect(second.record.source).toBe("launch");
    expect(repos.waitlist.count()).toBe(2);
    expect(repos.waitlist.list({ limit: 1 })).toHaveLength(1);
  });
});
