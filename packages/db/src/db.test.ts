import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, createRepositories } from "./index.js";

describe("db repositories", () => {
  let dir: string; let dbPath: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "noodlecup-db-")); dbPath = join(dir, "test.db"); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("CRUD projects/profiles/threads", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "Demo", rootPath: "/tmp/demo" });
    expect(repos.projects.get(p.id)?.name).toBe("Demo");
    const prof = repos.profiles.create({ harnessId: "pi", name: "pi-work", authMethod: "api_key", envVarName: "ANTHROPIC_API_KEY", credentialDir: join(dir, "profiles", "x") });
    expect(prof.secretRef).toBeTruthy();
    expect(prof.actorId).toBeTruthy();
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "Hi" });
    expect(t.status).toBe("idle");
    expect(repos.threads.list(p.id)).toHaveLength(1);
    expect(repos.profiles.patch(prof.id, { defaultModel: "claude-sonnet" })?.defaultModel).toBe("claude-sonnet");
    expect(repos.threads.delete(t.id)).toBe(true);
    expect(repos.projects.delete(p.id)).toBe(true);
    db.close();
  });

  it("monotonic thread_events.seq and afterSeq replay", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "D", rootPath: "/tmp/d2" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id });
    const seqs: number[] = [];
    for (let i = 0; i < 5; i++) seqs.push(repos.threadEvents.append(t.id, "user", { type: "user_message", text: `m${i}` }).seq);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
    const replay = repos.threadEvents.listAfterSeq(t.id, 2);
    expect(replay.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(JSON.parse(replay[0]!.payloadJson)).toEqual({ type: "user_message", text: "m2" });
    expect(repos.threadEvents.maxSeq(t.id)).toBe(5);
    db.close();
  });

  it("WAL mode enabled", () => {
    const db = openDb(dbPath);
    const row = db.prepare("PRAGMA journal_mode").get() as any;
    expect(String(row.journal_mode ?? Object.values(row)[0]).toLowerCase()).toContain("wal");
    expect(existsSync(dbPath)).toBe(true);
    db.close();
  });

  it("creates missing nested parent directories on openDb", () => {
    const nested = join(dir, "deeply", "nested", "noodlecup.db");
    expect(existsSync(nested)).toBe(false);
    const db = openDb(nested);
    expect(existsSync(nested)).toBe(true);
    db.close();
  });

  it("thread_sessions CRUD keyed by (thread, profile)", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "TS", rootPath: "/tmp/ts" });
    const profA = repos.profiles.create({ harnessId: "pi", name: "pi-a", authMethod: "api_key", credentialDir: join(dir, "a") });
    const profB = repos.profiles.create({ harnessId: "mock", name: "mock-b", authMethod: "api_key", credentialDir: join(dir, "b") });
    const t = repos.threads.create({ projectId: p.id, profileId: profA.id });

    expect(repos.threadSessions.get(t.id, profA.id)).toBeNull();
    const up = repos.threadSessions.upsert({ threadId: t.id, profileId: profA.id, harnessSessionId: "pi-sess-1" });
    expect(up.harnessSessionId).toBe("pi-sess-1");
    expect(up.contextUsedTokens).toBeNull();
    // Upsert replaces the session ID for the same key (PK uniqueness).
    repos.threadSessions.upsert({ threadId: t.id, profileId: profA.id, harnessSessionId: "pi-sess-2" });
    expect(repos.threadSessions.get(t.id, profA.id)?.harnessSessionId).toBe("pi-sess-2");
    // A different profile on the same thread gets its own row.
    repos.threadSessions.upsert({ threadId: t.id, profileId: profB.id, harnessSessionId: "mock-sess-9" });
    expect(repos.threadSessions.get(t.id, profB.id)?.harnessSessionId).toBe("mock-sess-9");
    expect(repos.threadSessions.get(t.id, profA.id)?.harnessSessionId).toBe("pi-sess-2");

    const used = repos.threadSessions.updateUsage(t.id, profA.id, { usedTokens: 1234, limitTokens: 200000, usedPct: 0.6 });
    expect(used).toMatchObject({ contextUsedTokens: 1234, contextLimitTokens: 200000, contextUsedPct: 0.6 });
    expect(repos.threadSessions.updateUsage(t.id, "missing-profile", { usedTokens: 1, limitTokens: 2, usedPct: 3 })).toBeNull();

    expect(repos.threadSessions.markCompacted(t.id, profA.id)?.lastCompactedAt).toBeTypeOf("number");
    expect(repos.threadSessions.markCompacted(t.id, "missing-profile")).toBeNull();

    expect(repos.threadSessions.deleteByThreadProfile(t.id, profB.id)).toBe(true);
    expect(repos.threadSessions.get(t.id, profB.id)).toBeNull();
    expect(repos.threadSessions.deleteByThreadProfile(t.id, profB.id)).toBe(false);
    db.close();
  });

  it("thread_sessions cascade with thread/project/profile deletes", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "TS-C", rootPath: "/tmp/tsc" });
    const prof = repos.profiles.create({ harnessId: "pi", name: "pi-c", authMethod: "api_key", credentialDir: join(dir, "c") });
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id });
    repos.threadSessions.upsert({ threadId: t.id, profileId: prof.id, harnessSessionId: "s1" });

    // Thread delete cascades.
    expect(repos.threads.delete(t.id)).toBe(true);
    expect(repos.threadSessions.get(t.id, prof.id)).toBeNull();

    // Project delete cascades through its threads.
    const t2 = repos.threads.create({ projectId: p.id, profileId: prof.id });
    repos.threadSessions.upsert({ threadId: t2.id, profileId: prof.id, harnessSessionId: "s2" });
    expect(repos.projects.delete(p.id)).toBe(true);
    expect(repos.threadSessions.get(t2.id, prof.id)).toBeNull();

    // Profile cascade delete clears rows for its threads.
    const p2 = repos.projects.create({ name: "TS-P", rootPath: "/tmp/tsp" });
    const prof2 = repos.profiles.create({ harnessId: "mock", name: "m-p", authMethod: "api_key", credentialDir: join(dir, "d") });
    const t3 = repos.threads.create({ projectId: p2.id, profileId: prof2.id });
    repos.threadSessions.upsert({ threadId: t3.id, profileId: prof2.id, harnessSessionId: "s3" });
    expect(repos.profiles.delete(prof2.id, { cascade: true })).toBe(true);
    expect(repos.threadSessions.get(t3.id, prof2.id)).toBeNull();
    db.close();
  });

  it("thread_sessions deleteByThread / deleteByProfile helpers", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "TS-D", rootPath: "/tmp/tsd" });
    const prof = repos.profiles.create({ harnessId: "pi", name: "pi-d", authMethod: "api_key", credentialDir: join(dir, "e") });
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id });
    repos.threadSessions.upsert({ threadId: t.id, profileId: prof.id, harnessSessionId: "s1" });
    expect(repos.threadSessions.deleteByThread(t.id)).toBe(1);
    repos.threadSessions.upsert({ threadId: t.id, profileId: prof.id, harnessSessionId: "s2" });
    expect(repos.threadSessions.deleteByProfile(prof.id)).toBe(1);
    expect(repos.threadSessions.deleteByProfile(prof.id)).toBe(0);
    db.close();
  });

  it("profile delete requires cascade when threads exist", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "P", rootPath: "/tmp/fk-p" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id });
    repos.threadEvents.append(thr.id, "user", { type: "user_message", text: "hi" });

    expect(repos.threads.listByProfile(prof.id)).toHaveLength(1);
    expect(() => repos.profiles.delete(prof.id)).toThrow(/FOREIGN KEY/i);
    expect(repos.profiles.get(prof.id)).not.toBeNull();
    expect(repos.profiles.delete(prof.id, { cascade: true })).toBe(true);
    expect(repos.profiles.get(prof.id)).toBeNull();
    expect(repos.threads.get(thr.id)).toBeNull();
    expect(repos.threadEvents.listByThread(thr.id)).toEqual([]);
    db.close();
  });
});
