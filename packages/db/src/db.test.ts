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
});
