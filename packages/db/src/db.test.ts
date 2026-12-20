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

  it("projects patch renames and moves rootPath, null when missing", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "Old", rootPath: "/tmp/patch-old" });
    const renamed = repos.projects.patch(p.id, { name: "New" });
    expect(renamed?.name).toBe("New");
    expect(renamed?.rootPath).toBe("/tmp/patch-old");
    expect(renamed?.updatedAt).toBeGreaterThanOrEqual(p.updatedAt);
    const moved = repos.projects.patch(p.id, { rootPath: "/tmp/patch-new" });
    expect(moved?.rootPath).toBe("/tmp/patch-new");
    expect(moved?.name).toBe("New");
    const both = repos.projects.patch(p.id, { name: "Both", rootPath: "/tmp/patch-both" });
    expect(both).toMatchObject({ name: "Both", rootPath: "/tmp/patch-both" });
    expect(repos.projects.patch("missing-id", { name: "X" })).toBeNull();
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
