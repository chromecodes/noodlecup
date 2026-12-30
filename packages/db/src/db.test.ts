import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { openDb, createRepositories, ensureThreadColumns, ensureMcpServerColumns, computeUsageWindow, MIGRATION_008_SQL } from "./index.js";
import { buildBrainstormTemplate } from "@noodlecup/domain";

/**
 * Legacy schema exactly as MIGRATION_001 first shipped: `threads.project_id`
 * NOT NULL and no `branch_name` column. Used to exercise the upgrade path.
 */
const LEGACY_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  name TEXT NOT NULL,
  auth_method TEXT NOT NULL,
  env_var_name TEXT,
  secret_ref TEXT,
  credential_dir TEXT NOT NULL,
  default_model TEXT,
  default_effort TEXT,
  account_label TEXT,
  plan_label TEXT,
  quota_snapshot_json TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  title TEXT NOT NULL,
  harness_session_id TEXT,
  model TEXT,
  effort TEXT,
  permission_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS thread_events (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  seq INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(thread_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_thread_events_thread_seq ON thread_events(thread_id, seq);
CREATE INDEX IF NOT EXISTS idx_threads_project ON threads(project_id);
`;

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

  it("summarizeUsage aggregates real usage events across ranges (honest nulls, groupings, sums)", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Usage", rootPath: join(dir, "usage") });
    const profA = repos.profiles.create({ harnessId: "pi", name: "pi-a", authMethod: "api_key", credentialDir: dir });
    repos.profiles.patch(profA.id, { accountLabel: "acct-a", planLabel: "pro" });
    const profB = repos.profiles.create({ harnessId: "mock", name: "mock-b", authMethod: "api_key", credentialDir: dir });
    const t1 = repos.threads.create({ projectId: proj.id, profileId: profA.id, title: "T1", model: "claude-x" });
    const t2 = repos.threads.create({ projectId: proj.id, profileId: profB.id, title: "T2" });

    const now = Date.now();
    const H = 3_600_000;
    // append() stamps now(); backdate created_at for deterministic windows.
    const addUsage = (threadId: string, payload: unknown, createdAt: number) => {
      const rec = repos.threadEvents.append(threadId, "user", payload as any);
      db.prepare(`UPDATE thread_events SET created_at=? WHERE id=?`).run(createdAt, rec.id);
      return rec;
    };
    addUsage(t1.id, { type: "usage", inputTokens: 100, outputTokens: 50, costUsd: 0.01 }, now - 5 * 60_000);
    addUsage(t1.id, { type: "usage", inputTokens: 200, outputTokens: 100, costUsd: 0.02 }, now - 30 * 60_000);
    addUsage(t2.id, { type: "usage", inputTokens: 7 }, now - 10 * 60_000); // costUsd absent → honest null
    addUsage(t2.id, { type: "usage", inputTokens: -1, outputTokens: "abc" }, now - 9 * 60_000); // invalid → skipped
    addUsage(t1.id, { type: "usage", inputTokens: 1000, outputTokens: 500, costUsd: 0.5 }, now - 10 * 24 * H); // inside 30d only
    addUsage(t1.id, { type: "usage", inputTokens: 9999 }, now - 40 * 24 * H); // outside every range
    repos.threadEvents.append(t1.id, "user", { type: "user_message", text: "hi" }); // non-usage → ignored

    // ---- 24h (rolling, hourly) ----
    const sum24 = repos.threadEvents.summarizeUsage({ ...computeUsageWindow("24h", now, 0), range: "24h", tzOffsetMin: 0 });
    expect(sum24.granularity).toBe("hour");
    // 4 real usage rows: the invalid-payload row still counts as a persisted
    // event (its fields just stay null); the 10d/40d rows fall outside 24h.
    expect(sum24.overall.eventCount).toBe(4);
    expect(sum24.overall.inputTokens).toBe(307); // 100+200+7; invalid -1 skipped
    expect(sum24.overall.outputTokens).toBe(150);
    expect(sum24.overall.totalTokens).toBe(457);
    expect(sum24.overall.costUsd).toBeCloseTo(0.03, 10);
    expect(sum24.overall.threadCount).toBe(2);
    expect(sum24.overall.providerCount).toBe(2);
    // Bucket totals match overall totals exactly.
    expect(sum24.buckets.reduce((a, b) => a + (b.inputTokens ?? 0), 0)).toBe(sum24.overall.inputTokens);
    expect(sum24.buckets.reduce((a, b) => a + (b.outputTokens ?? 0), 0)).toBe(sum24.overall.outputTokens);
    expect(sum24.buckets.reduce((a, b) => a + b.eventCount, 0)).toBe(4);
    // Heatmap cells sum to the total event count.
    expect(sum24.heatmap.cells.reduce((a, c) => a + c.eventCount, 0)).toBe(4);
    // Provider grouping carries profile metadata + honest nulls.
    const piRow = sum24.byProvider.find((r) => r.profileId === profA.id)!;
    expect(piRow.profileName).toBe("pi-a");
    expect(piRow.accountLabel).toBe("acct-a");
    expect(piRow.planLabel).toBe("pro");
    expect(piRow.inputTokens).toBe(300);
    expect(piRow.threadCount).toBe(1);
    const mockRow = sum24.byProvider.find((r) => r.profileId === profB.id)!;
    expect(mockRow.costUsd).toBeNull(); // harness never reported USD
    expect(mockRow.accountLabel).toBeNull();
    expect(mockRow.inputTokens).toBe(7);
    // Model grouping: unset model stays null (UI renders "unknown").
    expect(sum24.byModel.find((r) => r.model === "claude-x")?.inputTokens).toBe(300);
    expect(sum24.byModel.some((r) => r.model === null)).toBe(true);
    // Thread grouping.
    const t1Row = sum24.byThread.find((r) => r.threadId === t1.id)!;
    expect(t1Row.title).toBe("T1");
    expect(t1Row.projectId).toBe(proj.id);
    expect(t1Row.harnessId).toBe("pi");
    expect(t1Row.lastEventAt).toBe(now - 5 * 60_000);
    expect(t1Row.eventCount).toBe(2);

    // ---- 1d (today, hourly): window starts at local midnight ----
    const day1 = computeUsageWindow("1d", now, 0);
    expect(day1.untilMs).toBe(now);
    expect(now - day1.sinceMs).toBeLessThan(24 * H); // today starts at local midnight
    const sum1 = repos.threadEvents.summarizeUsage({ ...day1, range: "1d", tzOffsetMin: 0 });
    const expected1d = [now - 5 * 60_000, now - 30 * 60_000, now - 10 * 60_000, now - 9 * 60_000].filter((ts) => ts >= day1.sinceMs).length;
    expect(sum1.overall.eventCount).toBe(expected1d);
    expect(sum1.buckets.every((b) => b.endMs - b.startMs === 3_600_000)).toBe(true);

    // ---- 7d excludes the 10-day-old event; 30d includes it ----
    const sum7 = repos.threadEvents.summarizeUsage({ ...computeUsageWindow("7d", now, 0), range: "7d", tzOffsetMin: 0 });
    expect(sum7.overall.eventCount).toBe(4); // the 4 recent rows; the 10d-old row is outside
    expect(sum7.overall.inputTokens).toBe(307);
    expect(sum7.buckets).toHaveLength(7);
    expect(sum7.granularity).toBe("day");
    expect(sum7.heatmap.rows).toHaveLength(7);
    expect(sum7.heatmap.cells.reduce((a, c) => a + c.eventCount, 0)).toBe(4);
    expect(sum7.heatmap.cells.reduce((a, c) => a + (c.inputTokens ?? 0), 0)).toBe(307);
    const sum30 = repos.threadEvents.summarizeUsage({ ...computeUsageWindow("30d", now, 0), range: "30d", tzOffsetMin: 0 });
    expect(sum30.overall.eventCount).toBe(5); // + the 10-day-old event
    expect(sum30.overall.inputTokens).toBe(1307);
    expect(sum30.buckets).toHaveLength(30);
    expect(sum30.heatmap.rows).toHaveLength(30);
    expect(sum30.heatmap.cells.reduce((a, c) => a + c.eventCount, 0)).toBe(5);
    expect(sum30.heatmap.cells.reduce((a, c) => a + (c.inputTokens ?? 0), 0)).toBe(1307);

    // ---- 3d daily buckets + full heatmap day-row padding + tzOffsetMin alignment ----
    const sum3 = repos.threadEvents.summarizeUsage({ ...computeUsageWindow("3d", now, 0), range: "3d", tzOffsetMin: 0 });
    expect(sum3.buckets).toHaveLength(3);
    expect(sum3.heatmap.rows).toHaveLength(3);
    expect(sum3.heatmap.cells.reduce((a, c) => a + c.eventCount, 0)).toBe(sum3.overall.eventCount);
    const sum3tz = repos.threadEvents.summarizeUsage({ ...computeUsageWindow("3d", now, -600), range: "3d", tzOffsetMin: -600 });
    expect(sum3tz.tzOffsetMin).toBe(-600);
    expect(sum3tz.buckets).toHaveLength(3);
    expect(sum3tz.heatmap.rows).toHaveLength(3);

    // ---- threads.listImportedSessionKeys returns only import:* keys ----
    const imp = repos.threads.create({ projectId: proj.id, profileId: profA.id, title: "Imported" });
    repos.threads.patch(imp.id, { harnessSessionId: "import:pi:abc-123" });
    const native = repos.threads.create({ projectId: proj.id, profileId: profA.id, title: "Native" });
    repos.threads.patch(native.id, { harnessSessionId: "native-sess-1" });
    const keys = repos.threads.listImportedSessionKeys();
    expect(keys.has("import:pi:abc-123")).toBe(true);
    expect(keys.has("native-sess-1")).toBe(false);

    // ---- empty window: honest nulls, no fabricated rows ----
    const empty = repos.threadEvents.summarizeUsage({ sinceMs: now + 1000, untilMs: now + 2000, range: "24h", tzOffsetMin: 0 });
    expect(empty.overall.eventCount).toBe(0);
    expect(empty.overall.inputTokens).toBeNull();
    expect(empty.overall.outputTokens).toBeNull();
    expect(empty.overall.costUsd).toBeNull();
    expect(empty.overall.threadCount).toBe(0);
    expect(empty.buckets.every((b) => b.eventCount === 0 && b.inputTokens === null)).toBe(true);
    expect(empty.heatmap.cells).toHaveLength(0);
    expect(empty.byProvider).toHaveLength(0);
    expect(empty.byModel).toHaveLength(0);
    expect(empty.byThread).toHaveLength(0);
    db.close();
  });

  it("aggregateUsage sums all six canonical fields, keeps unreported null, and skips malformed JSON", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "AggUsage", rootPath: join(dir, "agg-usage") });
    const prof = repos.profiles.create({ harnessId: "pi", name: "pi-agg", authMethod: "api_key", credentialDir: dir });
    const t = repos.threads.create({ projectId: proj.id, profileId: prof.id, title: "Agg" });

    repos.threadEvents.append(t.id, "user", {
      type: "usage",
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 10,
      costUsd: 0.01,
    });
    repos.threadEvents.append(t.id, "user", {
      type: "usage",
      inputTokens: 20,
      outputTokens: 5,
      reasoningTokens: 3,
      cacheReadTokens: 5,
      cacheWriteTokens: 1,
      costUsd: 0.002,
    });
    repos.threadEvents.append(t.id, "user", { type: "usage", inputTokens: 7 });
    repos.threadEvents.append(t.id, "user", { type: "usage", inputTokens: -1, outputTokens: "abc" } as any);
    const malformed = repos.threadEvents.append(t.id, "user", { type: "usage", inputTokens: 999 } as any);
    db.prepare(`UPDATE thread_events SET payload_json=? WHERE id=?`).run("{not json", malformed.id);
    repos.threadEvents.append(t.id, "user", { type: "user_message", text: "not usage" });

    const totals = repos.threadEvents.aggregateUsage(t.id);
    expect(totals).toMatchObject({
      inputTokens: 127,
      outputTokens: 55,
      reasoningTokens: 23,
      cacheReadTokens: 35,
      cacheWriteTokens: 11,
    });
    expect(totals.costUsd).toBeCloseTo(0.012, 10);

    const partialThread = repos.threads.create({ projectId: proj.id, profileId: prof.id, title: "Partial" });
    repos.threadEvents.append(partialThread.id, "user", { type: "usage", inputTokens: 5 });
    expect(repos.threadEvents.aggregateUsage(partialThread.id)).toEqual({
      inputTokens: 5,
      outputTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      costUsd: null,
    });
    expect(repos.threadEvents.aggregateUsage("missing-thread")).toEqual({
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      costUsd: null,
    });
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

  it("thread pinnedAt/archivedAt/lastReadAt/notificationLevel round-trip", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "PT", rootPath: "/tmp/pin-test" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id });
    // create() defaults: unpinned, active, read, inherit.
    expect(t.pinnedAt).toBeNull();
    expect(t.archivedAt).toBeNull();
    expect(t.lastReadAt).toBeGreaterThan(0);
    expect(t.notificationLevel).toBe("inherit");

    const pinned = repos.threads.patch(t.id, { pinnedAt: 1111 });
    expect(pinned?.pinnedAt).toBe(1111);
    const archived = repos.threads.patch(t.id, { archivedAt: 2222 });
    expect(archived?.archivedAt).toBe(2222);
    const unread = repos.threads.patch(t.id, { lastReadAt: 0 });
    expect(unread?.lastReadAt).toBe(0);
    const muted = repos.threads.patch(t.id, { notificationLevel: "muted" });
    expect(muted?.notificationLevel).toBe("muted");
    const all = repos.threads.get(t.id);
    expect(all).toMatchObject({ pinnedAt: 1111, archivedAt: 2222, lastReadAt: 0, notificationLevel: "muted" });

    // Toggle back off.
    const unpinned = repos.threads.patch(t.id, { pinnedAt: null, archivedAt: null, lastReadAt: Date.now(), notificationLevel: "all" });
    expect(unpinned).toMatchObject({ pinnedAt: null, archivedAt: null, notificationLevel: "all" });
    expect((unpinned?.lastReadAt ?? 0) > 0).toBe(true);
    db.close();
  });

  it("list sorts pinned threads first, then by updated_at desc", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "PS", rootPath: "/tmp/pin-sort" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const older = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "Older" });
    // Guarantee a distinct updated_at timestamp (Date.now() granularity).
    const spinUntil = Date.now() + 3;
    while (Date.now() < spinUntil) { /* spin */ }
    const newer = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "Newer" });
    // Without pins: newest first.
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual([newer.id, older.id]);
    // Pin the older thread: it jumps to the front despite updated_at.
    repos.threads.patch(older.id, { pinnedAt: Date.now() });
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual([older.id, newer.id]);
    db.close();
  });

  it("patch preserves updatedAt for metadata/read-state/config fields and enforces clock-skew clamp", async () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "PI", rootPath: "/tmp/inv-test" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "Original" });
    const initialUpdatedAt = t.updatedAt;

    // Wait so Date.now() strictly advances past initialUpdatedAt.
    await new Promise((r) => setTimeout(r, 20));

    // All non-activity patches MUST preserve updatedAt EXACTLY.
    expect(repos.threads.patch(t.id, { lastReadAt: 0 })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { lastReadAt: 0 })?.lastReadAt).toBe(0);

    // Slow client clock timestamp MUST clamp >= updatedAt so thread is strictly read.
    const slowClientTs = initialUpdatedAt - 5000;
    const afterRead = repos.threads.patch(t.id, { lastReadAt: slowClientTs })!;
    expect(afterRead.updatedAt).toBe(initialUpdatedAt);
    expect(afterRead.lastReadAt).toBe(initialUpdatedAt);
    expect(afterRead.updatedAt <= (afterRead.lastReadAt ?? 0)).toBe(true);

    expect(repos.threads.patch(t.id, { pinnedAt: 1234 })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { pinnedAt: null })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { archivedAt: 5678 })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { archivedAt: null })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { notificationLevel: "muted" })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { harnessSessionId: "sess_abc" })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { title: "Renamed" })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { model: "gpt-test" })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { effort: "high" })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { branchName: "feat/x" })?.updatedAt).toBe(initialUpdatedAt);
    expect(repos.threads.patch(t.id, { permissionMode: "auto" })?.updatedAt).toBe(initialUpdatedAt);

    // No-op status patch (already idle) MUST NOT bump updatedAt.
    expect(repos.threads.patch(t.id, { status: "idle" })?.updatedAt).toBe(initialUpdatedAt);

    // Real activity/turn-state transitions DO bump updatedAt strictly past lastReadAt.
    const started = repos.threads.patch(t.id, { status: "running" })!;
    expect(started.updatedAt).toBeGreaterThan(initialUpdatedAt);
    const finished = repos.threads.patch(t.id, { status: "idle" })!;
    expect(finished.updatedAt).toBeGreaterThan(started.updatedAt);
    expect(finished.updatedAt).toBeGreaterThan(finished.lastReadAt ?? 0);

    const errored = repos.threads.patch(t.id, { lastError: "boom" })!;
    expect(errored.updatedAt).toBeGreaterThan(finished.updatedAt);
    db.close();
  });

  it("combined activity + lastReadAt patch clamps lastReadAt against the newly bumped updatedAt", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "PC", rootPath: "/tmp/comb-test" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const t = repos.threads.create({ projectId: p.id, profileId: prof.id });
    const combined = repos.threads.patch(t.id, { status: "running", lastReadAt: t.updatedAt - 100 })!;
    expect(combined.updatedAt).toBeGreaterThan(t.updatedAt);
    expect(combined.lastReadAt).toBe(combined.updatedAt);
    db.close();
  });

  it("preserves exact multi-thread list order across read/unread/pin/unpin/notification patches", async () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "PO", rootPath: "/tmp/order-test" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const a = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "A" });
    await new Promise((r) => setTimeout(r, 5));
    const b = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "B" });
    await new Promise((r) => setTimeout(r, 5));
    const c = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "C" });
    const expected = [c.id, b.id, a.id];
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual(expected);

    await new Promise((r) => setTimeout(r, 15));
    repos.threads.patch(a.id, { lastReadAt: 0 });
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual(expected);

    repos.threads.patch(a.id, { lastReadAt: a.updatedAt - 100 });
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual(expected);

    repos.threads.patch(b.id, { pinnedAt: Date.now() });
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual([b.id, c.id, a.id]);

    repos.threads.patch(b.id, { pinnedAt: null });
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual(expected);

    repos.threads.patch(a.id, { notificationLevel: "muted" });
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual(expected);
    db.close();
  });

  it("list breaks ties deterministically by created_at DESC, id ASC when updated_at matches", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.projects.create({ name: "PTie", rootPath: "/tmp/tie-test" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const t1 = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "One" });
    const t2 = repos.threads.create({ projectId: p.id, profileId: prof.id, title: "Two" });
    db.prepare(`UPDATE threads SET updated_at=1000, created_at=500 WHERE id IN (?, ?)`).run(t1.id, t2.id);
    const expectedIds = [t1.id, t2.id].sort((x, y) => x.localeCompare(y));
    expect(repos.threads.list(p.id).map((t) => t.id)).toEqual(expectedIds);
    db.close();
  });

  it("legacy threads table gains new columns idempotently (PRAGMA + ALTER)", () => {
    // Simulate a database created before the post-release columns existed.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      title TEXT NOT NULL,
      harness_session_id TEXT,
      model TEXT,
      effort TEXT,
      permission_mode TEXT NOT NULL,
      status TEXT NOT NULL,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    ensureThreadColumns(legacy);
    ensureThreadColumns(legacy); // second call must be a no-op, not an error
    const cols = (legacy.prepare("PRAGMA table_info(threads)").all() as Array<{ name: string }>).map((r) => r.name);
    for (const c of ["pinned_at", "archived_at", "last_read_at", "notification_level"]) {
      expect(cols).toContain(c);
    }
    // Reopening via openDb (full migrate path) on the upgraded file is also safe.
    legacy.close();
    const db2 = openDb(dbPath);
    ensureThreadColumns(db2);
    db2.close();
  });

  it("upgrades legacy threads table (NOT NULL project_id, no branch_name) with zero data loss", () => {
    // Seed a legacy database with the old schema, rows, and events.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(LEGACY_SQL);
    const ts = 1700000000000;
    legacy
      .prepare(`INSERT INTO projects (id,actor_id,name,root_path,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
      .run("p1", "local-user", "Legacy", "/tmp/legacy", ts, ts);
    legacy
      .prepare(`INSERT INTO profiles (id,actor_id,harness_id,name,auth_method,credential_dir,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run("pr1", "local-user", "mock", "m", "api_key", dir, "ready", ts, ts);
    legacy
      .prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,permission_mode,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run("t1", "local-user", "p1", "pr1", "Kept thread", "prompt", "idle", ts, ts);
    legacy
      .prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,model,effort,permission_mode,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run("t2", "local-user", "p1", "pr1", "Second", "m1", "high", "auto", "error", ts, ts + 1);
    legacy
      .prepare(`INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run("e1", "t1", 1, "user", "user_message", JSON.stringify({ type: "user_message", text: "hello" }), ts);
    legacy
      .prepare(`INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run("e2", "t2", 1, "user", "user_message", JSON.stringify({ type: "user_message", text: "kept" }), ts);
    legacy.close();

    // Reopening runs the idempotent upgrade on top of the legacy schema.
    const db = openDb(dbPath);
    const repos = createRepositories(db);

    // Schema converged: nullable project_id + branch_name present.
    const cols = db.prepare(`PRAGMA table_info(threads)`).all() as Array<{ name: string; notnull: number }>;
    expect(cols.find((c) => c.name === "project_id")?.notnull).toBe(0);
    expect(cols.some((c) => c.name === "branch_name")).toBe(true);
    expect((db.prepare(`PRAGMA foreign_key_check`).all() as unknown[])).toHaveLength(0);

    // Every pre-existing row survives verbatim, including events and FK wiring.
    const t1 = repos.threads.get("t1");
    expect(t1).toMatchObject({ id: "t1", projectId: "p1", title: "Kept thread", branchName: null });
    const t2 = repos.threads.get("t2");
    expect(t2).toMatchObject({ id: "t2", projectId: "p1", model: "m1", effort: "high", permissionMode: "auto", status: "error" });
    expect(repos.threadEvents.listAfterSeq("t1", 0)).toHaveLength(1);
    expect(repos.threadEvents.listAfterSeq("t2", 0)).toHaveLength(1);
    expect(JSON.parse(repos.threadEvents.listAfterSeq("t2", 0)[0]!.payloadJson)).toEqual({ type: "user_message", text: "kept" });

    // The upgraded table accepts projectless threads and branch names.
    const projectless = repos.threads.create({ projectId: null, profileId: "pr1", title: "Fresh", branchName: "main" });
    expect(projectless.projectId).toBeNull();
    expect(repos.threads.get(projectless.id)?.branchName).toBe("main");
    // Event append still enforces the threads FK after the swap.
    repos.threadEvents.append(projectless.id, "user", { type: "user_message", text: "after upgrade" });
    expect(() =>
      db.prepare(`INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`)
        .run("eX", "missing-thread", 1, "user", "user_message", "{}", ts),
    ).toThrow(/FOREIGN KEY/i);

    // Re-running migrate is a no-op (idempotent).
    db.close();
    const reopened = openDb(dbPath);
    expect(createRepositories(reopened).threads.list()).toHaveLength(3);
    reopened.close();
  });

  it("projectless thread CRUD works with foreign keys ON", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    expect((db.prepare(`PRAGMA foreign_keys`).get() as any).foreign_keys).toBe(1);

    const proj = repos.projects.create({ name: "P", rootPath: "/tmp/fk-on" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });

    const standalone = repos.threads.create({ projectId: null, profileId: prof.id, title: "Standalone" });
    expect(standalone.projectId).toBeNull();
    expect(standalone.branchName).toBeNull();
    const attached = repos.threads.create({ projectId: proj.id, profileId: prof.id, title: "Attached" });

    expect(repos.threads.list()).toHaveLength(2);
    expect(repos.threads.list(null).map((t) => t.id)).toEqual([standalone.id]);
    expect(repos.threads.list(proj.id).map((t) => t.id)).toEqual([attached.id]);
    expect(repos.threads.list(undefined).map((t) => t.id).sort()).toEqual([attached.id, standalone.id].sort());

    const patched = repos.threads.patch(standalone.id, { title: "Renamed", branchName: "feature/x", effort: "low" });
    expect(patched).toMatchObject({ title: "Renamed", branchName: "feature/x", effort: "low", projectId: null });
    expect(repos.threads.get(standalone.id)?.branchName).toBe("feature/x");

    repos.threadEvents.append(standalone.id, "user", { type: "user_message", text: "hi" });
    expect(repos.threadEvents.listByThread(standalone.id)).toHaveLength(1);

    // FK still enforced for unknown project ids.
    expect(() => repos.threads.create({ projectId: "nope", profileId: prof.id })).toThrow(/FOREIGN KEY/i);

    expect(repos.threads.delete(standalone.id)).toBe(true);
    expect(repos.threadEvents.listByThread(standalone.id)).toHaveLength(0);
    db.close();
  });

  it("deleting a project leaves projectless threads and their events intact", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Doomed", rootPath: "/tmp/doomed" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const standalone = repos.threads.create({ projectId: null, profileId: prof.id, title: "Survivor" });
    const attached = repos.threads.create({ projectId: proj.id, profileId: prof.id, title: "Collateral" });
    repos.threadEvents.append(standalone.id, "user", { type: "user_message", text: "keep me" });
    repos.threadEvents.append(attached.id, "user", { type: "user_message", text: "gone" });

    expect(repos.projects.delete(proj.id)).toBe(true);

    expect(repos.threads.get(attached.id)).toBeNull();
    expect(repos.threadEvents.listByThread(attached.id)).toHaveLength(0);
    const survivor = repos.threads.get(standalone.id);
    expect(survivor).toMatchObject({ id: standalone.id, projectId: null, title: "Survivor" });
    expect(repos.threadEvents.listByThread(standalone.id)).toHaveLength(1);
    expect(repos.threads.list(null).map((t) => t.id)).toEqual([standalone.id]);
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

  it("threads.fork clones events up to seq atomically with clean session", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "ForkP", rootPath: "/tmp/fork-test" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const src = repos.threads.create({ projectId: proj.id, profileId: prof.id, title: "Original", model: "m1", effort: "high", branchName: "main", permissionMode: "auto" });
    repos.threads.patch(src.id, { harnessSessionId: "sess-123" });
    repos.threadSessions.upsert({ threadId: src.id, profileId: prof.id, harnessSessionId: "sess-123" });
    repos.threadEvents.append(src.id, "user", { type: "user_message", text: "one" });
    repos.threadEvents.append(src.id, "assistant", { type: "assistant_message", text: "two" });
    repos.threadEvents.append(src.id, "user", { type: "user_message", text: "three" });

    const forked = repos.threads.fork(src.id, 2)!;
    expect(forked.id).not.toBe(src.id);
    expect(forked.harnessSessionId).toBeNull();
    expect(forked).toMatchObject({ projectId: proj.id, profileId: prof.id, model: "m1", effort: "high", branchName: "main", permissionMode: "auto", title: "Original", status: "idle" });
    const evs = repos.threadEvents.listByThread(forked.id);
    expect(evs.map((e) => e.seq)).toEqual([1, 2]);
    expect(JSON.parse(evs[1]!.payloadJson)).toEqual({ type: "assistant_message", text: "two" });
    expect(evs[0]!.id).not.toBe(repos.threadEvents.listByThread(src.id)[0]!.id);
    // Clean native session: no copied thread_sessions row.
    expect(repos.threadSessions.get(forked.id, prof.id)).toBeNull();
    // Original untouched.
    expect(repos.threadEvents.listByThread(src.id)).toHaveLength(3);
    expect(repos.threads.fork(src.id, 2, "Custom fork")?.title).toBe("Custom fork");
    expect(repos.threads.fork("missing", 1)).toBeNull();
    expect(() => repos.threads.fork(src.id, 99)).toThrow(/out of range/);
    expect(() => repos.threads.fork(src.id, 0)).toThrow(/out of range/);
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

  it("browser_recipes CRUD with project/global scoping", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "RecProj", rootPath: "/tmp/rec-proj" });

    const global = repos.browserRecipes.create({ name: "Global recipe", prompt: "Summarize {{url}}" });
    expect(global.id).toBeTruthy();
    expect(global.projectId).toBeNull();
    expect(global.actorId).toBeTruthy();
    expect(global.createdAt).toBeGreaterThan(0);
    expect(global.updatedAt).toBe(global.createdAt);

    const scoped = repos.browserRecipes.create({
      projectId: proj.id,
      name: "Scoped recipe",
      description: "only for this project",
      prompt: "Extract the table from {{url}}",
      stepsJson: JSON.stringify([{ step: 1 }]),
    });
    expect(scoped.projectId).toBe(proj.id);
    expect(scoped.description).toBe("only for this project");
    expect(scoped.stepsJson).toBe(JSON.stringify([{ step: 1 }]));

    // list(): undefined → everything; null → global only; project id → scoped first + global.
    expect(repos.browserRecipes.list()).toHaveLength(2);
    expect(repos.browserRecipes.list(null).map((r) => r.id)).toEqual([global.id]);
    const scopedList = repos.browserRecipes.list(proj.id);
    expect(scopedList.map((r) => r.id)).toEqual([scoped.id, global.id]);
    expect(repos.browserRecipes.list("other-project").map((r) => r.id)).toEqual([global.id]);

    // update patches only provided fields and bumps updatedAt.
    const updated = repos.browserRecipes.update(scoped.id, { name: "Renamed" });
    expect(updated?.name).toBe("Renamed");
    expect(updated?.prompt).toBe("Extract the table from {{url}}");
    expect(updated?.description).toBe("only for this project");
    expect(updated!.updatedAt).toBeGreaterThanOrEqual(scoped.updatedAt);
    expect(repos.browserRecipes.update("missing-id", { name: "X" })).toBeNull();

    // delete is honest about missing ids.
    expect(repos.browserRecipes.delete(scoped.id)).toBe(true);
    expect(repos.browserRecipes.delete(scoped.id)).toBe(false);
    expect(repos.browserRecipes.get(scoped.id)).toBeNull();
    expect(repos.browserRecipes.list()).toHaveLength(1);
    db.close();
  });

  it("notes CRUD with checklist, tags, pin/archive filters and search", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "NoteProj", rootPath: "/tmp/note-proj" });

    const note = repos.notes.create({
      title: "Groceries", body: "milk and eggs", tags: ["home", "weekly"], projectId: proj.id,
    });
    expect(note.kind).toBe("text");
    expect(note.pinned).toBe(false);
    expect(note.archived).toBe(false);
    expect(note.tags).toEqual(["home", "weekly"]);

    const list1 = repos.notes.create({
      title: "Trip", kind: "checklist", pinned: true,
      checklistItems: [{ id: "c1", text: "Pack bags", done: false }, { id: "c2", text: "Book flight", done: true }],
      tags: ["travel"],
    });
    expect(list1.checklistItems).toHaveLength(2);
    expect(list1.checklistItems[1]?.done).toBe(true);

    // Default list: unarchived only, pinned first.
    expect(repos.notes.list().map((n) => n.id)).toEqual([list1.id, note.id]);
    expect(repos.notes.list({ tag: "home" }).map((n) => n.id)).toEqual([note.id]);
    expect(repos.notes.list({ q: "EGGS" }).map((n) => n.id)).toEqual([note.id]);
    expect(repos.notes.list({ q: "pack" }).map((n) => n.id)).toEqual([list1.id]);
    expect(repos.notes.list({ projectId: proj.id }).map((n) => n.id)).toEqual([note.id]);

    // Patch checklist toggle + archive.
    const toggled = repos.notes.patch(list1.id, {
      checklistItems: list1.checklistItems.map((i) => (i.id === "c1" ? { ...i, done: true } : i)),
    });
    expect(toggled?.checklistItems[0]?.done).toBe(true);
    repos.notes.patch(note.id, { archived: true });
    expect(repos.notes.list().map((n) => n.id)).toEqual([list1.id]);
    expect(repos.notes.list({ archived: true }).map((n) => n.id)).toEqual([note.id]);
    expect(repos.notes.list({ archived: false })).toHaveLength(2);
    expect(repos.notes.patch("missing", { title: "x" })).toBeNull();
    expect(repos.notes.get(note.id)?.archived).toBe(true);

    expect(repos.notes.delete(note.id)).toBe(true);
    expect(repos.notes.delete(note.id)).toBe(false);
    expect(repos.notes.get(note.id)).toBeNull();
    db.close();

    // Migration is idempotent: reopening keeps rows.
    const db2 = openDb(dbPath);
    expect(createRepositories(db2).notes.list()).toHaveLength(1);
    db2.close();
  });

  it("ticket_steps append atomically with monotonic per-ticket seq", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Orch", rootPath: "/tmp/orch" });
    const t = repos.tickets.create({
      projectId: proj.id, task: "Build M0", type: "feature", effort: "high",
      criteria: ["tests pass", "lint clean"], actorId: "local-user",
    });
    expect(t.status).toBe("open");
    expect(t.actorId).toBe("local-user");
    expect(t.criteria).toEqual(["tests pass", "lint clean"]);
    expect(t.workspaceMode).toBe("shared");
    const s1 = repos.ticketSteps.append({ ticketId: t.id, role: "orchestrator", kind: "plan", summary: "one" });
    const s2 = repos.ticketSteps.append({ ticketId: t.id, role: "orchestrator", kind: "dispatch", summary: "two", payload: { x: 1 } });
    const other = repos.tickets.create({ projectId: proj.id, task: "Other", type: "bug" });
    const o1 = repos.ticketSteps.append({ ticketId: other.id, role: "user", kind: "note", summary: "other" });
    expect(s1.seq).toBe(1);
    expect(s2.seq).toBe(2);
    expect(o1.seq).toBe(1);
    expect(repos.ticketSteps.listByTicket(t.id).map((s) => s.summary)).toEqual(["one", "two"]);
    expect(repos.ticketSteps.listByTicket(t.id)[1]?.payload).toEqual({ x: 1 });
    expect(repos.ticketSteps.latest(t.id)?.seq).toBe(2);
    db.close();
  });

  it("file_locks acquire/conflict atomically, release and expiry lookup", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Locks", rootPath: "/tmp/locks" });
    const t1 = repos.tickets.create({ projectId: proj.id, task: "A", type: "feature" });
    const t2 = repos.tickets.create({ projectId: proj.id, task: "B", type: "feature" });
    const at = 1_000_000;
    const first = repos.fileLocks.tryAcquire({
      projectId: proj.id, ticketId: t1.id, relPath: "src/a.ts", holderProfileId: "prof-1",
      leaseExpiresAt: at + 30_000, baseBlobHash: "abc", at,
    });
    expect(first.acquired).toBe(true);
    if (!first.acquired) throw new Error("expected acquire");

    // Contending ticket/holder is rejected while active.
    const conflict = repos.fileLocks.tryAcquire({
      projectId: proj.id, ticketId: t2.id, relPath: "src/a.ts", holderProfileId: "prof-2",
      leaseExpiresAt: at + 40_000, at: at + 5_000,
    });
    expect(conflict.acquired).toBe(false);
    expect(conflict.lock.ticketId).toBe(t1.id);

    expect(repos.fileLocks.listByProject(proj.id)).toHaveLength(1);
    expect(repos.fileLocks.listExpired(at + 29_999)).toEqual([]);
    expect(repos.fileLocks.listExpired(at + 30_000).map((l) => l.id)).toEqual([first.lock.id]);

    // Same owner refreshes lease.
    const refreshed = repos.fileLocks.tryAcquire({
      projectId: proj.id, ticketId: t1.id, relPath: "src/a.ts", holderProfileId: "prof-1",
      leaseExpiresAt: at + 60_000, at: at + 10_000,
    });
    expect(refreshed.acquired).toBe(true);
    expect(refreshed.lock.id).toBe(first.lock.id);
    expect(refreshed.lock.leaseExpiresAt).toBe(at + 60_000);

    // Expired lock is reclaimable by another ticket.
    const reclaimed = repos.fileLocks.tryAcquire({
      projectId: proj.id, ticketId: t2.id, relPath: "src/a.ts", holderProfileId: "prof-2",
      leaseExpiresAt: at + 120_000, at: at + 60_000,
    });
    expect(reclaimed.acquired).toBe(true);
    expect(reclaimed.lock.ticketId).toBe(t2.id);

    const released = repos.fileLocks.release(reclaimed.lock.id);
    expect(released?.id).toBe(reclaimed.lock.id);
    expect(repos.fileLocks.listByProject(proj.id)).toEqual([]);
    expect(repos.fileLocks.release("missing")).toBeNull();
    db.close();
  });

  it("tickets lease expiry lookup and patch/update", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Lease", rootPath: "/tmp/lease" });
    const t = repos.tickets.create({ projectId: proj.id, task: "x", type: "feature" });
    expect(repos.tickets.listWithExpiredLeases(1000)).toEqual([]);
    repos.tickets.setLease(t.id, "holder-1", 5000);
    expect(repos.tickets.listWithExpiredLeases(4999)).toEqual([]);
    expect(repos.tickets.listWithExpiredLeases(5000).map((x) => x.id)).toEqual([t.id]);
    const blocked = repos.tickets.patch(t.id, { status: "blocked", blockers: ["lease expired"], outcome: "waiting" });
    expect(blocked?.status).toBe("blocked");
    expect(blocked?.blockers).toBe("lease expired");
    expect(repos.tickets.list({ projectId: proj.id, status: "blocked" })).toHaveLength(1);
    expect(repos.tickets.get(t.id)?.leaseHolderId).toBe("holder-1");
    db.close();
  });

  it("handovers lifecycle: pending -> conflict -> applied/rejected", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Handover", rootPath: "/tmp/handover" });
    const t = repos.tickets.create({ projectId: proj.id, task: "h", type: "feature" });
    const h = repos.handovers.create({
      projectId: proj.id, ticketId: t.id, relPath: "src/a.ts", baseBlobHash: "base",
      tempContent: "ours", mergedContent: "<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs",
      status: "conflict", conflictSummary: "line 1", actorId: "local-user",
    });
    expect(h.status).toBe("conflict");
    expect(repos.handovers.list({ projectId: proj.id, status: "conflict" })).toHaveLength(1);
    const applied = repos.handovers.update(h.id, { status: "applied", mergedContent: "resolved", resolvedAt: 12345 });
    expect(applied?.status).toBe("applied");
    expect(applied?.mergedContent).toBe("resolved");
    expect(applied?.resolvedAt).toBe(12345);
    expect(repos.handovers.list({ status: "pending" })).toEqual([]);
    const rejected = repos.handovers.create({
      projectId: proj.id, ticketId: t.id, relPath: "src/b.ts", tempContent: "x", status: "pending",
    });
    expect(repos.handovers.update(rejected.id, { status: "rejected", resolvedAt: 999 })?.status).toBe("rejected");
    expect(repos.handovers.listResolvedBefore(1000).map((r) => r.id)).toEqual([rejected.id]);
    expect(repos.handovers.delete(rejected.id)).toBe(true);
    expect(repos.handovers.get(rejected.id)).toBeNull();
    db.close();
  });

  it("prompts CRUD", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const p = repos.prompts.create({ title: "Review", content: "Review the diff" });
    expect(p.actorId).toBe("local-user");
    expect(repos.prompts.list().map((x) => x.id)).toEqual([p.id]);
    const patched = repos.prompts.patch(p.id, { title: "Review v2" });
    expect(patched?.title).toBe("Review v2");
    expect(patched?.content).toBe("Review the diff");
    expect(patched!.updatedAt).toBeGreaterThanOrEqual(p.updatedAt);
    expect(repos.prompts.patch("missing", { title: "x" })).toBeNull();
    expect(repos.prompts.delete(p.id)).toBe(true);
    expect(repos.prompts.delete(p.id)).toBe(false);
    db.close();
  });

  it("thread_attachments and thread_queue CRUD with cascade on thread/project delete", () => {
    const db = openDb(dbPath); const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "Chat", rootPath: "/tmp/chat" });
    const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: dir });
    const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id });
    const att = repos.threadAttachments.create({
      threadId: thr.id, name: "pic.png", mimeType: "image/png", size: 42, kind: "image", storageName: "stored.png",
    });
    expect(att.url).toBe(`/api/threads/${thr.id}/attachments/${att.id}`);
    expect(repos.threadAttachments.listByThread(thr.id)).toHaveLength(1);
    expect(repos.threadAttachments.storageName(att.id)).toBe("stored.png");

    const q1 = repos.threadQueue.enqueue({ threadId: thr.id, text: "first", attachmentIds: [att.id] });
    const q2 = repos.threadQueue.enqueue({ threadId: thr.id, text: "second" });
    expect(q1.position).toBe(1);
    expect(q2.position).toBe(2);
    expect(repos.threadQueue.listByThread(thr.id).map((q) => q.text)).toEqual(["first", "second"]);
    expect(repos.threadQueue.get(q1.id)?.attachmentIds).toEqual([att.id]);
    expect(repos.threadQueue.delete(q1.id)).toBe(true);
    expect(repos.threadQueue.delete(q1.id)).toBe(false);

    // Project delete cascades through threads to attachments and queue.
    expect(repos.projects.delete(proj.id)).toBe(true);
    expect(repos.threadAttachments.listByThread(thr.id)).toEqual([]);
    expect(repos.threadQueue.listByThread(thr.id)).toEqual([]);
    db.close();

    // Reopen keeps MIGRATION_005 idempotent.
    const db2 = openDb(dbPath);
    createRepositories(db2).prompts.create({ title: "persisted", content: "x" });
    db2.close();
    const db3 = openDb(dbPath);
    expect(createRepositories(db3).prompts.list().length).toBeGreaterThan(0);
    db3.close();
  });
});

describe("phase T4-T7 repositories and migrations", () => {
  let dir: string;
  let dbPath: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "noodlecup-db-t47-"));
    dbPath = join(dir, "test.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("MIGRATION_008 creates the five new tables and is idempotent", () => {
    expect(MIGRATION_008_SQL).toContain("CREATE TABLE IF NOT EXISTS ssh_hosts");
    const db = openDb(dbPath);
    for (const table of ["ssh_hosts", "db_connections", "service_instances", "scheduled_tasks", "secret_requests"]) {
      const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table) as { name?: string } | undefined;
      expect(row?.name).toBe(table);
    }
    db.close();
    // Re-open runs migrations again with zero errors.
    const db2 = openDb(dbPath);
    expect((db2.prepare("SELECT COUNT(*) AS c FROM ssh_hosts").get() as { c: number }).c).toBe(0);
    db2.close();
  });

  it("legacy mcp_servers gains new columns idempotently via ensureMcpServerColumns", () => {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        name TEXT NOT NULL UNIQUE,
        transport TEXT NOT NULL,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        env_names_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        scope TEXT NOT NULL DEFAULT 'global',
        project_id TEXT,
        builtin_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    legacy.prepare(
      "INSERT INTO mcp_servers (id,actor_id,name,transport,command,args_json,url,env_names_json,enabled,scope,project_id,builtin_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run("legacy-1", "local-user", "legacy", "stdio", "node", "[]", null, "[]", 1, "global", null, null, 1, 1);
    legacy.close();

    const db = openDb(dbPath);
    const cols = (db.prepare("PRAGMA table_info(mcp_servers)").all() as Array<{ name: string }>).map((c) => c.name);
    for (const expected of [
      "header_names_json", "oauth_client_id", "oauth_scopes_json", "oauth_auth_url",
      "oauth_token_url", "oauth_connected", "allowed_tools_json", "denied_tools_json",
    ]) {
      expect(cols).toContain(expected);
    }
    // Idempotent: calling again does not throw.
    ensureMcpServerColumns(db);
    const repos = createRepositories(db);
    const preserved = repos.mcpServers.get("legacy-1");
    expect(preserved?.name).toBe("legacy");
    expect(preserved?.headerNames).toEqual([]);
    expect(preserved?.allowedTools).toBeNull();
    db.close();
  });

  it("MCP servers persist header names, OAuth metadata, and tool filters", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const s = repos.mcpServers.create({
      name: "api",
      transport: "http",
      url: "https://api.example.com/mcp",
      headerNames: ["Authorization", "X-Api-Key", "Authorization"],
      oauthClientId: "client-1",
      oauthScopes: ["read", "write"],
      oauthAuthUrl: "https://auth.example.com/authorize",
      oauthTokenUrl: "https://auth.example.com/token",
      oauthConnected: true,
      allowedTools: ["search", "fetch"],
      deniedTools: ["danger"],
    });
    expect(s.headerNames).toEqual(["Authorization", "X-Api-Key"]);
    expect(s.oauthClientId).toBe("client-1");
    expect(s.oauthScopes).toEqual(["read", "write"]);
    expect(s.oauthConnected).toBe(true);
    expect(s.allowedTools).toEqual(["search", "fetch"]);
    expect(s.deniedTools).toEqual(["danger"]);

    const p1 = repos.mcpServers.patch(s.id, { allowedTools: null, deniedTools: ["x"] });
    expect(p1?.allowedTools).toBeNull();
    expect(p1?.deniedTools).toEqual(["x"]);
    expect(p1?.headerNames).toEqual(["Authorization", "X-Api-Key"]);
    const p2 = repos.mcpServers.patch(s.id, { oauthConnected: false, oauthScopes: ["read"] });
    expect(p2?.oauthConnected).toBe(false);
    expect(p2?.oauthScopes).toEqual(["read"]);
    db.close();
  });

  it("ssh hosts CRUD and persistence", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const h = repos.sshHosts.create({
      label: "Prod", alias: "prod", hostname: "prod.example.com", user: "deploy", port: 2222,
      identityNote: "use agent key", remoteRuntimeDir: "/srv/noodlecup",
    });
    expect(h.enabled).toBe(true);
    expect(repos.sshHosts.get(h.id)?.port).toBe(2222);
    expect(repos.sshHosts.list().map((x) => x.id)).toEqual([h.id]);
    const patched = repos.sshHosts.patch(h.id, { label: "Production", port: 2200, user: null, enabled: false });
    expect(patched?.label).toBe("Production");
    expect(patched?.port).toBe(2200);
    expect(patched?.user).toBeNull();
    expect(patched?.enabled).toBe(false);
    expect(repos.sshHosts.patch("missing", { label: "x" })).toBeNull();
    expect(repos.sshHosts.delete(h.id)).toBe(true);
    expect(repos.sshHosts.delete(h.id)).toBe(false);
    db.close();
  });

  it("db connections CRUD with hasSecret flag and readOnly literal", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const proj = repos.projects.create({ name: "DB", rootPath: "/tmp/db-proj" });
    const sqlite = repos.dbConnections.create({
      projectId: proj.id, label: "Local", engine: "sqlite", filePath: join(dir, "app.db"),
    });
    expect(sqlite.readOnly).toBe(true);
    expect(sqlite.hasSecret).toBe(false);
    expect(sqlite.engine).toBe("sqlite");

    const pg = repos.dbConnections.create({
      projectId: proj.id, label: "Prod", engine: "postgres", host: "db.example.com", port: 5432,
      databaseName: "app", sslMode: "require", hasSecret: true,
    });
    expect(pg.hasSecret).toBe(true);
    expect(repos.dbConnections.list(proj.id).map((c) => c.id)).toEqual([sqlite.id, pg.id]);
    expect(repos.dbConnections.list(null)).toEqual([]);

    const patched = repos.dbConnections.patch(pg.id, { databaseName: "app2", hasSecret: false });
    expect(patched?.databaseName).toBe("app2");
    expect(patched?.hasSecret).toBe(false);
    expect(repos.dbConnections.patch("missing", { label: "x" })).toBeNull();
    expect(repos.dbConnections.delete(sqlite.id)).toBe(true);
    expect(repos.dbConnections.get(sqlite.id)).toBeNull();
    db.close();
  });

  it("service instances CRUD tracks status/pid/exit code", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const s = repos.serviceInstances.create({
      name: "web", command: "node", args: ["server.js"], cwd: dir, port: 3000, autoRestart: true,
    });
    expect(s.status).toBe("stopped");
    expect(s.args).toEqual(["server.js"]);
    const running = repos.serviceInstances.patch(s.id, { status: "running", pid: 4242 });
    expect(running?.status).toBe("running");
    expect(running?.pid).toBe(4242);
    const errored = repos.serviceInstances.patch(s.id, { status: "errored", pid: null, lastExitCode: 1 });
    expect(errored?.status).toBe("errored");
    expect(errored?.lastExitCode).toBe(1);
    expect(repos.serviceInstances.list().map((x) => x.id)).toEqual([s.id]);
    expect(repos.serviceInstances.patch("missing", { name: "x" })).toBeNull();
    expect(repos.serviceInstances.delete(s.id)).toBe(true);
    expect(repos.serviceInstances.delete(s.id)).toBe(false);
    db.close();
  });

  it("scheduled tasks CRUD with cron/runAt and run metadata", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const cron = repos.scheduledTasks.create({
      name: "Nightly", prompt: "Run tests", cronExpression: "0 2 * * *", nextRunAt: 1000,
    });
    expect(cron.enabled).toBe(true);
    expect(cron.cronExpression).toBe("0 2 * * *");
    expect(cron.runAt).toBeNull();
    const once = repos.scheduledTasks.create({
      name: "Later", prompt: "Ping", runAt: 5000, threadId: "thr-1", projectId: "proj-1",
    });
    expect(once.runAt).toBe(5000);
    expect(repos.scheduledTasks.list().map((x) => x.id)).toEqual([cron.id, once.id]);
    expect(repos.scheduledTasks.list({ enabled: false })).toEqual([]);

    const updated = repos.scheduledTasks.patch(cron.id, {
      lastRunAt: 1100, lastStatus: "error", lastError: "boom", nextRunAt: 2000, enabled: false,
    });
    expect(updated?.lastStatus).toBe("error");
    expect(updated?.lastError).toBe("boom");
    expect(updated?.nextRunAt).toBe(2000);
    expect(updated?.enabled).toBe(false);
    expect(repos.scheduledTasks.list({ enabled: false }).map((x) => x.id)).toEqual([cron.id]);
    expect(repos.scheduledTasks.patch("missing", { name: "x" })).toBeNull();
    expect(repos.scheduledTasks.delete(once.id)).toBe(true);
    expect(repos.scheduledTasks.delete(once.id)).toBe(false);
    db.close();
  });

  it("secret requests create/list/filter/resolve without storing values", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const req = repos.secretRequests.create({
      label: "API key", reason: "needed for integration", envName: "API_KEY",
      targetScope: "mcp_env", targetId: "srv-1", threadId: "thr-2",
    });
    expect(req.status).toBe("pending");
    expect(req.resolvedAt).toBeNull();
    expect(req.envName).toBe("API_KEY");
    const second = repos.secretRequests.create({
      label: "DB password", reason: "connect", targetScope: "database", targetId: "db-1",
    });
    expect(repos.secretRequests.list().map((r) => r.id).sort()).toEqual([second.id, req.id].sort());
    expect(repos.secretRequests.list({ status: "pending" })).toHaveLength(2);

    const fulfilled = repos.secretRequests.resolve(req.id, "fulfilled", 777);
    expect(fulfilled?.status).toBe("fulfilled");
    expect(fulfilled?.resolvedAt).toBe(777);
    expect(repos.secretRequests.list({ status: "pending" }).map((r) => r.id)).toEqual([second.id]);

    const cancelled = repos.secretRequests.resolve(second.id, "cancelled");
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.resolvedAt).not.toBeNull();
    expect(repos.secretRequests.resolve("missing", "fulfilled")).toBeNull();

    // No secret value column exists anywhere in the table.
    const cols = (db.prepare("PRAGMA table_info(secret_requests)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).not.toContain("value");
    expect(cols).not.toContain("secret");
    db.close();
  });

  it("persists harness update notices across DB reopen (MIGRATION_013)", () => {
    const db1 = openDb(dbPath);
    const repos1 = createRepositories(db1);
    expect(repos1.harnessUpdateNotices.list()).toEqual([]);

    const saved = repos1.harnessUpdateNotices.upsert({
      harnessId: "pi",
      latestVersion: "1.12.0",
      message: "Update available: 1.11.0 -> 1.12.0",
      source: "session",
      detectedAt: 1700000000000,
    });
    expect(saved.harnessId).toBe("pi");
    expect(saved.source).toBe("session");

    repos1.harnessUpdateNotices.upsert({
      harnessId: "opencode",
      latestVersion: "2.7.0",
      message: "New version 2.7.0 available",
      source: "cli",
      detectedAt: 1700000001000,
    });
    db1.close();

    const db2 = openDb(dbPath);
    const repos2 = createRepositories(db2);
    expect(repos2.harnessUpdateNotices.list().map((n) => n.harnessId)).toEqual(["opencode", "pi"]);
    expect(repos2.harnessUpdateNotices.get("pi")).toMatchObject({
      harnessId: "pi",
      latestVersion: "1.12.0",
      source: "session",
      detectedAt: 1700000000000,
    });

    repos2.harnessUpdateNotices.clear("pi");
    expect(repos2.harnessUpdateNotices.get("pi")).toBeNull();
    expect(repos2.harnessUpdateNotices.list().map((n) => n.harnessId)).toEqual(["opencode"]);
    db2.close();
  });

  it("lazy-loads up to 3 latest responses and falls back to single_loop on oversized turns", () => {
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const profile = repos.profiles.create({ name: "p", harnessId: "mock", authMethod: "api_key" });
    const thread = repos.threads.create({ actorId: "u", profileId: profile.id, projectId: null, title: "lazy" });

    // 5 normal turns (user + assistant)
    for (let i = 1; i <= 5; i++) {
      repos.threadEvents.append(thread.id, "u", { type: "user_message", text: `turn ${i}` });
      repos.threadEvents.append(thread.id, profile.id, { type: "assistant_message", text: `reply ${i}` });
    }
    const page1 = repos.threadEvents.listTailByResponses(thread.id, { maxResponses: 3, maxBytes: 512 * 1024 });
    expect(page1.mode).toBe("responses");
    expect(page1.loadedResponses).toBe(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.events.map((e) => (JSON.parse(e.payloadJson) as { text: string }).text)).toEqual([
      "turn 3",
      "reply 3",
      "turn 4",
      "reply 4",
      "turn 5",
      "reply 5",
    ]);

    const page2 = repos.threadEvents.listTailByResponses(thread.id, {
      beforeSeq: page1.oldestSeq,
      maxResponses: 3,
      maxBytes: 512 * 1024,
    });
    expect(page2.hasMore).toBe(false);
    expect(page2.loadedResponses).toBe(2);
    expect(page2.events.map((e) => (JSON.parse(e.payloadJson) as { text: string }).text)).toEqual([
      "turn 1",
      "reply 1",
      "turn 2",
      "reply 2",
    ]);

    // Oversized single turn with multiple tool loops triggers single_loop fallback.
    const bigThread = repos.threads.create({ actorId: "u", profileId: profile.id, projectId: null, title: "big" });
    repos.threadEvents.append(bigThread.id, "u", { type: "user_message", text: "huge task" });
    for (let i = 1; i <= 6; i++) {
      repos.threadEvents.append(bigThread.id, profile.id, {
        type: "tool_call",
        toolCallId: `tc-${i}`,
        name: "read",
        input: { path: `file-${i}.ts` },
      });
      repos.threadEvents.append(bigThread.id, profile.id, {
        type: "tool_result",
        toolCallId: `tc-${i}`,
        name: "read",
        output: "x".repeat(12_000),
      });
      repos.threadEvents.append(bigThread.id, profile.id, {
        type: "assistant_message",
        text: `checkpoint ${i}`,
      });
    }
    const big1 = repos.threadEvents.listTailByResponses(bigThread.id, {
      maxResponses: 3,
      maxBytes: 32 * 1024,
      maxEvents: 20,
    });
    expect(big1.mode).toBe("single_loop");
    expect(big1.hasMore).toBe(true);
    expect(big1.oldestSeq).toBeGreaterThan(1);
    expect(big1.events.length).toBeLessThan(19);

    const big2 = repos.threadEvents.listTailByResponses(bigThread.id, {
      beforeSeq: big1.oldestSeq,
      maxResponses: 1,
      maxBytes: 32 * 1024,
      maxEvents: 20,
    });
    expect(big2.oldestSeq!).toBeLessThan(big1.oldestSeq!);
    db.close();
  });
});

describe("MIGRATION_014_SQL: time settings & calendar events", () => {
  it("persists time settings singleton and calendar events across DB reopen with range/status filters", () => {
    const dbPath = join(tmpdir(), `nc-cal-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    const db1 = openDb(dbPath);
    const repos1 = createRepositories(db1);

    // Singleton settings: defaults -> put -> get round-trip.
    expect(repos1.timeSettings.get()).toEqual(
      expect.objectContaining({ timezone: "UTC", injectTimeContext: true, weekStartsOn: 1 }),
    );
    const next = {
      ...repos1.timeSettings.get(),
      timezone: "Asia/Dubai",
      autoDetectTimezone: false,
      timeFormat: "12h" as const,
      workingDays: [0, 2, 4],
      injectTimeContext: false,
      agentCanModifyCalendar: false,
      defaultReminderMinutes: null,
    };
    expect(repos1.timeSettings.put(next)).toEqual(next);
    expect(repos1.timeSettings.get()).toEqual(next);
    db1.close();

    // Reopen: settings survive; events are created and queried across the reopen.
    const db2 = openDb(dbPath);
    const repos2 = createRepositories(db2);
    expect(repos2.timeSettings.get().timezone).toBe("Asia/Dubai");

    const t0 = 1_700_000_000_000;
    const HOUR = 3_600_000;
    const evA = repos2.calendarEvents.create({
      title: "Spanning standup",
      description: "multi-day",
      startAt: t0,
      endAt: t0 + 26 * HOUR,
      allDay: false,
      timezone: "Asia/Dubai",
      colorToken: "warning",
    });
    const evB = repos2.calendarEvents.create({
      title: "Later review",
      startAt: t0 + 48 * HOUR,
      endAt: t0 + 49 * HOUR,
      timezone: "Asia/Dubai",
    });
    expect(evB.actorId).toBe("local-user");
    expect(evB.status).toBe("scheduled");
    expect(evB.reminderMinutes).toBeNull();

    // Range filter: only events overlapping [t0 + 25h, t0 + 26h] match.
    const inRange = repos2.calendarEvents.list({ from: t0 + 25 * HOUR, to: t0 + 26 * HOUR });
    expect(inRange.map((e) => e.id)).toEqual([evA.id]);
    const wide = repos2.calendarEvents.list({ from: t0 - 1, to: t0 + 100 * HOUR });
    expect(wide.map((e) => e.id)).toEqual([evA.id, evB.id]);

    // Status update + filtered read.
    const done = repos2.calendarEvents.patch(evA.id, { status: "completed" });
    expect(done?.status).toBe("completed");
    expect(done?.updatedAt).toBeGreaterThanOrEqual(evA.updatedAt);
    expect(repos2.calendarEvents.list({ status: "completed" }).map((e) => e.id)).toEqual([evA.id]);
    expect(repos2.calendarEvents.list({ status: "cancelled" })).toEqual([]);

    // get/delete round-trip; patch on missing id is null.
    expect(repos2.calendarEvents.get(evB.id)?.title).toBe("Later review");
    expect(repos2.calendarEvents.patch("missing", { title: "x" })).toBeNull();
    expect(repos2.calendarEvents.delete(evB.id)).toBe(true);
    expect(repos2.calendarEvents.delete(evB.id)).toBe(false);
    expect(repos2.calendarEvents.get(evB.id)).toBeNull();
    db2.close();
  });
});

describe("MIGRATION_019_SQL: model_ratings", () => {
  it("supports idempotent migration, upsert/update/list/delete, CHECK constraint, and cascade delete", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-ratings-"));
    const dbPath = join(dir, "app.db");
    try {
      const db1 = openDb(dbPath);
      const repos1 = createRepositories(db1);
      const p = repos1.projects.create({ name: "RateProj", rootPath: join(dir, "proj") });
      const prof = repos1.profiles.create({
        harnessId: "pi",
        name: "pi-main",
        authMethod: "oauth_cli",
        defaultModel: "claude-sonnet-4-5",
      });
      const t = repos1.threads.create({
        projectId: p.id,
        profileId: prof.id,
        model: "anthropic/claude-sonnet-4-5",
        title: "Rated thread",
      });

      // Whole-thread rating insert + upsert update (same id preserved on conflict update).
      const r1 = repos1.modelRatings.upsert({
        threadId: t.id,
        turnSeq: null,
        profileId: prof.id,
        harnessId: prof.harnessId,
        model: t.model,
        taskKind: "coding",
        rating: 4,
        note: "solid",
      });
      expect(r1.turnKey).toBe("thread");
      expect(r1.rating).toBe(4);
      const r1Updated = repos1.modelRatings.upsert({
        threadId: t.id,
        turnSeq: null,
        profileId: prof.id,
        harnessId: prof.harnessId,
        model: t.model,
        taskKind: "refactor",
        rating: 5,
        note: "great after retry",
      });
      expect(r1Updated.id).toBe(r1.id);
      expect(r1Updated.rating).toBe(5);
      expect(r1Updated.taskKind).toBe("refactor");
      expect(r1Updated.note).toBe("great after retry");

      // Turn-scoped rating lives alongside whole-thread rating.
      const rTurn = repos1.modelRatings.upsert({
        threadId: t.id,
        turnSeq: 7,
        profileId: prof.id,
        harnessId: prof.harnessId,
        model: t.model,
        taskKind: "debugging",
        rating: 3,
      });
      expect(rTurn.turnKey).toBe("7");
      expect(rTurn.turnSeq).toBe(7);

      expect(repos1.modelRatings.listByThread(t.id)).toHaveLength(2);
      expect(repos1.modelRatings.listAll({ harnessId: "pi" })).toHaveLength(2);
      expect(repos1.modelRatings.listAll({ taskKind: "debugging" }).map((r) => r.id)).toEqual([rTurn.id]);
      expect(repos1.modelRatings.listAll({ harnessId: "opencode" })).toEqual([]);

      // CHECK(rating >= 1 AND rating <= 5) enforced by SQLite.
      expect(() =>
        repos1.modelRatings.upsert({
          threadId: t.id,
          turnSeq: 9,
          harnessId: "pi",
          rating: 6,
        }),
      ).toThrow();

      // Reopen confirms idempotency and persistence.
      db1.close();
      const db2 = openDb(dbPath);
      const repos2 = createRepositories(db2);
      expect(repos2.modelRatings.listByThread(t.id)).toHaveLength(2);

      // Explicit delete works.
      expect(repos2.modelRatings.delete(rTurn.id)).toBe(true);
      expect(repos2.modelRatings.delete(rTurn.id)).toBe(false);
      expect(repos2.modelRatings.listByThread(t.id)).toHaveLength(1);

      // Thread removal cascades to remaining ratings.
      expect(repos2.threads.delete(t.id)).toBe(true);
      expect(repos2.modelRatings.listAll()).toEqual([]);
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MIGRATION_020_SQL: brainstorm boards, decisions, tasks", () => {
  it("supports idempotent reopen, board CRUD/version conflicts, filters, decisions/tasks, and cascade delete", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-brainstorm-db-"));
    const dbPath = join(dir, "app.db");
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
    try {
      const db1 = openDb(dbPath);
      const repos1 = createRepositories(db1);
      const p1 = repos1.projects.create({ name: "Brainstorm One", rootPath: join(dir, "p1") });
      const p2 = repos1.projects.create({ name: "Brainstorm Two", rootPath: join(dir, "p2") });

      const boardA = repos1.brainstorm.create({
        title: "Auth flow",
        projectId: p1.id,
        threadId: "thread-1",
        sceneJson: buildBrainstormTemplate("flowchart").sceneJson,
      });
      expect(boardA).toMatchObject({
        projectId: p1.id,
        threadId: "thread-1",
        title: "Auth flow",
        version: 1,
      });
      expect(JSON.parse(boardA.semanticJson).nodes).toHaveLength(4);
      expect(JSON.parse(boardA.semanticJson).edges).toHaveLength(4);
      expect(boardA.asciiCache).toContain("Start");

      await pause();
      const boardB = repos1.brainstorm.create({
        title: "Payments",
        projectId: p2.id,
        threadId: null,
        sceneJson: buildBrainstormTemplate("ui_shell").sceneJson,
      });
      await pause();
      const boardC = repos1.brainstorm.create({
        title: "Auth follow-up",
        projectId: p1.id,
        threadId: "thread-1",
        sceneJson: buildBrainstormTemplate("blank").sceneJson,
      });

      // Latest board for a linked thread resolves deterministically.
      expect(repos1.brainstorm.getLatestByThread("thread-1")?.id).toBe(boardC.id);
      expect(repos1.brainstorm.getLatestByThread("no-such-thread")).toBeNull();

      // Summary filters: projectId, threadId, case-insensitive title search.
      const all = repos1.brainstorm.listSummaries();
      expect(all).toHaveLength(3);
      expect(
        repos1.brainstorm
          .listSummaries({ projectId: p1.id })
          .map((b) => b.id)
          .sort(),
      ).toEqual([boardA.id, boardC.id].sort());
      expect(
        repos1.brainstorm
          .listSummaries({ threadId: "thread-1" })
          .map((b) => b.id)
          .sort(),
      ).toEqual([boardA.id, boardC.id].sort());
      expect(
        repos1.brainstorm
          .listSummaries({ q: "auth" })
          .map((b) => b.id)
          .sort(),
      ).toEqual([boardA.id, boardC.id].sort());
      expect(repos1.brainstorm.listSummaries({ projectId: p2.id, q: "PAY" }).map((b) => b.id)).toEqual([
        boardB.id,
      ]);
      const summaryA0 = repos1.brainstorm
        .listSummaries({ threadId: "thread-1" })
        .find((b) => b.id === boardA.id)!;
      expect(summaryA0).toMatchObject({
        nodeCount: 4,
        edgeCount: 4,
        decisionCount: 0,
        taskCount: 0,
        version: 1,
      });

      // Optimistic concurrency: wrong expectedVersion conflicts without mutating.
      const conflict = repos1.brainstorm.update(boardA.id, {
        title: "Renamed",
        expectedVersion: 99,
      });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok && conflict.reason === "conflict") {
        expect(conflict.currentVersion).toBe(1);
        expect(conflict.board.title).toBe("Auth flow");
      } else {
        throw new Error("expected version conflict");
      }
      expect(repos1.brainstorm.update("missing", { title: "x" })).toEqual({
        ok: false,
        reason: "not_found",
      });

      // Matching version updates title + scene, auto-compiles semantic/ascii, bumps version.
      const updated = repos1.brainstorm.update(boardA.id, {
        title: "Auth flow v2",
        sceneJson: buildBrainstormTemplate("sequence").sceneJson,
        expectedVersion: 1,
      });
      expect(updated.ok).toBe(true);
      if (!updated.ok) throw new Error("expected board update");
      expect(updated.board.version).toBe(2);
      expect(updated.board.title).toBe("Auth flow v2");
      expect(JSON.parse(updated.board.semanticJson).nodes).toHaveLength(3);
      expect(updated.board.asciiCache).toContain("Database");
      const stale = repos1.brainstorm.update(boardA.id, {
        title: "Clobber",
        expectedVersion: 1,
      });
      expect(stale.ok).toBe(false);

      // Decisions: defaults, update, list.
      const d1 = repos1.brainstorm.createDecision(boardA.id, { title: "Use SQLite" });
      expect(d1).toMatchObject({
        boardId: boardA.id,
        nodeId: null,
        title: "Use SQLite",
        status: "open",
        rationale: "",
      });
      const d2 = repos1.brainstorm.createDecision(boardA.id, {
        title: "Use Mermaid",
        status: "accepted",
        rationale: "portable",
        nodeId: "fc-start",
      });
      expect(d2).toMatchObject({
        title: "Use Mermaid",
        status: "accepted",
        rationale: "portable",
        nodeId: "fc-start",
      });
      expect(repos1.brainstorm.listDecisions(boardA.id)).toHaveLength(2);
      const d2u = repos1.brainstorm.updateDecision(d2.id, {
        status: "rejected",
        rationale: "changed mind",
      });
      expect(d2u).toMatchObject({
        id: d2.id,
        title: "Use Mermaid",
        status: "rejected",
        rationale: "changed mind",
      });
      expect(repos1.brainstorm.getDecision(d2.id)?.status).toBe("rejected");
      expect(repos1.brainstorm.updateDecision("missing", { title: "x" })).toBeNull();

      // Tasks: defaults, DAG deps, honest nullable metrics, calendar link.
      const t1 = repos1.brainstorm.createTask(boardA.id, { title: "Build API" });
      expect(t1).toMatchObject({
        boardId: boardA.id,
        title: "Build API",
        description: "",
        dependsOn: [],
        taskKind: "general",
        estTokensP50: null,
        estTokensP90: null,
        actualTokens: null,
        calendarEventId: null,
        status: "draft",
      });
      const t2 = repos1.brainstorm.createTask(boardA.id, {
        title: "Wire UI",
        description: "React panel",
        dependsOn: [t1.id],
        taskKind: "frontend",
        estTokensP50: 1000,
        estTokensP90: 2200,
        actualTokens: 1100,
        status: "scheduled",
      });
      expect(t2).toMatchObject({
        description: "React panel",
        dependsOn: [t1.id],
        taskKind: "frontend",
        estTokensP50: 1000,
        estTokensP90: 2200,
        actualTokens: 1100,
        status: "scheduled",
      });
      expect(repos1.brainstorm.listTasks(boardA.id)).toHaveLength(2);

      const event = repos1.calendarEvents.create({
        actorId: "brainstorm",
        projectId: p1.id,
        threadId: "thread-1",
        title: t1.title,
        description: t1.description,
        startAt: 1000,
        endAt: 2000,
        allDay: false,
        timezone: "UTC",
        colorToken: "primary",
        reminderMinutes: null,
      });
      const t1u = repos1.brainstorm.updateTask(t1.id, {
        calendarEventId: event.id,
        status: "scheduled",
        actualTokens: 420,
      });
      expect(t1u).toMatchObject({
        id: t1.id,
        calendarEventId: event.id,
        status: "scheduled",
        actualTokens: 420,
      });
      expect(repos1.brainstorm.updateTask("missing", { title: "x" })).toBeNull();

      // Summary counts track decisions/tasks + latest version.
      const summaryA1 = repos1.brainstorm
        .listSummaries({ threadId: "thread-1" })
        .find((b) => b.id === boardA.id)!;
      expect(summaryA1).toMatchObject({
        nodeCount: 3,
        edgeCount: 4,
        decisionCount: 2,
        taskCount: 2,
        version: 2,
      });

      // Deletes remove child rows individually.
      expect(repos1.brainstorm.deleteDecision(d1.id)).toBe(true);
      expect(repos1.brainstorm.deleteDecision(d1.id)).toBe(false);
      expect(repos1.brainstorm.deleteTask(t2.id)).toBe(true);
      expect(repos1.brainstorm.deleteTask(t2.id)).toBe(false);

      // Reopen confirms migration idempotency and persistence.
      db1.close();
      const db2 = openDb(dbPath);
      const repos2 = createRepositories(db2);
      expect(repos2.brainstorm.get(boardA.id)).toMatchObject({
        title: "Auth flow v2",
        version: 2,
      });
      expect(repos2.brainstorm.listDecisions(boardA.id).map((d) => d.id)).toEqual([d2.id]);
      expect(repos2.brainstorm.listTasks(boardA.id).map((t) => t.id)).toEqual([t1.id]);

      // Board delete cascades to remaining decisions/tasks.
      expect(repos2.brainstorm.delete(boardA.id)).toBe(true);
      expect(repos2.brainstorm.delete(boardA.id)).toBe(false);
      expect(repos2.brainstorm.getDecision(d2.id)).toBeNull();
      expect(repos2.brainstorm.getTask(t1.id)).toBeNull();
      expect(repos2.brainstorm.listDecisions(boardA.id)).toEqual([]);
      expect(repos2.brainstorm.listTasks(boardA.id)).toEqual([]);
      expect(
        repos2.brainstorm
          .listSummaries()
          .map((b) => b.id)
          .sort(),
      ).toEqual([boardB.id, boardC.id].sort());
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
