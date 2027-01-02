import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import WebSocket from "ws";
import { openDb, createRepositories, computeUsageWindow } from "@noodlecup/db";
import type {
  BrowserDriver,
  BrowserTabInfo,
  ComputedStylesResult,
  ConsoleLogEntry,
  NetworkErrorEntry,
  ViewportOptions,
  EvalOptions,
  ExtractOptions,
  ExtractResult,
  MarkdownOptions,
  MarkdownResult,
  NavigateOptions,
  OpenOptions,
  PressKeyOptions,
  ScreenshotOptions,
  ScreenshotResult,
  ScrollOptions,
  SelectOptions,
  SnapshotOptions,
  SnapshotResult,
  TakeoverEvent,
  TakeoverRequest,
  TypeOptions,
  WaitOptions,
  WaitResult,
} from "@noodlecup/browser";
import { buildApp, type BuildAppOptions, type BuiltApp } from "./app.js";
import { BrowserService } from "./runtime/browser-service.js";
import { createSecretStore } from "./secrets/store.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean | Promise<boolean>, ms = 10000): Promise<void> {
  const start = Date.now();
  while (!(await fn())) { if (Date.now() - start > ms) throw new Error("waitFor timeout"); await sleep(20); }
}

function makeGitRepo(cwd: string): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
  mkdirSync(cwd, { recursive: true });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@test.local");
  git("config", "user.name", "Test");
  writeFileSync(join(cwd, "file.txt"), "x");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
}

describe("server API + WS (mock bridge)", () => {
  let dir: string; let built: BuiltApp; let base: string; let projectId: string; let profileId: string; let threadId: string;
  const SECRET = "sk-test-DO-NOT-LEAK-999";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "nc-server-"));
    const db = openDb(join(dir, "app.db"));
    const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
    built = await buildApp({ repos: createRepositories(db), secretStore, noodlecupHome: dir, allowMock: true, sessionIdleMs: 0 });
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = built.app.server.address() as any;
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(async () => { await built.close(); rmSync(dir, { recursive: true, force: true }); });

  const j = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* empty */ }
    return { status: res.status, json, text };
  };

  it("harnesses + projects + profiles (no secret echo)", async () => {
    const h = await j("GET", "/api/harnesses");
    expect(h.json.map((x: any) => x.harnessId)).toContain("mock");
    const p = await j("POST", "/api/projects", { name: "Demo", rootPath: join(dir, "proj") });
    expect(p.status).toBe(201); projectId = p.json.id;
    const prof = await j("POST", "/api/profiles", { harnessId: "mock", name: "mock-1", authMethod: "api_key", envVarName: "MOCK_API_KEY" });
    expect(prof.status).toBe(201); profileId = prof.json.id;
    expect(prof.json.secretRef).toBeTruthy();
    expect(prof.json.credentialDir).toContain(profileId);
    const sec = await j("POST", `/api/profiles/${profileId}/secret`, { secret: SECRET });
    expect(sec.json).toEqual({ ok: true });
    expect(sec.text).not.toContain(SECRET);
    const list = await j("GET", "/api/profiles");
    expect(list.text).not.toContain(SECRET);
    const disc = await j("POST", `/api/profiles/${profileId}/discover`, {});
    expect(disc.json.authenticated).toBe(true);
    expect(disc.text).not.toContain(SECRET);
  });

  it("thread message streams over WS, persists, and replays afterSeq", async () => {
    const t = await j("POST", "/api/threads", { projectId, profileId, title: "T1" });
    expect(t.status).toBe(201); threadId = t.json.id;

    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    const records: any[] = [];
    ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.type === "event") records.push(m.record); });
    await new Promise<void>((res) => ws.on("open", () => res()));
    ws.send(JSON.stringify({ type: "subscribe", threadId, afterSeq: 0 }));

    const send = await j("POST", `/api/threads/${threadId}/messages`, { text: "hello [tool]" });
    expect(send.status).toBe(202);
    await waitFor(() => records.some((r) => r.type === "assistant_message" || (r.type === "assistant_delta" && r.seq > 1)));
    await waitFor(() => records.some((r) => r.type === "tool_call"));
    expect(records.some((r) => r.type === "user_message")).toBe(true);
    ws.close();

    await sleep(300);
    const events = await j("GET", `/api/threads/${threadId}/events?afterSeq=0`);
    expect(events.json.length).toBeGreaterThan(2);
    const seqs = events.json.map((e: any) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a: number, b: number) => a - b));
    expect(events.text).not.toContain(SECRET);
    const lastSeq = seqs[seqs.length - 1];
    const replay = await j("GET", `/api/threads/${threadId}/events?afterSeq=${lastSeq}`);
    expect(replay.json).toEqual([]);

    // WS replay on reconnect with afterSeq
    const ws2 = new WebSocket(base.replace("http", "ws") + "/ws");
    const replayed: any[] = [];
    ws2.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.type === "event") replayed.push(m.record); });
    await new Promise<void>((res) => ws2.on("open", () => res()));
    ws2.send(JSON.stringify({ type: "subscribe", threadId, afterSeq: 1 }));
    await waitFor(() => replayed.length > 0);
    expect(replayed[0].seq).toBe(2);
    ws2.close();
  });

  it("cancel and permission endpoints", async () => {
    const cancel = await j("POST", `/api/threads/${threadId}/cancel`, {});
    expect(cancel.json).toEqual({ ok: true });
    const bad = await j("POST", `/api/threads/${threadId}/permissions/nope`, { decision: "allow" });
    expect(bad.status).toBe(409);
  });

  it("login flow over WS (mock)", async () => {
    const login = await j("POST", `/api/profiles/${profileId}/login`, { noBrowser: true });
    expect(login.status).toBe(201);
    const loginId = login.json.loginId;
    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    const seen: string[] = [];
    ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.type === "login_event") seen.push(m.event.type); });
    await new Promise<void>((res) => ws.on("open", () => res()));
    ws.send(JSON.stringify({ type: "login_subscribe", loginId }));
    await waitFor(() => seen.includes("exit"));
    expect(seen).toContain("url");
    ws.close();
  });

  it("validation rejects bad payloads", async () => {
    expect((await j("POST", "/api/projects", { name: "" })).status).toBe(400);
    expect((await j("POST", "/api/threads", { projectId: "missing", profileId })).status).toBe(400);
    expect((await j("GET", "/api/threads/nope")).status).toBe(404);
  });

  it("GET /api/projects/:id/git reports repo info or clean non-repo result", async () => {
    const repoRoot = join(dir, "git-proj-route");
    makeGitRepo(repoRoot);
    const gitProj = (await j("POST", "/api/projects", { name: "GitRoute", rootPath: repoRoot })).json;
    const git = await j("GET", `/api/projects/${gitProj.id}/git`);
    expect(git.status).toBe(200);
    expect(git.json).toEqual({ isGitRepo: true, branch: "main", detached: false });

    const plainRoot = join(dir, "plain-proj-route");
    mkdirSync(plainRoot, { recursive: true });
    const plainProj = (await j("POST", "/api/projects", { name: "PlainRoute", rootPath: plainRoot })).json;
    const plain = await j("GET", `/api/projects/${plainProj.id}/git`);
    expect(plain.json).toEqual({ isGitRepo: false, branch: null, detached: false });

    expect((await j("GET", "/api/projects/missing-id/git")).status).toBe(404);
  });

  it("POST /api/threads/:id/regenerate-title derives from the first user message", async () => {
    const t = (await j("POST", "/api/threads", { projectId, profileId, title: "New Thread" })).json;
    const tid: string = t.id;

    // Empty thread: fallback title.
    const emptyRegen = await j("POST", `/api/threads/${tid}/regenerate-title`, {});
    expect(emptyRegen.status).toBe(200);
    expect(emptyRegen.json.title).toBe("New Thread");

    const send = await j("POST", `/api/threads/${tid}/messages`, { text: "please refactor the billing module tonight" });
    expect(send.status).toBe(202);
    await sleep(200);

    const regen = await j("POST", `/api/threads/${tid}/regenerate-title`, {});
    expect(regen.status).toBe(200);
    expect(regen.json.title).toBe("Please refactor the billing module tonight");
    const after = await j("GET", `/api/threads/${tid}`);
    expect(after.json.title).toBe("Please refactor the billing module tonight");

    expect((await j("POST", "/api/threads/missing-id/regenerate-title", {})).status).toBe(404);
  });

  it("POST /api/threads/:id/fork clones up to seq with clean session; 404/400 handled", async () => {
    const t = (await j("POST", "/api/threads", { projectId, profileId, title: "ForkSource" })).json;
    const send = await j("POST", `/api/threads/${t.id}/messages`, { text: "fork me please" });
    expect(send.status).toBe(202);
    await sleep(250);
    const evs = (await j("GET", `/api/threads/${t.id}/events`)).json;
    expect(evs.length).toBeGreaterThan(1);
    const upToSeq = evs[evs.length - 1].seq;
    const forked = await j("POST", `/api/threads/${t.id}/fork`, { upToSeq });
    expect(forked.status).toBe(201);
    expect(forked.json.id).not.toBe(t.id);
    expect(forked.json.harnessSessionId).toBeNull();
    expect(forked.json.title).toBe("ForkSource");
    const fevs = (await j("GET", `/api/threads/${forked.json.id}/events`)).json;
    expect(fevs).toHaveLength(upToSeq);
    expect((await j("POST", `/api/threads/${t.id}/fork`, { upToSeq: 0 })).status).toBe(400);
    expect((await j("POST", `/api/threads/${t.id}/fork`, { upToSeq: 99999 })).status).toBe(400);
    expect((await j("POST", `/api/threads/${t.id}/fork`, {})).status).toBe(400);
    expect((await j("POST", `/api/threads/missing-id/fork`, { upToSeq: 1 })).status).toBe(404);
  });

  it("GET /api/threads/:id/stats returns all six usage fields + context snapshot honestly", async () => {
    const t = (await j("POST", "/api/threads", { projectId, profileId })).json;
    const stats = await j("GET", `/api/threads/${t.id}/stats`);
    expect(stats.status).toBe(200);
    expect(stats.json).toEqual({
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      costUsd: null,
      contextUsedPct: null,
      contextUsedTokens: null,
      contextLimitTokens: null,
    });

    // Real persisted usage rows + a persisted context snapshot (second handle
    // writes to the same WAL DB) must flow through honestly.
    const db2 = openDb(join(dir, "app.db"));
    try {
      const repos2 = createRepositories(db2);
      // Backdate to 2020 so this thread's rows never leak into other tests'
      // recent-window /api/usage/summary assertions (stats aggregate all rows).
      const oldTs = Date.UTC(2020, 0, 1);
      repos2.threadEvents.appendImported(t.id, "user", {
        type: "usage",
        inputTokens: 120,
        outputTokens: 50,
        reasoningTokens: 20,
        cacheReadTokens: 5,
        cacheWriteTokens: 2,
        costUsd: 0.01,
      }, oldTs);
      repos2.threadEvents.appendImported(t.id, "user", { type: "usage", inputTokens: 30, outputTokens: 10, costUsd: 0.02 }, oldTs);
      repos2.threadSessions.upsert({ threadId: t.id, profileId, harnessSessionId: "stats-sess-1" });
      repos2.threadSessions.updateUsage(t.id, profileId, { usedTokens: 140, limitTokens: 200000, usedPct: 0.07 });
    } finally {
      db2.close();
    }
    const full = await j("GET", `/api/threads/${t.id}/stats`);
    expect(full.status).toBe(200);
    expect(full.json).toMatchObject({
      inputTokens: 150,
      outputTokens: 60,
      reasoningTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 2,
      contextUsedPct: 0.07,
      contextUsedTokens: 140,
      contextLimitTokens: 200000,
    });
    expect(full.json.costUsd).toBeCloseTo(0.03, 10);
    expect((await j("GET", "/api/threads/missing-id/stats")).status).toBe(404);
  });

  it("GET /api/usage/summary aggregates real events for every range; invalid input → 400", async () => {
    const t = (await j("POST", "/api/threads", { projectId, profileId, title: "UsageSummary" })).json;
    expect(t.id).toBeTruthy();
    // A second DB handle writes real persisted usage events (backdated) so the
    // HTTP route aggregates genuine rows — nothing fabricated.
    const db2 = openDb(join(dir, "app.db"));
    try {
      const repos2 = createRepositories(db2);
      const now = Date.now();
      const addUsage = (payload: unknown, createdAt: number) => {
        const rec = repos2.threadEvents.append(t.id, "user", payload as any);
        db2.prepare(`UPDATE thread_events SET created_at=? WHERE id=?`).run(createdAt, rec.id);
      };
      addUsage({ type: "usage", inputTokens: 120, outputTokens: 60, costUsd: 0.03 }, now - 60_000);
      addUsage({ type: "usage", inputTokens: 30 }, now - 10 * 60_000); // costUsd absent → honest null

      // 24h is deterministic (source=noodlecup isolates SQLite rows from host sessions).
      const r24 = await j("GET", "/api/usage/summary?range=24h&source=noodlecup");
      expect(r24.status).toBe(200);
      const s = r24.json;
      expect(s.range).toBe("24h");
      expect(s.source).toBe("noodlecup");
      expect(s.granularity).toBe("hour");
      expect(s.overall).toMatchObject({ inputTokens: 150, outputTokens: 60, eventCount: 2, threadCount: 1, providerCount: 1 });
      expect(s.overall.costUsd).toBeCloseTo(0.03, 10);
      expect(s.buckets.length).toBeGreaterThanOrEqual(24);
      expect(s.buckets.reduce((a: number, b: any) => a + (b.inputTokens ?? 0), 0)).toBe(150);
      expect(s.buckets.reduce((a: number, b: any) => a + b.eventCount, 0)).toBe(2);
      expect(s.heatmap.cells.reduce((a: number, c: any) => a + c.eventCount, 0)).toBe(2);
      expect(s.byProvider).toHaveLength(1);
      expect(s.byProvider[0].profileId).toBe(profileId);
      expect(s.byProvider[0].origin).toBe("noodlecup");
      expect(s.byModel).toHaveLength(1);
      expect(s.byModel[0].model).toBeNull(); // thread model unset → honest null
      expect(s.byThread[0].threadId).toBe(t.id);
      expect(s.byThread[0].title).toBe("UsageSummary");
      expect(s.byThread[0].origin).toBe("noodlecup");

      // Every range answers 200 with the exact structure; bucket + heatmap
      // counts always reconcile with overall.eventCount.
      for (const range of ["1d", "3d", "7d", "30d"]) {
        const res = await j("GET", `/api/usage/summary?range=${range}&source=noodlecup`);
        expect(res.status).toBe(200);
        expect(res.json.range).toBe(range);
        expect(Array.isArray(res.json.buckets)).toBe(true);
        expect(res.json.buckets.reduce((a: number, b: any) => a + b.eventCount, 0)).toBe(res.json.overall.eventCount);
        expect(res.json.heatmap.cells.reduce((a: number, c: any) => a + c.eventCount, 0)).toBe(res.json.overall.eventCount);
      }

      // source=local and source=all both return 200 with source + localScan metadata.
      const rLocal = await j("GET", "/api/usage/summary?range=7d&source=local");
      expect(rLocal.status).toBe(200);
      expect(rLocal.json.source).toBe("local");
      expect(rLocal.json.localScan).toBeDefined();
      expect(rLocal.json.byThread.every((r: any) => r.origin === "local")).toBe(true);

      const rAll = await j("GET", "/api/usage/summary?range=7d&source=all");
      expect(rAll.status).toBe(200);
      expect(rAll.json.source).toBe("all");
      expect(rAll.json.localScan).toBeDefined();
      expect(rAll.json.overall.eventCount).toBeGreaterThanOrEqual(2);

      // 1d counts exactly the events at/after local midnight (server tz default).
      const day1Start = computeUsageWindow("1d", Date.now(), -new Date().getTimezoneOffset()).sinceMs;
      const expected1d = [now - 60_000, now - 10 * 60_000].filter((ts) => ts >= day1Start).length;
      const r1 = await j("GET", "/api/usage/summary?range=1d&source=noodlecup");
      expect(r1.json.overall.eventCount).toBe(expected1d);

      // tzOffsetMin is honoured; invalid range/tz/source answer 400.
      const rtz = await j("GET", "/api/usage/summary?range=7d&tzOffsetMin=330&source=noodlecup");
      expect(rtz.status).toBe(200);
      expect(rtz.json.tzOffsetMin).toBe(330);
      expect((await j("GET", "/api/usage/summary?range=5d")).status).toBe(400);
      expect((await j("GET", "/api/usage/summary")).status).toBe(400);
      expect((await j("GET", "/api/usage/summary?range=7d&tzOffsetMin=abc")).status).toBe(400);
      expect((await j("GET", "/api/usage/summary?range=7d&tzOffsetMin=9999")).status).toBe(400);
      expect((await j("GET", "/api/usage/summary?range=7d&source=invalid")).status).toBe(400);
    } finally {
      db2.close();
      await j("DELETE", `/api/threads/${t.id}`);
    }
  }, 20_000);

  it("PATCH /api/threads/:id round-trips pinnedAt/archivedAt/lastReadAt/notificationLevel", async () => {
    const t = (await j("POST", "/api/threads", { projectId, profileId, title: "PatchFlags" })).json;
    // Fresh threads default to read, unpinned, active, inherit.
    expect(t.pinnedAt).toBeNull();
    expect(t.archivedAt).toBeNull();
    expect(t.lastReadAt).toBeGreaterThan(0);
    expect(t.notificationLevel).toBe("inherit");

    const pinned = await j("PATCH", `/api/threads/${t.id}`, { pinnedAt: 1111 });
    expect(pinned.json.pinnedAt).toBe(1111);
    const archived = await j("PATCH", `/api/threads/${t.id}`, { archivedAt: 2222 });
    expect(archived.json.archivedAt).toBe(2222);
    const unread = await j("PATCH", `/api/threads/${t.id}`, { lastReadAt: 0 });
    expect(unread.json.lastReadAt).toBe(0);
    const muted = await j("PATCH", `/api/threads/${t.id}`, { notificationLevel: "muted" });
    expect(muted.json.notificationLevel).toBe("muted");
    const all = await j("GET", `/api/threads/${t.id}`);
    expect(all.json).toMatchObject({ pinnedAt: 1111, archivedAt: 2222, lastReadAt: 0, notificationLevel: "muted" });

    // Unpin / unarchive via null.
    const cleared = await j("PATCH", `/api/threads/${t.id}`, { pinnedAt: null, archivedAt: null, notificationLevel: "inherit" });
    expect(cleared.json).toMatchObject({ pinnedAt: null, archivedAt: null, notificationLevel: "inherit" });

    expect((await j("PATCH", `/api/threads/${t.id}`, { notificationLevel: "loud" })).status).toBe(400);
    expect((await j("PATCH", "/api/threads/missing-id", { pinnedAt: 1 })).status).toBe(404);
  });

  it("read/unread & metadata PATCHes preserve updatedAt, clamp clock skew, and never reorder GET /api/threads", async () => {
    const p = (await j("POST", "/api/projects", { name: "NavOrder", rootPath: join(dir, "nav-order") })).json;
    const isUnread = (t: { updatedAt: number; lastReadAt?: number | null }) =>
      (t.lastReadAt ?? 0) === 0 || t.updatedAt > (t.lastReadAt ?? 0);

    const a = (await j("POST", "/api/threads", { projectId: p.id, profileId, title: "Thread A" })).json;
    await new Promise((r) => setTimeout(r, 5));
    const b = (await j("POST", "/api/threads", { projectId: p.id, profileId, title: "Thread B" })).json;
    await new Promise((r) => setTimeout(r, 5));
    const c = (await j("POST", "/api/threads", { projectId: p.id, profileId, title: "Thread C" })).json;

    const listIds = async () => ((await j("GET", `/api/threads?projectId=${p.id}`)).json as Array<{ id: string }>).map((t) => t.id);
    expect(await listIds()).toEqual([c.id, b.id, a.id]);

    // Simulate background activity on A: running -> idle bumps A to the top and marks it unread.
    await new Promise((r) => setTimeout(r, 15));
    const aRun = await j("PATCH", `/api/threads/${a.id}`, { status: "running" });
    expect(aRun.status).toBe(200);
    const aDone = await j("PATCH", `/api/threads/${a.id}`, { status: "idle" });
    expect(aDone.status).toBe(200);
    expect(aDone.json.updatedAt).toBeGreaterThan(c.updatedAt);
    expect(isUnread(aDone.json)).toBe(true);
    const activeOrder = [a.id, c.id, b.id];
    expect(await listIds()).toEqual(activeOrder);

    // Wait so server Date.now() is strictly ahead of aDone.json.updatedAt.
    await new Promise((r) => setTimeout(r, 15));

    // Read thread B with a slow client clock (5s behind B.updatedAt).
    const bRead = await j("PATCH", `/api/threads/${b.id}`, { lastReadAt: b.updatedAt - 5000 });
    expect(bRead.status).toBe(200);
    expect(bRead.json.updatedAt).toBe(b.updatedAt);
    expect(bRead.json.lastReadAt).toBeGreaterThanOrEqual(b.updatedAt);
    expect(isUnread(bRead.json)).toBe(false);
    expect(await listIds()).toEqual(activeOrder);

    // Mark B unread over HTTP: updatedAt and order remain unchanged.
    const bUnread = await j("PATCH", `/api/threads/${b.id}`, { lastReadAt: 0 });
    expect(bUnread.status).toBe(200);
    expect(bUnread.json.updatedAt).toBe(b.updatedAt);
    expect(isUnread(bUnread.json)).toBe(true);
    expect(await listIds()).toEqual(activeOrder);

    // Metadata mutations (notificationLevel, pinnedAt/null, archivedAt/null) preserve updatedAt & unpinned order.
    const bMuted = await j("PATCH", `/api/threads/${b.id}`, { notificationLevel: "muted" });
    expect(bMuted.json.updatedAt).toBe(b.updatedAt);
    expect(await listIds()).toEqual(activeOrder);

    const bPinned = await j("PATCH", `/api/threads/${b.id}`, { pinnedAt: Date.now() });
    expect(bPinned.json.updatedAt).toBe(b.updatedAt);
    expect(await listIds()).toEqual([b.id, a.id, c.id]);

    const bUnpinned = await j("PATCH", `/api/threads/${b.id}`, { pinnedAt: null });
    expect(bUnpinned.json.updatedAt).toBe(b.updatedAt);
    expect(await listIds()).toEqual(activeOrder);

    const bArchived = await j("PATCH", `/api/threads/${b.id}`, { archivedAt: Date.now() });
    expect(bArchived.json.updatedAt).toBe(b.updatedAt);
    const bUnarchived = await j("PATCH", `/api/threads/${b.id}`, { archivedAt: null });
    expect(bUnarchived.json.updatedAt).toBe(b.updatedAt);
    expect(await listIds()).toEqual(activeOrder);

    // Multi-click idempotency: reading A five times keeps updatedAt and order identical.
    for (let i = 0; i < 5; i++) {
      const readRes = await j("PATCH", `/api/threads/${a.id}`, { lastReadAt: aDone.json.updatedAt });
      expect(readRes.status).toBe(200);
      expect(readRes.json.updatedAt).toBe(aDone.json.updatedAt);
      expect(isUnread(readRes.json)).toBe(false);
      expect(await listIds()).toEqual(activeOrder);
    }

    // Reload persistence: fresh GET /api/threads keeps A read and order intact.
    const reloaded = (await j("GET", `/api/threads?projectId=${p.id}`)).json as Array<any>;
    expect(reloaded.map((t) => t.id)).toEqual(activeOrder);
    expect(isUnread(reloaded.find((t) => t.id === a.id))).toBe(false);
    expect(isUnread(reloaded.find((t) => t.id === b.id))).toBe(true);
  });

  it("PATCH /api/projects/:id renames, moves rootPath, and guards 404/409/400", async () => {
    const a = (await j("POST", "/api/projects", { name: "PatchA", rootPath: join(dir, "patchA") })).json;
    const b = (await j("POST", "/api/projects", { name: "PatchB", rootPath: join(dir, "patchB") })).json;

    const renamed = await j("PATCH", `/api/projects/${a.id}`, { name: "PatchA Renamed" });
    expect(renamed.status).toBe(200);
    expect(renamed.json.name).toBe("PatchA Renamed");
    expect(renamed.json.rootPath).toBe(join(dir, "patchA"));

    const moved = await j("PATCH", `/api/projects/${a.id}`, { rootPath: join(dir, "patchA-moved") });
    expect(moved.status).toBe(200);
    expect(moved.json.rootPath).toBe(join(dir, "patchA-moved"));

    const dup = await j("PATCH", `/api/projects/${a.id}`, { rootPath: join(dir, "patchB") });
    expect(dup.status).toBe(409);

    expect((await j("PATCH", "/api/projects/missing-id", { name: "X" })).status).toBe(404);
    expect((await j("PATCH", `/api/projects/${a.id}`, {})).status).toBe(400);
    expect((await j("PATCH", `/api/projects/${a.id}`, { name: "" })).status).toBe(400);
    expect(b.name).toBe("PatchB");
  });

  it("GET /api/fs/list returns directories only with hidden toggle and clean errors", async () => {
    const browse = join(dir, "browse");
    mkdirSync(join(browse, "sub-dir"), { recursive: true });
    mkdirSync(join(browse, ".secret-dir"), { recursive: true });
    mkdirSync(join(browse, "git-proj", ".git"), { recursive: true });
    writeFileSync(join(browse, "file.txt"), "x");

    const list = await j("GET", `/api/fs/list?path=${encodeURIComponent(browse)}`);
    expect(list.status).toBe(200);
    expect(list.json.path).toBe(browse);
    expect(list.json.parentPath).toBe(dir);
    expect(list.json.quickRoots.length).toBeGreaterThan(0);
    const names = list.json.entries.map((e: any) => e.name);
    expect(names).toContain("sub-dir");
    expect(names).not.toContain("file.txt");
    expect(names).not.toContain(".secret-dir");
    expect(list.json.entries.find((e: any) => e.name === "git-proj").isGitRepo).toBe(true);
    expect(list.json.entries.find((e: any) => e.name === "sub-dir").isGitRepo).toBe(false);

    const withHidden = await j("GET", `/api/fs/list?path=${encodeURIComponent(browse)}&showHidden=1`);
    expect(withHidden.json.entries.map((e: any) => e.name)).toContain(".secret-dir");

    expect((await j("GET", `/api/fs/list?path=${encodeURIComponent(join(browse, "missing"))}`)).status).toBe(404);
    expect((await j("GET", `/api/fs/list?path=${encodeURIComponent(join(browse, "file.txt"))}`)).status).toBe(400);
    expect((await j("GET", `/api/fs/list?path=${encodeURIComponent(browse + "\0x")}`)).status).toBe(400);
    const home = await j("GET", "/api/fs/list");
    expect(home.status).toBe(200);
    expect(home.json.entries.every((e: any) => typeof e.path === "string")).toBe(true);
  });

  it("POST /api/fs/mkdir creates folders and rejects unsafe input", async () => {
    const parent = join(dir, "mkdir-parent");
    mkdirSync(parent, { recursive: true });

    const ok = await j("POST", "/api/fs/mkdir", { parentPath: parent, name: "fresh-folder" });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ name: "fresh-folder", path: join(parent, "fresh-folder"), isGitRepo: false, isHidden: false });
    expect(existsSync(join(parent, "fresh-folder"))).toBe(true);

    expect((await j("POST", "/api/fs/mkdir", { parentPath: parent, name: "fresh-folder" })).status).toBe(409);
    expect((await j("POST", "/api/fs/mkdir", { parentPath: join(parent, "missing"), name: "x" })).status).toBe(404);
    for (const name of ["", ".", "..", "a/b", "a\\b", "nul\0byte"]) {
      expect((await j("POST", "/api/fs/mkdir", { parentPath: parent, name })).status).toBe(400);
    }
    expect((await j("POST", "/api/fs/mkdir", { parentPath: "" })).status).toBe(400);
    expect((await j("POST", "/api/fs/mkdir", {})).status).toBe(400);
  });

  it("DELETE /api/projects/:id closes only that project's sessions", async () => {
    const pA = (await j("POST", "/api/projects", { name: "A", rootPath: join(dir, "projA") })).json;
    const pB = (await j("POST", "/api/projects", { name: "B", rootPath: join(dir, "projB") })).json;
    const tA = (await j("POST", "/api/threads", { projectId: pA.id, profileId, title: "TA" })).json;
    const tB = (await j("POST", "/api/threads", { projectId: pB.id, profileId, title: "TB" })).json;
    await built.sessionManager.getOrCreate(tA.id);
    const liveB = await built.sessionManager.getOrCreate(tB.id);
    expect((await j("DELETE", `/api/projects/${pA.id}`)).status).toBe(204);
    expect(await built.sessionManager.getOrCreate(tB.id)).toBe(liveB);
    expect(await j("GET", `/api/threads/${tA.id}`)).toMatchObject({ status: 404 });
    expect((await j("GET", `/api/threads/${tB.id}`)).status).toBe(200);
  });

  it("login_subscribe delivers each login event exactly once to multiple WS clients", async () => {
    const login = await j("POST", `/api/profiles/${profileId}/login`, { noBrowser: true });
    expect(login.status).toBe(201);
    const loginId = login.json.loginId;

    const connect = async () => {
      const ws = new WebSocket(base.replace("http", "ws") + "/ws");
      const events: any[] = [];
      ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "login_event") events.push(m.event);
      });
      await new Promise<void>((res) => ws.on("open", () => res()));
      ws.send(JSON.stringify({ type: "login_subscribe", loginId }));
      return { ws, events };
    };
    const c1 = await connect();
    const c2 = await connect();
    await waitFor(() => c1.events.some((e) => e.type === "exit") && c2.events.some((e) => e.type === "exit"));
    expect(c1.events.filter((e) => e.type === "url")).toHaveLength(1);
    expect(c2.events.filter((e) => e.type === "url")).toHaveLength(1);
    expect(c1.events.filter((e) => e.type === "exit")).toHaveLength(1);
    expect(c2.events.filter((e) => e.type === "exit")).toHaveLength(1);
    c1.ws.close();
    c2.ws.close();
  });

  it("permission endpoint warms secretCache before opening session", async () => {
    // Build a fresh app instance with an un-warmed secretCache and spy on openSession.
    const d2 = mkdtempSync(join(tmpdir(), "nc-perm-"));
    const db2 = openDb(join(d2, "app.db"));
    const ss2 = await createSecretStore({ backend: "encrypted-file", homeDir: d2 });
    let capturedSecrets: Record<string, string> | null = null;
    const spyBridge: any = {
      harnessId: "mock",
      displayName: "Mock Spy",
      authMethods: () => [{ id: "api_key", label: "Key", kind: "api_key" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => ({ authenticated: true, models: [], quota: null }),
      openSession: async (opts: any) => {
        capturedSecrets = opts.resolvedSecrets;
        return {
          sessionId: "s1",
          sendMessage: async () => {},
          respondPermission: async () => {},
          cancel: async () => {},
          close: async () => {},
          onEvent: () => () => {},
        };
      },
    };
    const app2 = await buildApp({ repos: createRepositories(db2), secretStore: ss2, bridges: { mock: spyBridge }, noodlecupHome: d2, allowMock: true });
    await app2.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app2.app.server.address() as any;
    const base2 = `http://127.0.0.1:${addr.port}`;
    try {
      const repos2 = createRepositories(db2);
      const proj = repos2.projects.create({ name: "P", rootPath: join(d2, "p") });
      const prof = repos2.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", envVarName: "MOCK_API_KEY", credentialDir: d2 });
      await ss2.set(prof.secretRef!, "warm-me-secret");
      const thr = repos2.threads.create({ projectId: proj.id, profileId: prof.id });
      const res = await fetch(`${base2}/api/threads/${thr.id}/permissions/req-1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow" }),
      });
      expect(res.status).toBe(200);
      expect(capturedSecrets).toEqual({ MOCK_API_KEY: "warm-me-secret" });
    } finally {
      await app2.close();
      db2.close();
      rmSync(d2, { recursive: true, force: true });
    }
  });

  it("coalesces streaming thinking chunks and preserves order around tools/deltas", async () => {
    const d3 = mkdtempSync(join(tmpdir(), "nc-think-"));
    const db3 = openDb(join(d3, "app.db"));
    const ss3 = await createSecretStore({ backend: "encrypted-file", homeDir: d3 });
    let emitFn: ((e: any) => void) | null = null;
    const fakeBridge: any = {
      harnessId: "mock",
      displayName: "Think Spy",
      authMethods: () => [{ id: "api_key", label: "Key", kind: "api_key" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => ({ authenticated: true, models: [], quota: null }),
      openSession: async () => ({
        sessionId: "s-think",
        sendMessage: async () => {
          emitFn?.({ type: "thinking", text: "First " });
          emitFn?.({ type: "thinking", text: "thought." });
          emitFn?.({ type: "tool_call", toolCallId: "tc1", name: "read", input: { path: "a.ts" } });
          emitFn?.({ type: "thinking", text: "Second " });
          emitFn?.({ type: "thinking", text: "thought." });
          emitFn?.({ type: "assistant_delta", text: "Final answer" });
        },
        respondPermission: async () => {},
        cancel: async () => {},
        close: async () => {},
        onEvent: (fn: (e: any) => void) => { emitFn = fn; return () => { emitFn = null; }; },
      }),
    };
    const app3 = await buildApp({ repos: createRepositories(db3), secretStore: ss3, bridges: { mock: fakeBridge }, noodlecupHome: d3, allowMock: true });
    try {
      const repos3 = createRepositories(db3);
      const proj = repos3.projects.create({ name: "P", rootPath: join(d3, "p") });
      const prof = repos3.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: d3 });
      const thr = repos3.threads.create({ projectId: proj.id, profileId: prof.id });
      await app3.sessionManager.sendMessage(thr.id, "go");
      await sleep(100);
      const events = repos3.threadEvents.listAfterSeq(thr.id, 0);
      expect(events.map((e) => e.type)).toEqual(["user_message", "thinking", "tool_call", "thinking", "assistant_delta"]);
      expect(JSON.parse(events[1]!.payloadJson).text).toBe("First thought.");
      expect(JSON.parse(events[3]!.payloadJson).text).toBe("Second thought.");
    } finally {
      await app3.close();
      db3.close();
      rmSync(d3, { recursive: true, force: true });
    }
  });

  it("reopens idle sessions when thread model/effort/profile/permissionMode changes", async () => {
    const d = mkdtempSync(join(tmpdir(), "nc-reopen-"));
    const db = openDb(join(d, "app.db"));
    const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
    const openCalls: any[] = [];
    const closedIds: string[] = [];
    const spyBridge: any = {
      harnessId: "mock",
      displayName: "Reopen Spy",
      authMethods: () => [{ id: "api_key", label: "Key", kind: "api_key" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => ({ authenticated: true, models: [], quota: null }),
      openSession: async (opts: any) => {
        openCalls.push(opts);
        const sessionId = `spy-${openCalls.length}`;
        return {
          sessionId,
          sendMessage: async () => {},
          respondPermission: async () => {},
          cancel: async () => {},
          close: async () => { closedIds.push(sessionId); },
          onEvent: () => () => {},
        };
      },
    };
    const app = await buildApp({ repos: createRepositories(db), secretStore: ss, bridges: { mock: spyBridge }, noodlecupHome: d, allowMock: true });
    try {
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: "P", rootPath: join(d, "p") });
      const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", envVarName: "MOCK_API_KEY", credentialDir: d });
      const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id, model: "model-a", effort: "low" });

      const first = await app.sessionManager.getOrCreate(thr.id);
      expect(openCalls).toHaveLength(1);
      expect(openCalls[0]).toMatchObject({ model: "model-a", effort: "low", permissionMode: "prompt" });

      // Unchanged configuration reuses the cached session verbatim.
      expect(await app.sessionManager.getOrCreate(thr.id)).toBe(first);
      expect(openCalls).toHaveLength(1);

      // Effort change on an idle thread: clean close + reopen with the new
      // effort, resuming the same harness session (profile unchanged).
      repos.threads.patch(thr.id, { effort: "high" });
      const second = await app.sessionManager.getOrCreate(thr.id);
      expect(second).not.toBe(first);
      expect(openCalls).toHaveLength(2);
      expect(openCalls[1]).toMatchObject({ model: "model-a", effort: "high", resumeSessionId: "spy-1" });
      expect(closedIds).toContain("spy-1");

      // Model change reopens again, carrying the new effort and resume id.
      repos.threads.patch(thr.id, { model: "model-b" });
      const third = await app.sessionManager.getOrCreate(thr.id);
      expect(third).not.toBe(second);
      expect(openCalls).toHaveLength(3);
      expect(openCalls[2]).toMatchObject({ model: "model-b", effort: "high", resumeSessionId: "spy-2" });

      // Profile switch reopens WITHOUT resuming the old profile's session.
      const prof2 = repos.profiles.create({ harnessId: "mock", name: "m2", authMethod: "api_key", envVarName: "MOCK_API_KEY", credentialDir: d });
      repos.threads.patch(thr.id, { profileId: prof2.id });
      const fourth = await app.sessionManager.getOrCreate(thr.id);
      expect(openCalls).toHaveLength(4);
      expect(openCalls[3]).toMatchObject({ model: "model-b", effort: "high" });
      expect(openCalls[3].resumeSessionId).toBeUndefined();
      expect(fourth.profileId).toBe(prof2.id);

      // Permission mode change also forces a reopen.
      repos.threads.patch(thr.id, { permissionMode: "auto" });
      await app.sessionManager.getOrCreate(thr.id);
      expect(openCalls).toHaveLength(5);
      expect(openCalls[4]).toMatchObject({ permissionMode: "auto" });
    } finally {
      await app.close();
      db.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("DELETE /api/profiles/:id returns 409 preserving secret until ?cascade=true", async () => {
    const proj = (await j("POST", "/api/projects", { name: "DelProj", rootPath: join(dir, "delproj") })).json;
    const prof = (await j("POST", "/api/profiles", { harnessId: "mock", name: "del-me", authMethod: "api_key", envVarName: "MOCK_API_KEY" })).json;
    await j("POST", `/api/profiles/${prof.id}/secret`, { secret: "keep-until-cascade" });
    const thr = (await j("POST", "/api/threads", { projectId: proj.id, profileId: prof.id, title: "Owned" })).json;

    const blocked = await j("DELETE", `/api/profiles/${prof.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.json.threadCount).toBe(1);
    expect(await built.secretStore.get(prof.secretRef)).toBe("keep-until-cascade");
    expect((await j("GET", `/api/threads/${thr.id}`)).status).toBe(200);

    const removed = await j("DELETE", `/api/profiles/${prof.id}?cascade=true`);
    expect(removed.status).toBe(204);
    expect(await built.secretStore.get(prof.secretRef)).toBeNull();
    expect((await j("GET", `/api/threads/${thr.id}`)).status).toBe(404);
  });

  it("DELETE /api/profiles/:id?reassignTo=<target> preserves threads & history while removing old profile/secret", async () => {
    const proj = (await j("POST", "/api/projects", { name: "ReassignProj", rootPath: join(dir, "reassignproj") })).json;
    const oldProf = (await j("POST", "/api/profiles", { harnessId: "mock", name: "old-acct", authMethod: "api_key", envVarName: "MOCK_API_KEY" })).json;
    const newProf = (await j("POST", "/api/profiles", { harnessId: "mock", name: "new-acct", authMethod: "api_key", envVarName: "MOCK_API_KEY" })).json;
    await j("POST", `/api/profiles/${oldProf.id}/secret`, { secret: "old-secret" });
    await j("POST", `/api/profiles/${oldProf.id}/discover`, {});
    const thr = (await j("POST", "/api/threads", { projectId: proj.id, profileId: oldProf.id, title: "Keep Me" })).json;
    const sent = await j("POST", `/api/threads/${thr.id}/messages`, { text: "preserve history" });
    expect(sent.status).toBe(202);
    await waitFor(async () => {
      const evs = (await j("GET", `/api/threads/${thr.id}/events`)).json;
      return Array.isArray(evs) && evs.some((e: { type: string }) => e.type === "assistant_message" || e.type === "assistant_delta" || e.type === "error");
    }, 3000);

    expect((await j("DELETE", `/api/profiles/${oldProf.id}?reassignTo=${oldProf.id}`)).status).toBe(400);
    expect((await j("DELETE", `/api/profiles/${oldProf.id}?cascade=true&reassignTo=${newProf.id}`)).status).toBe(400);
    expect((await j("DELETE", `/api/profiles/${oldProf.id}?reassignTo=missing-id`)).status).toBe(404);

    const moved = await j("DELETE", `/api/profiles/${oldProf.id}?reassignTo=${newProf.id}`);
    expect(moved.status).toBe(204);
    expect(await built.secretStore.get(oldProf.secretRef)).toBeNull();
    const allProfs = (await j("GET", "/api/profiles")).json;
    expect(allProfs.some((p: { id: string }) => p.id === oldProf.id)).toBe(false);

    const keptThread = (await j("GET", `/api/threads/${thr.id}`)).json;
    expect(keptThread.profileId).toBe(newProf.id);
    expect(keptThread.harnessSessionId).toBeNull();
    const evs = (await j("GET", `/api/threads/${thr.id}/events`)).json;
    expect(evs.some((e: { payloadJson: string }) => e.payloadJson.includes("preserve history"))).toBe(true);
  });

  it("GET /api/threads/:id/context, compact, reset-context with the mock bridge", async () => {
    const t = await j("POST", "/api/threads", { projectId, profileId, title: "Ctx" });
    expect(t.status).toBe(201);
    const tid = t.json.id;

    // Context before any session: no session row, no events, unknown model
    // ("mock-1" has no known window): nothing to report, nothing estimated.
    const before = await j("GET", `/api/threads/${tid}/context`);
    expect(before.status).toBe(200);
    expect(before.json.profileId).toBe(profileId);
    expect(before.json.capabilities.manualCompaction).toBe(true);
    expect(before.json.harnessSessionId).toBeNull();
    expect(before.json.usedTokens).toBeNull();
    expect(before.json.limitTokens).toBeNull();
    expect(before.json.usedPct).toBeNull();
    expect(before.json.estimated).toBe(false);

    // One turn: mock emits context_usage, persisted onto thread_sessions only.
    // (Mid-turn the endpoint already serves an event estimate, so wait for
    // the harness-reported snapshot: estimated flips back to false.)
    const send = await j("POST", `/api/threads/${tid}/messages`, { text: "fill context" });
    expect(send.status).toBe(202);
    await waitFor(async () => {
      const c = (await j("GET", `/api/threads/${tid}/context`)).json;
      return c.usedTokens !== null && c.estimated === false;
    });
    const ctx = await j("GET", `/api/threads/${tid}/context`);
    expect(ctx.json.harnessSessionId).toBe("mock-session");
    expect(ctx.json.usedTokens).toBeGreaterThan(0);
    expect(ctx.json.limitTokens).toBeGreaterThan(0);
    expect(ctx.json.usedPct).toBeGreaterThanOrEqual(0);
    // Harness-reported usage is never flagged as estimated.
    expect(ctx.json.estimated).toBe(false);

    // context_usage never spams thread_events.
    const events = await j("GET", `/api/threads/${tid}/events?afterSeq=0`);
    expect(events.json.filter((e: any) => e.type === "context_usage")).toHaveLength(0);

    // Compact: lifecycle events + lastCompactedAt + usedPct drops.
    const usedBefore = ctx.json.usedPct;
    const compact = await j("POST", `/api/threads/${tid}/compact`, {});
    expect(compact.status).toBe(200);
    await waitFor(async () => (await j("GET", `/api/threads/${tid}/context`)).json.lastCompactedAt !== null);
    const ctx2 = await j("GET", `/api/threads/${tid}/context`);
    expect(ctx2.json.lastCompactedAt).toBeTypeOf("number");
    expect(ctx2.json.usedPct).toBeLessThan(usedBefore);
    const events2 = await j("GET", `/api/threads/${tid}/events?afterSeq=0`);
    const compactions = events2.json.filter((e: any) => e.type === "compaction").map((e: any) => JSON.parse(e.payloadJson).status);
    expect(compactions).toEqual(["started", "completed"]);

    // Reset context: thread_sessions row cleared, thread_events preserved.
    // Without a harness usage row the endpoint falls back to an honest
    // estimate over the preserved events; "mock-1" has no known window, so
    // limit/pct stay null rather than being fabricated.
    const reset = await j("POST", `/api/threads/${tid}/reset-context`, { withHandoff: false });
    expect(reset.status).toBe(200);
    const ctx3 = await j("GET", `/api/threads/${tid}/context`);
    expect(ctx3.json.harnessSessionId).toBeNull();
    expect(ctx3.json.estimated).toBe(true);
    expect(ctx3.json.usedTokens).toBeGreaterThan(0);
    expect(ctx3.json.limitTokens).toBeNull();
    expect(ctx3.json.usedPct).toBeNull();
    const events3 = await j("GET", `/api/threads/${tid}/events?afterSeq=0`);
    expect(events3.json.some((e: any) => e.type === "user_message")).toBe(true);
    expect(events3.json.some((e: any) => e.type === "compaction")).toBe(true);

    // 404s
    expect((await j("GET", `/api/threads/nope/context`)).status).toBe(404);
    expect((await j("POST", `/api/threads/nope/compact`, {})).status).toBe(404);
    expect((await j("POST", `/api/threads/nope/reset-context`, {})).status).toBe(404);
  });

  it("GET /api/threads/:id/context estimates from events when the harness never emits context_usage", async () => {
    // Thread with a known model window whose turn ends via a denied
    // permission: the mock ends the turn before ever emitting context_usage,
    // so the endpoint must fall back to the model window + event estimate
    // and flag the result as estimated.
    const longText = "lorem ipsum dolor sit amet ".repeat(400) + "[permission]";
    const t = await j("POST", "/api/threads", { projectId, profileId, title: "EstCtx", model: "claude-sonnet-4-5" });
    expect(t.status).toBe(201);
    const tid = t.json.id;

    const send = await j("POST", `/api/threads/${tid}/messages`, { text: longText });
    expect(send.status).toBe(202);
    await waitFor(async () => {
      const evs = await j("GET", `/api/threads/${tid}/events?afterSeq=0`);
      return evs.json.some((e: any) => e.type === "permission_request");
    });
    const deny = await j("POST", `/api/threads/${tid}/permissions/mock-perm-1`, { decision: "deny" });
    expect(deny.status).toBe(200);
    await waitFor(async () => (await j("GET", `/api/threads/${tid}`)).json.status === "idle");

    const ctx = await j("GET", `/api/threads/${tid}/context`);
    expect(ctx.status).toBe(200);
    expect(ctx.json.limitTokens).toBe(200_000); // claude- window from the thread model
    expect(ctx.json.usedTokens).toBeGreaterThan(0); // estimated from thread events
    expect(ctx.json.estimated).toBe(true);
    // usedPct stays consistent with the reported used/limit pair.
    expect(ctx.json.usedPct).toBe(
      Math.min(100, Math.round((ctx.json.usedTokens / ctx.json.limitTokens) * 1000) / 10),
    );
    expect(ctx.json.usedPct).toBeGreaterThan(0);
  });

  it("compact returns 409 while the thread is running", async () => {
    const t = await j("POST", "/api/threads", { projectId, profileId, title: "Busy" });
    const tid = t.json.id;
    const sendP = j("POST", `/api/threads/${tid}/messages`, { text: "count:40" });
    await waitFor(async () => (await j("GET", `/api/threads/${tid}`)).json.status === "running");
    const compact = await j("POST", `/api/threads/${tid}/compact`, {});
    expect(compact.status).toBe(409);
    await sendP;
    await waitFor(async () => (await j("GET", `/api/threads/${tid}`)).json.status !== "running");
  });

  it("never leaks a session ID across harness profiles on one thread", async () => {
    // Profile A (mock) runs a turn; then the thread switches to profile B
    // (a second mock profile standing in for a different harness).
    const profB = await j("POST", "/api/profiles", { harnessId: "mock", name: "mock-2", authMethod: "api_key", envVarName: "MOCK_API_KEY" });
    expect(profB.status).toBe(201);
    const profBId = profB.json.id;
    expect((await j("POST", `/api/profiles/${profBId}/secret`, { secret: "mock-key-2" })).status).toBe(200);
    const discB = await j("POST", `/api/profiles/${profBId}/discover`, {});
    expect(discB.status).toBe(200);
    expect(discB.json.authenticated).toBe(true);
    const t = await j("POST", "/api/threads", { projectId, profileId, title: "Switch" });
    const tid = t.json.id;

    const send = await j("POST", `/api/threads/${tid}/messages`, { text: "hello" });
    expect(send.status).toBe(202);
    await waitFor(async () => (await j("GET", `/api/threads/${tid}/context`)).json.harnessSessionId !== null);
    const ctxA = await j("GET", `/api/threads/${tid}/context`);
    expect(ctxA.json.profileId).toBe(profileId);

    // Switch profile mid-thread.
    const patched = await j("PATCH", `/api/threads/${tid}`, { profileId: profBId });
    expect(patched.status).toBe(200);
    // Close the live session so the new profile gets a fresh one.
    await built.sessionManager.close(tid);

    const ctxB = await j("GET", `/api/threads/${tid}/context`);
    expect(ctxB.json.profileId).toBe(profBId);
    // No session row for profile B yet: the context endpoint must not report
    // profile A's session ID.
    expect(ctxB.json.harnessSessionId).toBeNull();

    // The next message on profile B carries a bounded handoff summary (the
    // thread has history and profile B has no session row).
    const send2 = await j("POST", `/api/threads/${tid}/messages`, { text: "continue elsewhere" });
    expect(send2.status).toBe(202);
    await waitFor(async () => (await j("GET", `/api/threads/${tid}/context`)).json.harnessSessionId !== null);
    const events = await j("GET", `/api/threads/${tid}/events?afterSeq=0`);
    const handoffs = events.json.filter((e: any) => e.type === "handoff");
    expect(handoffs).toHaveLength(1);
    expect(JSON.parse(handoffs[0]!.payloadJson).profileName).toBe("mock-2");
  });

  it("maps antigravity eligibility errors to status error and auth failures to needs_auth", async () => {
    const d4 = mkdtempSync(join(tmpdir(), "nc-elig-"));
    const db4 = openDb(join(d4, "app.db"));
    const ss4 = await createSecretStore({ backend: "encrypted-file", homeDir: d4 });
    const repos4 = createRepositories(db4);
    let discovery: any = {
      authenticated: true,
      accountLabel: "uae@example.com",
      models: [],
      quota: null,
      error: "Error: Eligibility check failed: Your current account is not eligible for Antigravity.",
    };
    let openError = "Antigravity profile \"UAE\" is not authenticated: session/new failed: Authentication required";
    const spyBridge: any = {
      harnessId: "antigravity",
      displayName: "Antigravity",
      authMethods: () => [{ id: "oauth_cli", label: "OAuth", kind: "oauth_cli" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => discovery,
      openSession: async () => { throw new Error(openError); },
    };
    const app4 = await buildApp({ repos: repos4, secretStore: ss4, bridges: { antigravity: spyBridge }, noodlecupHome: d4 });
    await app4.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app4.app.server.address() as any;
    const base4 = `http://127.0.0.1:${addr.port}`;
    const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
      const res = await fetch(base4 + path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    try {
      const prof = repos4.profiles.create({ harnessId: "antigravity", name: "UAE", authMethod: "oauth_cli", credentialDir: join(d4, "uae") });
      const proj = repos4.projects.create({ name: "P", rootPath: join(d4, "proj") });
      const thr = repos4.threads.create({ projectId: proj.id, profileId: prof.id });

      const d1 = await call("POST", `/api/profiles/${prof.id}/discover`, {});
      expect(d1.status).toBe(200);
      expect(d1.json.error).toContain("Eligibility check failed");
      expect(repos4.profiles.get(prof.id)).toMatchObject({ status: "error", accountLabel: "uae@example.com" });

      // Signed in but ineligible: session launch fails, profile stays error.
      const send = await call("POST", `/api/threads/${thr.id}/messages`, { text: "hi" });
      expect(send.status).toBe(409);
      expect(repos4.profiles.get(prof.id)?.status).toBe("error");
      expect(repos4.threads.get(thr.id)?.status).toBe("error");

      // Signed-out discovery clears labels and marks needs_auth.
      discovery = { authenticated: false, models: [], quota: null, error: "Error: not signed in; run 'agy login' to sign in" };
      const d2 = await call("POST", `/api/profiles/${prof.id}/discover`, {});
      expect(d2.json.authenticated).toBe(false);
      expect(repos4.profiles.get(prof.id)).toMatchObject({ status: "needs_auth", accountLabel: null, planLabel: null });

      // Usable discovery marks ready.
      discovery = { authenticated: true, accountLabel: "782@example.com", models: [{ id: "m1", label: "M1" }], quota: null };
      await call("POST", `/api/profiles/${prof.id}/discover`, {});
      expect(repos4.profiles.get(prof.id)).toMatchObject({ status: "ready", accountLabel: "782@example.com" });

      // Token expiry/revocation while launching a ready session maps to needs_auth.
      openError = "Antigravity profile \"UAE\" is not authenticated: session/new failed: Authentication required";
      const thr2 = repos4.threads.create({ projectId: proj.id, profileId: prof.id });
      const send2 = await call("POST", `/api/threads/${thr2.id}/messages`, { text: "hi" });
      expect(send2.status).toBe(409);
      expect(repos4.profiles.get(prof.id)?.status).toBe("needs_auth");
      expect(repos4.profiles.get(prof.id)?.accountLabel).toBeNull();
    } finally {
      await app4.close();
      db4.close();
      rmSync(d4, { recursive: true, force: true });
    }
  });

  it("projectless threads: creation via API and isolated scratch cwd", async () => {
    const explicit = await j("POST", "/api/threads", { projectId: null, profileId, title: "Scratch" });
    expect(explicit.status).toBe(201);
    expect(explicit.json.projectId).toBeNull();
    expect(explicit.json.branchName).toBeNull();

    const omitted = await j("POST", "/api/threads", { profileId });
    expect(omitted.status).toBe(201);
    expect(omitted.json.projectId).toBeNull();

    const all = await j("GET", "/api/threads");
    expect(all.json.map((x: any) => x.id)).toContain(explicit.json.id);

    // Unknown project ids still rejected; only null/omitted means projectless.
    expect((await j("POST", "/api/threads", { projectId: "missing", profileId })).status).toBe(400);

    // Projectless sessions launch inside <noodlecupHome>/scratch/<threadId>.
    const d = mkdtempSync(join(tmpdir(), "nc-scratch-"));
    const dbS = openDb(join(d, "app.db"));
    const ssS = await createSecretStore({ backend: "encrypted-file", homeDir: d });
    let capturedCwd: string | null = null;
    const spyBridge: any = {
      harnessId: "mock",
      displayName: "Scratch Spy",
      authMethods: () => [{ id: "api_key", label: "Key", kind: "api_key" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => ({ authenticated: true, models: [], quota: null }),
      openSession: async (opts: any) => {
        capturedCwd = opts.cwd;
        return {
          sessionId: "s-scratch",
          sendMessage: async () => {},
          respondPermission: async () => {},
          cancel: async () => {},
          close: async () => {},
          onEvent: () => () => {},
        };
      },
    };
    const appS = await buildApp({ repos: createRepositories(dbS), secretStore: ssS, bridges: { mock: spyBridge }, noodlecupHome: d, allowMock: true });
    try {
      const reposS = createRepositories(dbS);
      const prof = reposS.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", envVarName: "MOCK_API_KEY", credentialDir: d });
      const thr = reposS.threads.create({ projectId: null, profileId: prof.id });
      await appS.sessionManager.getOrCreate(thr.id);
      const scratch = join(d, "scratch", thr.id);
      expect(capturedCwd).toBe(scratch);
      expect(existsSync(scratch)).toBe(true);
    } finally {
      await appS.close();
      dbS.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("GET /api/projects/:id/git/branches reflects git and non-git roots", async () => {
    const repo = join(dir, "gitrepo");
    mkdirSync(repo, { recursive: true });
    const g = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    g("init", "-b", "main");
    g("config", "user.email", "t@t.local");
    g("config", "user.name", "T");
    writeFileSync(join(repo, "a.txt"), "a");
    g("add", ".");
    g("commit", "-m", "init");
    g("branch", "feature/demo");

    const proj = await j("POST", "/api/projects", { name: "GitProj", rootPath: repo });
    expect(proj.status).toBe(201);
    const info = await j("GET", `/api/projects/${proj.json.id}/git/branches`);
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({ isGitRepo: true, currentBranch: "main", detached: false });
    expect(info.json.branches).toEqual(expect.arrayContaining(["main", "feature/demo"]));

    const plain = join(dir, "plainrepo");
    mkdirSync(plain, { recursive: true });
    const proj2 = await j("POST", "/api/projects", { name: "PlainProj", rootPath: plain });
    const info2 = await j("GET", `/api/projects/${proj2.json.id}/git/branches`);
    expect(info2.status).toBe(200);
    expect(info2.json).toEqual({ isGitRepo: false, currentBranch: null, detached: false, branches: [] });

    expect((await j("GET", "/api/projects/nope/git/branches")).status).toBe(404);
  });

  it("POST /api/threads validates branchName: unknown 409, dirty 409, clean checkout switches", async () => {
    const repo = join(dir, "branchrepo");
    mkdirSync(repo, { recursive: true });
    const g = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    g("init", "-b", "main");
    g("config", "user.email", "t@t.local");
    g("config", "user.name", "T");
    writeFileSync(join(repo, "a.txt"), "a");
    g("add", ".");
    g("commit", "-m", "init");
    g("branch", "other");
    const proj = (await j("POST", "/api/projects", { name: "BranchProj", rootPath: repo })).json;

    // Unknown branch → 409, nothing recorded.
    const unknown = await j("POST", "/api/threads", { projectId: proj.id, profileId, branchName: "nope" });
    expect(unknown.status).toBe(409);

    // Existing branch but dirty worktree → 409 and HEAD stays put.
    writeFileSync(join(repo, "a.txt"), "dirty");
    const dirty = await j("POST", "/api/threads", { projectId: proj.id, profileId, branchName: "other" });
    expect(dirty.status).toBe(409);
    expect(g("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    writeFileSync(join(repo, "a.txt"), "a"); // restore → clean again

    // Clean worktree + existing branch → 201, recorded, HEAD really switches.
    const created = await j("POST", "/api/threads", { projectId: proj.id, profileId, branchName: "other", title: "On other" });
    expect(created.status).toBe(201);
    expect(created.json.branchName).toBe("other");
    expect(g("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("other");

    // Requesting the current checkout branch records it without switching.
    const same = await j("POST", "/api/threads", { projectId: proj.id, profileId, branchName: "other", title: "Same branch" });
    expect(same.status).toBe(201);
    expect(same.json.branchName).toBe("other");
    expect(g("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("other");
  });

  it("GET /api/projects/:id/git/status reports full state, worktree flags, and 404", async () => {
    const repo = join(dir, "statusrepo");
    makeGitRepo(repo);
    execFileSync("git", ["-C", repo, "branch", "feature/demo"]);
    const proj = (await j("POST", "/api/projects", { name: "StatusProj", rootPath: repo })).json;

    const clean = await j("GET", `/api/projects/${proj.id}/git/status`);
    expect(clean.status).toBe(200);
    expect(clean.json).toEqual({
      isGitRepo: true,
      branch: "main",
      detached: false,
      dirty: false,
      changedCount: 0,
      ahead: 0,
      behind: 0,
      isWorktree: false,
      worktreePath: repo,
      worktreeLabel: "main checkout",
      branches: expect.arrayContaining(["main", "feature/demo"]),
    });

    // Dirty state flows straight through to the client.
    writeFileSync(join(repo, "a.txt"), "dirty");
    writeFileSync(join(repo, "untracked.txt"), "new");
    const dirty = await j("GET", `/api/projects/${proj.id}/git/status`);
    expect(dirty.json).toMatchObject({ dirty: true, changedCount: 2 });
    writeFileSync(join(repo, "a.txt"), "x");
    rmSync(join(repo, "untracked.txt"));

    // A linked worktree is reported with its own path and label.
    const linked = join(dir, "statusrepo-linked");
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "wt-branch", linked]);
    const wtProj = (await j("POST", "/api/projects", { name: "StatusWtProj", rootPath: linked })).json;
    const wt = await j("GET", `/api/projects/${wtProj.id}/git/status`);
    expect(wt.status).toBe(200);
    expect(wt.json).toMatchObject({ isWorktree: true, branch: "wt-branch", worktreePath: linked, worktreeLabel: "statusrepo-linked" });

    // Non-git roots are a clean negative, not an error.
    const plainRoot = join(dir, "statusplain");
    mkdirSync(plainRoot, { recursive: true });
    const plainProj = (await j("POST", "/api/projects", { name: "StatusPlain", rootPath: plainRoot })).json;
    const plain = await j("GET", `/api/projects/${plainProj.id}/git/status`);
    expect(plain.status).toBe(200);
    expect(plain.json).toEqual({
      isGitRepo: false,
      branch: null,
      detached: false,
      dirty: false,
      changedCount: 0,
      ahead: 0,
      behind: 0,
      isWorktree: false,
      worktreePath: null,
      worktreeLabel: null,
      branches: [],
    });

    expect((await j("GET", "/api/projects/nope/git/status")).status).toBe(404);
  });

  it("POST /api/projects/:id/git/branches creates and checks out a branch", async () => {
    const repo = join(dir, "createrepo");
    makeGitRepo(repo);
    const g = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    const proj = (await j("POST", "/api/projects", { name: "CreateProj", rootPath: repo })).json;

    const created = await j("POST", `/api/projects/${proj.id}/git/branches`, { name: "feature/new" });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ isGitRepo: true, branch: "feature/new", detached: false });
    expect(created.json.branches).toEqual(expect.arrayContaining(["main", "feature/new"]));
    expect(g("rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/new");

    // `checkout: false` creates the branch and leaves HEAD alone.
    const stayed = await j("POST", `/api/projects/${proj.id}/git/branches`, { name: "later", checkout: false });
    expect(stayed.status).toBe(201);
    expect(stayed.json.branch).toBe("feature/new");
    expect(stayed.json.branches).toContain("later");
    expect(g("rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/new");

    // Duplicate name and malformed names are 400 with git's own message.
    const dupe = await j("POST", `/api/projects/${proj.id}/git/branches`, { name: "main" });
    expect(dupe.status).toBe(400);
    expect(dupe.json.error).toMatch(/already exists/i);
    for (const name of ["", "-force", "bad..name", "a b", "topic.lock"]) {
      expect((await j("POST", `/api/projects/${proj.id}/git/branches`, { name })).status, name).toBe(400);
    }
    expect((await j("POST", `/api/projects/${proj.id}/git/branches`, {})).status).toBe(400);
    expect((await j("POST", "/api/projects/nope/git/branches", { name: "x" })).status).toBe(404);
  });

  it("POST /api/projects/:id/git/checkout switches on a clean tree and 409s when dirty", async () => {
    const repo = join(dir, "checkoutrepo");
    makeGitRepo(repo);
    const g = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    g("branch", "other");
    const proj = (await j("POST", "/api/projects", { name: "CheckoutProj", rootPath: repo })).json;

    // Clean tree → 200 with fresh status, HEAD really moved.
    const ok = await j("POST", `/api/projects/${proj.id}/git/checkout`, { branch: "other" });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ branch: "other", detached: false, dirty: false });
    expect(g("rev-parse", "--abbrev-ref", "HEAD")).toBe("other");

    // Dirty tree → 409 and HEAD stays put.
    writeFileSync(join(repo, "a.txt"), "dirty");
    g("branch", "third");
    const dirty = await j("POST", `/api/projects/${proj.id}/git/checkout`, { branch: "third" });
    expect(dirty.status).toBe(409);
    expect(dirty.json.error).toBe("Working tree has uncommitted changes. Commit or stash before switching branches.");
    expect(g("rev-parse", "--abbrev-ref", "HEAD")).toBe("other");
    g("clean", "-f", "a.txt"); // remove untracked file → clean again

    // Unknown branch and bad payloads are 400.
    expect((await j("POST", `/api/projects/${proj.id}/git/checkout`, { branch: "nope" })).status).toBe(400);
    expect((await j("POST", `/api/projects/${proj.id}/git/checkout`, {})).status).toBe(400);
    expect((await j("POST", `/api/projects/${proj.id}/git/checkout`, { branch: "" })).status).toBe(400);
    expect((await j("POST", "/api/projects/nope/git/checkout", { branch: "other" })).status).toBe(404);
  });

  it("GET /api/projects/:id/git/diff reports changes with counts and patches", async () => {
    const repo = join(dir, "diffroute");
    makeGitRepo(repo); // commits file.txt as "x" (no trailing newline)
    writeFileSync(join(repo, "file.txt"), "modified\n"); // unstaged modification (1+/1-)
    writeFileSync(join(repo, "untracked.txt"), "fresh content\n");
    const proj = (await j("POST", "/api/projects", { name: "DiffRoute", rootPath: repo })).json;

    const diff = await j("GET", `/api/projects/${proj.id}/git/diff`);
    expect(diff.status).toBe(200);
    expect(diff.json).toMatchObject({ isGitRepo: true, branch: "main", truncated: false });
    const byPath = Object.fromEntries(diff.json.files.map((f: any) => [f.path, f]));
    expect(byPath["file.txt"]).toMatchObject({ status: "modified", staged: false, additions: 1, deletions: 1 });
    expect(byPath["file.txt"].patch).toContain("diff --git a/file.txt");
    expect(byPath["untracked.txt"]).toMatchObject({ status: "untracked", staged: false });
    expect(byPath["untracked.txt"].patch).toContain("+fresh content");
    expect(diff.json.totalAdditions).toBeGreaterThanOrEqual(2);
    expect(diff.json.totalDeletions).toBeGreaterThanOrEqual(1);

    // Non-git root: honest negative, not an error.
    const plainRoot = join(dir, "diffplain");
    mkdirSync(plainRoot, { recursive: true });
    const plainProj = (await j("POST", "/api/projects", { name: "DiffPlain", rootPath: plainRoot })).json;
    const plain = await j("GET", `/api/projects/${plainProj.id}/git/diff`);
    expect(plain.status).toBe(200);
    expect(plain.json).toMatchObject({ isGitRepo: false, files: [], totalAdditions: 0, totalDeletions: 0, truncated: false });

    expect((await j("GET", "/api/projects/nope/git/diff")).status).toBe(404);
  });

  it("POST /api/projects/:id/open-in validates payload and reports launch outcomes honestly", async () => {
    // Missing project → 404 (before anything is launched).
    expect((await j("POST", "/api/projects/nope/open-in", { app: "vscode" })).status).toBe(404);
    // Unknown app id → 400 via the schema enum.
    expect((await j("POST", `/api/projects/${projectId}/open-in`, { app: "notepad" })).status).toBe(400);
    expect((await j("POST", `/api/projects/${projectId}/open-in`, { app: 42 })).status).toBe(400);

    // The "Demo" project's root was never created → the launcher 404s.
    const missingRoot = await j("POST", `/api/projects/${projectId}/open-in`, {});
    expect(missingRoot.status).toBe(404);

    // Existing root: 200 when the binary is present, 501 when not — never a crash.
    const repo = join(dir, "openinrepo");
    makeGitRepo(repo);
    const proj = (await j("POST", "/api/projects", { name: "OpenInProj", rootPath: repo })).json;
    const res = await j("POST", `/api/projects/${proj.id}/open-in`, { app: "zed" });
    expect([200, 501]).toContain(res.status);
    if (res.status === 200) {
      expect(res.json).toEqual({ ok: true, app: "zed" });
    } else {
      expect(res.json.error).toMatch(/zed/);
    }
  });

  it("terminal WS flow: open, stream output, accept input, refuse duplicates, and exit", async () => {
    const repo = join(dir, "termroute");
    mkdirSync(repo, { recursive: true });
    const proj = (await j("POST", "/api/projects", { name: "TermRoute", rootPath: repo })).json;

    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    const outputs: any[] = [];
    const exits: any[] = [];
    const errors: any[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "terminal_output") outputs.push(m);
      else if (m.type === "terminal_exit") exits.push(m);
      else if (m.type === "terminal_error") errors.push(m);
    });
    await new Promise<void>((res) => ws.on("open", () => res()));

    ws.send(JSON.stringify({ type: "terminal_open", termId: "t-route", projectId: proj.id }));
    // Pipe-buffered input survives shell startup; output must stream back.
    ws.send(JSON.stringify({ type: "terminal_input", termId: "t-route", data: "echo nc-ws-term\n" }));
    await waitFor(() => outputs.some((o) => o.termId === "t-route" && o.data.includes("nc-ws-term")));
    expect(outputs.some((o) => o.termId === "t-route" && o.stream === "stdout")).toBe(true);

    // Re-opening a live session is refused honestly, without killing it.
    ws.send(JSON.stringify({ type: "terminal_open", termId: "t-route", projectId: proj.id }));
    await waitFor(() => errors.some((e) => e.termId === "t-route"));
    expect(exits.some((e) => e.termId === "t-route")).toBe(false);

    ws.send(JSON.stringify({ type: "terminal_close", termId: "t-route" }));
    await waitFor(() => exits.some((e) => e.termId === "t-route"));

    // Malformed ids are ignored, never crash the socket.
    ws.send(JSON.stringify({ type: "terminal_open", termId: "" }));
    ws.send(JSON.stringify({ type: "terminal_input", termId: 42, data: "x" }));
    await sleep(100);
    ws.close();
  });

  it("terminal WS real PTY round-trip: ANSI output and terminal_resize bounds", async () => {
    const repo = join(dir, "term-pty");
    mkdirSync(repo, { recursive: true });
    const proj = (await j("POST", "/api/projects", { name: "TermPty", rootPath: repo })).json;

    const openSocket = async () => {
      const ws = new WebSocket(base.replace("http", "ws") + "/ws");
      await new Promise<void>((res) => ws.on("open", () => res()));
      return ws;
    };
    const ws = await openSocket();
    const outputs: any[] = [];
    const exits: any[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "terminal_output") outputs.push(m);
      else if (m.type === "terminal_exit") exits.push(m);
    });
    const outputText = () =>
      outputs.filter((o) => o.termId === "t-pty").map((o) => o.data).join("");
    const sizes = () => outputText().match(/SZ=\d+ \d+/g) ?? [];

    ws.send(JSON.stringify({ type: "terminal_open", termId: "t-pty", projectId: proj.id, cols: 80, rows: 24 }));
    ws.send(JSON.stringify({ type: "terminal_input", termId: "t-pty", data: "printf 'SZ=%s\\n' \"$(stty size)\"\n" }));
    await waitFor(() => outputText().includes("SZ=24 80"));

    ws.send(JSON.stringify({ type: "terminal_input", termId: "t-pty", data: "printf '\\033[32mNC_GREEN\\033[0m\\n'\n" }));
    await waitFor(() => outputText().includes("\x1b[32mNC_GREEN\x1b[0m"));

    ws.send(JSON.stringify({ type: "terminal_resize", termId: "t-pty", cols: 120, rows: 40 }));
    ws.send(JSON.stringify({ type: "terminal_input", termId: "t-pty", data: "printf 'SZ=%s\\n' \"$(stty size)\"\n" }));
    await waitFor(() => outputText().includes("SZ=40 120"));

    // Out-of-bounds/non-numeric resizes and resizes from a non-owner are ignored.
    const other = await openSocket();
    other.send(JSON.stringify({ type: "terminal_resize", termId: "t-pty", cols: 60, rows: 20 }));
    other.close();
    await sleep(50);
    ws.send(JSON.stringify({ type: "terminal_resize", termId: "t-pty", cols: 1, rows: 40 }));
    ws.send(JSON.stringify({ type: "terminal_resize", termId: "t-pty", cols: 120, rows: 999 }));
    ws.send(JSON.stringify({ type: "terminal_resize", termId: "t-pty", cols: "120", rows: 40 }));
    ws.send(JSON.stringify({ type: "terminal_input", termId: "t-pty", data: "printf 'SZ=%s\\n' \"$(stty size)\"\n" }));
    await waitFor(() => sizes().length >= 3);
    expect(sizes()).toEqual(["SZ=24 80", "SZ=40 120", "SZ=40 120"]);

    ws.send(JSON.stringify({ type: "terminal_close", termId: "t-pty" }));
    await waitFor(() => exits.some((e) => e.termId === "t-pty"));
    ws.close();
  });
});

// ---- Browser agent routes (blueprint §4): always driven by an injected fake ----

/** In-memory driver standing in for ManagedCdpDriver — never real Chrome. */
class FakeBrowserDriver implements BrowserDriver {
  closed = false;
  tabsList: BrowserTabInfo[] = [];
  opened: string[] = [];
  navigated: NavigateOptions[] = [];
  closedTabs: Array<string | undefined> = [];
  scrolled: ScrollOptions[] = [];
  coordinates: Array<{ x: number; y: number }> = [];
  wheeled: Array<{ x: number; y: number; deltaX: number; deltaY: number }> = [];
  typedText: string[] = [];
  keys: string[] = [];
  private seq = 0;

  async tabs(): Promise<BrowserTabInfo[]> {
    return [...this.tabsList];
  }
  async open(url: string, opts: OpenOptions = {}): Promise<BrowserTabInfo> {
    this.opened.push(url);
    const tab: BrowserTabInfo = { id: `tab-${++this.seq}`, url, title: `Page ${this.seq}`, active: true };
    this.tabsList = opts.newTab ? [...this.tabsList, tab] : [tab];
    return tab;
  }
  async navigate(opts: NavigateOptions): Promise<BrowserTabInfo> {
    this.navigated.push(opts);
    if (opts.url !== undefined) {
      const target = this.tabsList.find((t) => t.id === opts.tabId || t.active);
      if (target) {
        target.url = opts.url;
        target.title = `Page ${opts.url}`;
      }
    }
    if (opts.tabId) this.tabsList = this.tabsList.map((t) => ({ ...t, active: t.id === opts.tabId }));
    const tab = this.tabsList.find((t) => t.active) ?? this.tabsList[0];
    if (!tab) throw new Error("no tab");
    return { ...tab };
  }
  async closeTab(tabId?: string): Promise<void> {
    this.closedTabs.push(tabId);
    if (tabId) {
      if (!this.tabsList.some((t) => t.id === tabId)) throw new Error(`Unknown browser tab: ${tabId}`);
      this.tabsList = this.tabsList.filter((t) => t.id !== tabId);
    } else {
      this.tabsList = this.tabsList.slice(0, -1);
    }
  }
  async snapshot(_opts?: SnapshotOptions): Promise<SnapshotResult> {
    throw new Error("unused");
  }
  async screenshot(_opts?: ScreenshotOptions): Promise<ScreenshotResult> {
    return { data: Buffer.from("fake-png").toString("base64"), mimeType: "image/png" };
  }
  async readMarkdown(_opts?: MarkdownOptions): Promise<MarkdownResult> {
    throw new Error("unused");
  }
  async extractTable(_opts?: ExtractOptions): Promise<ExtractResult> {
    throw new Error("unused");
  }
  async click(): Promise<void> {}
  async clickAt(x: number, y: number): Promise<void> {
    this.coordinates.push({ x, y });
  }
  async wheelAt(x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    this.wheeled.push({ x, y, deltaX, deltaY });
  }
  async type(_refOrSelector: string, _text: string, _opts?: TypeOptions): Promise<void> {}
  async typeText(text: string): Promise<void> {
    this.typedText.push(text);
  }
  async select(_refOrSelector: string, _value: string, _opts?: SelectOptions): Promise<void> {}
  async scroll(opts: ScrollOptions): Promise<void> {
    this.scrolled.push(opts);
  }
  async pressKey(key: string, _opts?: PressKeyOptions): Promise<void> {
    this.keys.push(key);
  }
  async wait(_opts: WaitOptions): Promise<WaitResult> {
    return { matched: true };
  }
  async evalJs(_expression: string, _opts?: EvalOptions): Promise<unknown> {
    throw new Error("unused");
  }
  viewportModes: string[] = [];
  async setViewport(opts: ViewportOptions): Promise<void> {
    this.viewportModes.push(`${opts.mode}:${opts.width ?? ""}x${opts.height ?? ""}`);
  }
  async consoleLogs(): Promise<ConsoleLogEntry[]> {
    return [{ level: "error", text: "boom", timestamp: 1, url: "https://example.com/app.js", line: 2 }];
  }
  async networkErrors(): Promise<NetworkErrorEntry[]> {
    return [{ url: "https://example.com/api", method: "GET", status: 500, timestamp: 2 }];
  }
  async computedStyles(selector: string, properties: string[] = []): Promise<ComputedStylesResult> {
    return {
      selector,
      styles: properties.length > 0 ? Object.fromEntries(properties.map((p) => [p, "rgb(0, 0, 0)"])) : { color: "rgb(0, 0, 0)" },
    };
  }
  async runPlaywright(script: string): Promise<unknown> {
    return { ran: script };
  }
  async requestTakeover(req?: TakeoverRequest): Promise<TakeoverEvent> {
    return { reason: req?.reason ?? "manual", message: "takeover requested", requestedAt: Date.now() };
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

describe("browser agent routes + policy guard (fake driver)", () => {
  let dir: string;
  let built: BuiltApp;
  let base: string;
  let fake: FakeBrowserDriver;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "nc-browser-"));
    const db = openDb(join(dir, "app.db"));
    const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
    const browserService = new BrowserService({
      home: dir,
      frameIntervalMs: 20,
      idleTimeoutMs: 0,
      createDriver: (key) => {
        createdKeys.push(key);
        fake = new FakeBrowserDriver();
        return fake;
      },
    });
    built = await buildApp({ repos: createRepositories(db), secretStore, noodlecupHome: dir, allowMock: true, sessionIdleMs: 0, browserService });
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = built.app.server.address() as any;
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(async () => {
    await built.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const j = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* empty */ }
    return { status: res.status, json, text };
  };

  it("GET /api/browser/tabs never launches a browser", async () => {
    const res = await j("GET", "/api/browser/tabs");
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ session: "default", tabs: [], activeTabId: null, paused: false, streaming: false });
    expect(createdKeys).toHaveLength(0); // no silent browser launches
  });

  it("POST /api/browser/open is policy-guarded and launches on demand", async () => {
    const file = await j("POST", "/api/browser/open", { url: "file:///etc/passwd" });
    expect(file.status).toBe(400);
    expect(file.json.code).toBe("blocked_scheme");
    const ssrf = await j("POST", "/api/browser/open", { url: "http://169.254.169.254/latest/meta-data" });
    expect(ssrf.status).toBe(400);
    expect(ssrf.json.code).toBe("blocked_ssrf");
    const loop = await j("POST", "/api/browser/open", { url: "http://localhost:3000/" });
    expect(loop.status).toBe(400);
    expect(loop.json.code).toBe("blocked_loopback");
    expect((await j("POST", "/api/browser/open", {})).status).toBe(400);
    expect(createdKeys).toHaveLength(0); // guards run before any driver creation

    const ok = await j("POST", "/api/browser/open", { url: "https://example.com/" });
    expect(ok.status).toBe(201);
    expect(ok.json.session).toBe("default");
    expect(ok.json.tab).toMatchObject({ url: "https://example.com/", active: true });
    expect(createdKeys).toEqual(["default"]);
    const tabs = await j("GET", "/api/browser/tabs");
    expect(tabs.json.tabs).toHaveLength(1);
    expect(tabs.json.activeTabId).toBe(ok.json.tab.id);
  });

  it("GET/PUT /api/projects/:id/browser-policy round-trips and re-guards navigation", async () => {
    // Unknown ids are a clean 404 — only real projects and the "default" session resolve.
    expect((await j("GET", "/api/projects/nope/browser-policy")).status).toBe(404);
    expect((await j("PUT", "/api/projects/nope/browser-policy", { allowLoopback: true })).status).toBe(404);

    const def = await j("GET", "/api/projects/default/browser-policy");
    expect(def.status).toBe(200);
    expect(def.json).toEqual({ permissionMode: "auto" });

    expect((await j("PUT", "/api/projects/default/browser-policy", { allowedDomains: [""] })).status).toBe(400);

    // Persisting a policy evicts the live driver and re-guards the next open.
    const put = await j("PUT", "/api/projects/default/browser-policy", { allowLoopback: true, deniedDomains: ["evil.example"] });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ allowLoopback: true, deniedDomains: ["evil.example"] });
    const local = await j("POST", "/api/browser/open", { url: "http://localhost:3000/" });
    expect(local.status).toBe(201);
    const denied = await j("POST", "/api/browser/open", { url: "https://evil.example/x" });
    expect(denied.status).toBe(400);
    expect(denied.json.code).toBe("blocked_domain");

    // Per-project policies are independent of the default session.
    const proj = (await j("POST", "/api/projects", { name: "PolicyProj", rootPath: join(dir, "policyproj") })).json;
    const pput = await j("PUT", `/api/projects/${proj.id}/browser-policy`, { allowedDomains: ["docs.example"] });
    expect(pput.status).toBe(200);
    const pget = await j("GET", `/api/projects/${proj.id}/browser-policy`);
    expect(pget.json).toMatchObject({ allowedDomains: ["docs.example"] });
    const defAgain = await j("GET", "/api/projects/default/browser-policy");
    expect(defAgain.json).toMatchObject({ allowLoopback: true, deniedDomains: ["evil.example"] });
  });

  it("navigate validates, guards, and forwards; close reports unknown tabs honestly", async () => {
    await j("POST", "/api/browser/open", { url: "https://example.com/" });
    const nav = await j("POST", "/api/browser/navigate", { url: "https://example.com/next" });
    expect(nav.status).toBe(200);
    expect(nav.json.tab.url).toBe("https://example.com/next");
    expect((await j("POST", "/api/browser/navigate", { back: true })).status).toBe(200);
    expect((await j("POST", "/api/browser/navigate", { reload: true })).status).toBe(200);
    expect((await j("POST", "/api/browser/navigate", {})).status).toBe(400);
    expect((await j("POST", "/api/browser/navigate", { url: "file:///x" })).status).toBe(400);
    expect(fake.navigated).toEqual([
      { url: "https://example.com/next" },
      { back: true },
      { reload: true },
    ]);

    expect((await j("POST", "/api/browser/close", {})).status).toBe(204);
    expect(fake.closedTabs).toEqual([undefined]);
    expect((await j("POST", "/api/browser/close", { tabId: "tab-999" })).status).toBe(404);
  });

  it("POST /api/browser/takeover/resume clears the paused state", async () => {
    const resume = await j("POST", "/api/browser/takeover/resume", {});
    expect(resume.status).toBe(200);
    expect(resume.json).toEqual({ ok: true, session: "default", paused: false });
    expect((await j("GET", "/api/browser/tabs")).json.paused).toBe(false);
  });

  it("viewport, inspection, Playwright, and offscreen scrape routes work end to end", async () => {
    await j("POST", "/api/browser/open", { url: "https://example.com/" });
    expect((await j("POST", "/api/browser/viewport", { mode: "bogus" })).status).toBe(400);
    const vp = await j("POST", "/api/browser/viewport", { mode: "mobile" });
    expect(vp.status).toBe(200);
    expect(vp.json).toEqual({ ok: true, session: "default", mode: "mobile" });
    expect(fake.viewportModes).toContain("mobile:x");

    const logs = await j("GET", "/api/browser/console-logs?limit=10");
    expect(logs.status).toBe(200);
    expect(logs.json).toMatchObject({ session: "default", logs: [{ level: "error", text: "boom" }] });
    const errors = await j("GET", "/api/browser/network-errors");
    expect(errors.status).toBe(200);
    expect(errors.json.errors[0].status).toBe(500);
    expect((await j("POST", "/api/browser/computed-styles", {})).status).toBe(400);
    const styles = await j("POST", "/api/browser/computed-styles", { selector: ".card", properties: ["color"] });
    expect(styles.status).toBe(200);
    expect(styles.json).toMatchObject({ selector: ".card", styles: { color: "rgb(0, 0, 0)" } });

    // Playwright is gated by the eval policy (same as browser_eval_js).
    expect((await j("POST", "/api/browser/playwright", {})).status).toBe(400);
    const gated = await j("POST", "/api/browser/playwright", { script: "return await page.title()" });
    expect(gated.status).toBe(403);
    await j("PUT", "/api/projects/default/browser-policy", { allowEvalJs: true });
    await j("POST", "/api/browser/open", { url: "https://example.com/" });
    const ran = await j("POST", "/api/browser/playwright", { script: "return await page.title()" });
    expect(ran.status).toBe(200);
    expect(ran.json).toMatchObject({ result: { ran: "return await page.title()" } });

    // Offscreen scraping requires the desktop host; URL policy still applies.
    expect((await j("POST", "/api/browser/offscreen-scrape", { url: "https://example.com/" })).status).toBe(503);
    expect((await j("POST", "/api/browser/offscreen-scrape", { url: "http://169.254.169.254/" })).status).toBe(400);
    const seen: string[] = [];
    built.browserService.setOffscreenExecutor(async (opts) => {
      seen.push(opts.url);
      return { url: opts.url, finalUrl: opts.url, title: "Example", text: "hello" };
    });
    const scraped = await j("POST", "/api/browser/offscreen-scrape", { url: "example.com" });
    expect(scraped.status).toBe(200);
    expect(scraped.json).toMatchObject({ title: "Example", text: "hello" });
    expect(seen).toEqual(["https://example.com"]);
    built.browserService.setOffscreenExecutor(null);
    // Restore auto policy so later tests see default gating.
    await j("PUT", "/api/projects/default/browser-policy", {});
  });

  it("/ws streams browser_state + browser_frame and forwards input + takeover", async () => {
    await j("POST", "/api/browser/open", { url: "https://example.com/" });
    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    const msgs: any[] = [];
    ws.on("message", (raw) => { try { msgs.push(JSON.parse(raw.toString())); } catch { /* ignore */ } });
    await new Promise<void>((res) => ws.on("open", () => res()));
    ws.send(JSON.stringify({ type: "browser_subscribe", session: "default" }));

    await waitFor(() => msgs.some((m) => m.type === "browser_state" && m.state.tabs.length >= 1));
    await waitFor(() => msgs.some((m) => m.type === "browser_frame"));
    const state = msgs.find((m) => m.type === "browser_state" && m.state.tabs.length >= 1);
    expect(state.state.streaming).toBe(true);

    // Wheel + keyboard forwarding reach the driver.
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "scroll", deltaY: 120 } }));
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "key", key: "Tab" } }));
    await waitFor(() => fake.scrolled.length > 0 && fake.keys.includes("Tab"));

    // Coordinate clicks forward to the driver (screencast click-to-click).
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "click", x: 5, y: 5 } }));
    await waitFor(() => fake.coordinates.length > 0);
    expect(fake.coordinates).toEqual([{ x: 5, y: 5 }]);

    // Coordinate wheel scrolls + focused typing reach the driver too.
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "wheel", x: 8, y: 9, deltaX: 0, deltaY: 120 } }));
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "type", text: "focused" } }));
    await waitFor(() => fake.wheeled.length > 0 && fake.typedText.includes("focused"));
    expect(fake.wheeled).toEqual([{ x: 8, y: 9, deltaX: 0, deltaY: 120 }]);
    expect(fake.typedText).toEqual(["focused"]);

    // Malformed payloads are rejected without crashing the socket.
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "nope" } }));
    await waitFor(() => msgs.some((m) => m.type === "browser_error" && m.error === "invalid browser input payload"));

    // Takeover on → browser_takeover(paused) + state.paused; HTTP resume clears it.
    ws.send(JSON.stringify({ type: "browser_input", session: "default", input: { kind: "takeover", active: true, reason: "captcha" } }));
    await waitFor(() => msgs.some((m) => m.type === "browser_takeover" && m.paused === true && m.request?.reason === "captcha"));
    await waitFor(() => msgs.some((m) => m.type === "browser_state" && m.state.paused === true));

    const resume = await j("POST", "/api/browser/takeover/resume", { session: "default" });
    expect(resume.status).toBe(200);
    await waitFor(() => msgs.some((m) => m.type === "browser_takeover" && m.paused === false));

    // Socket close detaches watchers: the frame stream stops.
    const frameCount = msgs.filter((m) => m.type === "browser_frame").length;
    ws.close();
    await sleep(150);
    expect(msgs.filter((m) => m.type === "browser_frame")).toHaveLength(frameCount);
  });

  it("deleting a project evicts its browser session driver", async () => {
    const proj = (await j("POST", "/api/projects", { name: "BrowserProj", rootPath: join(dir, "browserproj") })).json;
    await j("POST", "/api/browser/open", { url: "https://example.com/", session: proj.id });
    expect(built.browserService.hasSession(proj.id)).toBe(true);
    expect((await j("DELETE", `/api/projects/${proj.id}`)).status).toBe(204);
    expect(built.browserService.hasSession(proj.id)).toBe(false);
  });

  it("normalizes bare URLs at the API edge (google.com, localhost:3000) and blocks javascript:", async () => {
    const bare = await j("POST", "/api/browser/open", { url: "  google.com  " });
    expect(bare.status).toBe(201);
    expect(bare.json.tab.url).toBe("https://google.com");

    const js = await j("POST", "/api/browser/open", { url: "javascript:alert(1)" });
    expect(js.status).toBe(400);
    expect(js.json.code).toBe("blocked_scheme");

    // Bare loopback gets http:// once the policy allows loopback.
    expect((await j("PUT", "/api/projects/default/browser-policy", { allowLoopback: true })).status).toBe(200);
    const local = await j("POST", "/api/browser/open", { url: "localhost:3000" });
    expect(local.status).toBe(201);
    expect(local.json.tab.url).toBe("http://localhost:3000");

    // navigate normalizes too.
    const nav = await j("POST", "/api/browser/navigate", { url: "example.com/next" });
    expect(nav.status).toBe(200);
    expect(nav.json.tab.url).toBe("https://example.com/next");
  });

  it("browser recipes CRUD via the API", async () => {
    const created = await j("POST", "/api/browser/recipes", {
      name: "Research",
      prompt: "Research {{topic}} with sources",
      description: "starter",
    });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ name: "Research", prompt: "Research {{topic}} with sources", projectId: null });
    const id: string = created.json.id;

    const list = await j("GET", "/api/browser/recipes");
    expect(list.status).toBe(200);
    expect(list.json.map((r: { id: string }) => r.id)).toContain(id);

    const patched = await j("PATCH", `/api/browser/recipes/${id}`, { name: "Renamed" });
    expect(patched.status).toBe(200);
    expect(patched.json.name).toBe("Renamed");
    expect(patched.json.prompt).toBe("Research {{topic}} with sources");

    expect((await j("DELETE", `/api/browser/recipes/${id}`)).status).toBe(204);
    expect((await j("DELETE", `/api/browser/recipes/${id}`)).status).toBe(404);
    expect((await j("PATCH", `/api/browser/recipes/${id}`, { name: "X" })).status).toBe(404);
    expect((await j("POST", "/api/browser/recipes", { name: "" })).status).toBe(400);

    // Project scoping: project recipes list project + global, unknown project 404s.
    const proj = (await j("POST", "/api/projects", { name: "RecipeProj", rootPath: join(dir, "recipeproj") })).json;
    expect((await j("POST", "/api/browser/recipes", { projectId: "nope", name: "X", prompt: "p" })).status).toBe(404);
    const scoped = await j("POST", "/api/browser/recipes", { projectId: proj.id, name: "Scoped", prompt: "p" });
    expect(scoped.status).toBe(201);
    const scopedList = await j("GET", `/api/browser/recipes?projectId=${proj.id}`);
    expect(scopedList.json.map((r: { id: string }) => r.id)).toContain(scoped.json.id);
    expect(scopedList.json[0].id).toBe(scoped.json.id); // project-scoped first
    expect((await j("DELETE", `/api/browser/recipes/${scoped.json.id}`)).status).toBe(204);
  });

  it("extension pairing: one-time token, honest status, loopback-guarded disconnect", async () => {
    const status0 = await j("GET", "/api/browser/extension/status");
    expect(status0.status).toBe(200);
    expect(status0.json).toMatchObject({ connected: false, hasPendingToken: false, driverSource: "managed" });
    // Status never leaks the pairing token itself.
    expect(status0.json.token).toBeUndefined();

    const pair = await j("POST", "/api/browser/extension/pair", {});
    expect(pair.status).toBe(200);
    expect(typeof pair.json.token).toBe("string");
    expect(pair.json.token.length).toBeGreaterThanOrEqual(24);
    expect(pair.json.wsUrl).toBe("ws://127.0.0.1:4317/ws/browser-bridge");
    expect(pair.json.expiresInSec).toBe(300);

    const status1 = await j("GET", "/api/browser/extension/status");
    expect(status1.json.hasPendingToken).toBe(true);
    expect(status1.json.token).toBeUndefined();

    // Driver switching requires a connected extension.
    expect((await j("POST", "/api/browser/extension/driver", { source: "extension" })).status).toBe(409);
    expect((await j("POST", "/api/browser/extension/driver", { source: "managed" })).status).toBe(200);

    const disc = await j("POST", "/api/browser/extension/disconnect", {});
    expect(disc.status).toBe(200);
    expect(disc.json).toMatchObject({ ok: true, connected: false, hasPendingToken: false });
    // Token consumed by disconnect: a new pair is required.
    expect((await j("GET", "/api/browser/extension/status")).json.hasPendingToken).toBe(false);
  });

  it("GET /api/browser/usage reports honest current-session counters", async () => {
    const usage = await j("GET", "/api/browser/usage");
    expect(usage.status).toBe(200);
    expect(usage.json).toMatchObject({ scope: "since-server-start" });
    for (const field of ["startedAt", "toolCalls", "frames", "screenshots", "openSessions", "bytesTransferred"]) {
      expect(usage.json[field]).toBeTypeOf("number");
    }
    expect(usage.json.toolCalls).toBeGreaterThan(0); // earlier tests opened/navigated
  });

  it("auto-attaches the noodlecup-browser MCP config only when enabled", async () => {
    const d = mkdtempSync(join(tmpdir(), "nc-mcp-"));
    const db = openDb(join(d, "app.db"));
    const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
    // The CLI only needs to exist (existsSync gate); contents are irrelevant.
    const cliPath = join(d, "cli.js");
    writeFileSync(cliPath, "#!/usr/bin/env node\n");
    const openCalls: any[] = [];
    const spyBridge: any = {
      harnessId: "mock",
      displayName: "MCP Spy",
      authMethods: () => [{ id: "api_key", label: "Key", kind: "api_key" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => ({ authenticated: true, models: [], quota: null }),
      openSession: async (opts: any) => {
        openCalls.push(opts);
        return {
          sessionId: "s-mcp",
          sendMessage: async () => {},
          respondPermission: async () => {},
          cancel: async () => {},
          close: async () => {},
          onEvent: () => () => {},
        };
      },
    };

    try {
      // Explicitly disabled: no mcpConfigPath is passed to bridges.
      const appOff = await buildApp({
        repos: createRepositories(db),
        secretStore: ss,
        bridges: { mock: spyBridge },
        noodlecupHome: d,
        allowMock: true,
        browserMcp: { enabled: false },
        orchestrationMcp: { enabled: false },
        devtoolsMcp: { enabled: false },
      });
      try {
        const repos = createRepositories(db);
        const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", envVarName: "MOCK_API_KEY", credentialDir: d });
        const proj = repos.projects.create({ name: "P", rootPath: join(d, "p") });
        const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id });
        await appOff.sessionManager.getOrCreate(thr.id);
        expect(openCalls[0].mcpConfigPath).toBeUndefined();
      } finally {
        await appOff.close();
      }

      // Enabled (also default ON): the bridge receives a per-thread config registering built-ins.
      const appOn = await buildApp({
        repos: createRepositories(db),
        secretStore: ss,
        bridges: { mock: spyBridge },
        noodlecupHome: d,
        dbPath: join(d, "app.db"),
        allowMock: true,
        browserMcp: { enabled: true, cliPath },
      });
      try {
        const repos = createRepositories(db);
        const prof = repos.profiles.create({ harnessId: "mock", name: "m2", authMethod: "api_key", envVarName: "MOCK_API_KEY", credentialDir: d });
        const thr = repos.threads.create({ projectId: null, profileId: prof.id });
        await appOn.sessionManager.getOrCreate(thr.id);
        const cfgPath: string = openCalls[1].mcpConfigPath;
        expect(typeof cfgPath).toBe("string");
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        const server = cfg.mcpServers["noodlecup-browser"];
        expect(server.command).toBe(process.execPath);
        expect(server.args).toContain(cliPath);
        expect(server.args).toContain("--profile");
        // Projectless threads get their thread id as the isolated profile key.
        expect(server.args[server.args.indexOf("--profile") + 1]).toBe(thr.id);
        // Orchestration MCP is auto-attached by default too.
        expect(cfg.mcpServers["noodlecup-orchestration"]).toBeDefined();
      } finally {
        await appOn.close();
      }
    } finally {
      db.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("exposes /api/mcp/servers CRUD without leaking secrets and guards opt-in POST /mcp", async () => {
    const d = mkdtempSync(join(tmpdir(), "nc-mcp-http-"));
    const dbPath = join(d, "app.db");
    const db = openDb(dbPath);
    const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
    const appDisabled = await buildApp({ repos: createRepositories(db), secretStore: ss, noodlecupHome: d, dbPath, allowMock: true });
    try {
      // Disabled by default: POST /mcp returns 404.
      const rOff = await appDisabled.app.inject({ method: "POST", url: "/mcp", payload: { jsonrpc: "2.0", id: 1, method: "ping" } });
      expect(rOff.statusCode).toBe(404);

      // List returns built-ins immediately.
      const list = (await appDisabled.app.inject({ method: "GET", url: "/api/mcp/servers" })).json();
      expect(list.map((s: any) => s.builtinId)).toEqual(["noodlecup-browser", "noodlecup-orchestration", "noodlecup-devtools"]);

      // Create custom server with write-only secret envValues: response never contains secret value.
      const createRes = await appDisabled.app.inject({
        method: "POST",
        url: "/api/mcp/servers",
        payload: {
          name: "custom-tool",
          transport: "stdio",
          command: process.execPath,
          args: ["-e", "process.exit(0)"],
          envValues: { TOOL_TOKEN: "top-secret-xyz" },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json();
      expect(created.envNames).toEqual(["TOOL_TOKEN"]);
      expect(JSON.stringify(created)).not.toContain("top-secret-xyz");

      // Built-in cannot be deleted, only toggled.
      const delBuiltin = await appDisabled.app.inject({ method: "DELETE", url: "/api/mcp/servers/builtin:noodlecup-browser" });
      expect(delBuiltin.statusCode).toBe(400);
      const patchBuiltin = await appDisabled.app.inject({
        method: "PATCH",
        url: "/api/mcp/servers/builtin:noodlecup-browser",
        payload: { enabled: false },
      });
      expect(patchBuiltin.statusCode).toBe(200);
      expect(patchBuiltin.json().enabled).toBe(false);

      // Delete custom server removes row and secret.
      const delCustom = await appDisabled.app.inject({ method: "DELETE", url: `/api/mcp/servers/${created.id}` });
      expect(delCustom.statusCode).toBe(204);
      expect(await ss.get(`mcp:${created.id}:env:TOOL_TOKEN`)).toBeNull();
    } finally {
      await appDisabled.close();
    }

    // Opt-in POST /mcp enforces CSPRNG bearer token via constant-time compare.
    const appEnabled = await buildApp({ repos: createRepositories(db), secretStore: ss, noodlecupHome: d, dbPath, allowMock: true, exposeMcp: true });
    try {
      const noAuth = await appEnabled.app.inject({
        method: "POST",
        url: "/mcp",
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      expect(noAuth.statusCode).toBe(401);

      // Provision token via first bad call or ensure helper.
      const badAuth = await appEnabled.app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: "Bearer wrong-token" },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      expect(badAuth.statusCode).toBe(401);

      const token = await ss.get("mcp:http:bearer_token");
      expect(typeof token).toBe("string");
      const toolsRes = await appEnabled.app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${token}` },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      expect(toolsRes.statusCode).toBe(200);
      const toolNames = toolsRes.json().result.tools.map((t: any) => t.name).sort();
      expect(toolNames).toEqual(["launch_thread", "list_threads", "read_thread", "send_message", "wait_thread"]);

      // Create profile and call launch_thread + list_threads + read_thread.
      const prof = createRepositories(db).profiles.create({ harnessId: "mock", name: "hm", authMethod: "api_key", credentialDir: d });
      const launchRes = await appEnabled.app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "launch_thread", arguments: { profileId: prof.id, title: "MCP Thread" } },
        },
      });
      expect(launchRes.statusCode).toBe(200);
      const launched = JSON.parse(launchRes.json().result.content[0].text);
      expect(launched.thread.title).toBe("MCP Thread");

      const readRes = await appEnabled.app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "read_thread", arguments: { threadId: launched.thread.id } },
        },
      });
      expect(readRes.statusCode).toBe(200);
      const readData = JSON.parse(readRes.json().result.content[0].text);
      expect(readData.thread.id).toBe(launched.thread.id);
    } finally {
      await appEnabled.close();
      db.close();
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("Phase T4-T7 backend routes (tools, connections, secrets, DB, services, schedules, terminals)", () => {
  async function withEnv(
    overrides: Record<string, string | undefined>,
    fn: () => Promise<void>,
  ): Promise<void> {
    const prev = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(overrides)) {
      prev.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      await fn();
    } finally {
      for (const [key, value] of prev) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  async function withBackend(
    fn: (ctx: {
      built: BuiltApp;
      repos: ReturnType<typeof createRepositories>;
      secretStore: Awaited<ReturnType<typeof createSecretStore>>;
      dir: string;
      db: ReturnType<typeof openDb>;
      base: string;
      j: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
    }) => Promise<void>,
    extra: Partial<BuildAppOptions> = {},
  ): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "nc-t47-"));
    const db = openDb(join(dir, "app.db"));
    const repos = createRepositories(db);
    const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
    const built = await buildApp({
      repos,
      secretStore,
      noodlecupHome: dir,
      allowMock: true,
      sessionIdleMs: 0,
      ...extra,
    });
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = built.app.server.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;
    const j = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(base + path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch { /* empty */ }
      return { status: res.status, json, text };
    };
    try {
      await fn({ built, repos, secretStore, dir, db, base, j });
    } finally {
      await built.close().catch(() => {});
      try { db.close(); } catch { /* already closed */ }
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("MCP presets/import/oauth/expose routes never leak secrets", async () => {
    await withBackend(async ({ j, secretStore, dir }) => {
      const presets = await j("GET", "/api/mcp/presets");
      expect(presets.status).toBe(200);
      expect(presets.json.length).toBeGreaterThanOrEqual(8);
      expect(presets.json.map((p: any) => p.id)).toEqual(
        expect.arrayContaining(["github", "linear", "sentry", "supabase", "vercel", "cloudflare", "postgres", "playwright"]),
      );

      const fakeHome = join(dir, "fake-home");
      mkdirSync(fakeHome, { recursive: true });
      writeFileSync(
        join(fakeHome, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            "claude-demo": {
              command: "npx",
              args: ["-y", "demo-mcp"],
              env: { API_KEY: "SUPER_SECRET_VALUE", OTHER: "x" },
              headers: { Authorization: "Bearer SUPER_SECRET_VALUE" },
            },
          },
        }),
      );
      let preview: any[] = [];
      await withEnv({ HOME: fakeHome }, async () => {
        const res = await j("POST", "/api/mcp/import-preview", {});
        expect(res.status).toBe(200);
        expect(Array.isArray(res.json)).toBe(true);
        expect(res.text).not.toContain("SUPER_SECRET_VALUE");
        preview = res.json;
      });
      const candidate = preview.find((c: any) => c.name === "claude-demo");
      expect(candidate).toMatchObject({
        source: "claude",
        transport: "stdio",
        command: "npx",
        args: ["-y", "demo-mcp"],
        alreadyExists: false,
      });
      expect(candidate.envNames).toEqual(expect.arrayContaining(["API_KEY", "OTHER"]));
      expect(candidate.headerNames).toEqual(expect.arrayContaining(["Authorization"]));

      const applied = await j("POST", "/api/mcp/import", { candidates: preview });
      expect(applied.status).toBe(200);
      expect(applied.json.ok).toBe(true);
      expect(applied.json.imported).toBe(1);
      expect(applied.json.created[0]).toMatchObject({
        name: "claude-demo",
        transport: "stdio",
        command: "npx",
        args: ["-y", "demo-mcp"],
        enabled: true,
        scope: "global",
      });
      expect(applied.text).not.toContain("SUPER_SECRET_VALUE");
      const duplicateImport = await j("POST", "/api/mcp/import", { candidates: preview });
      expect(duplicateImport.status).toBe(200);
      expect(duplicateImport.json.imported).toBe(0);
      expect((await j("POST", "/api/mcp/import", { nope: true })).status).toBe(400);
      await withEnv({ HOME: fakeHome }, async () => {
        const again = await j("POST", "/api/mcp/import-preview", {});
        expect(again.json.find((c: any) => c.name === "claude-demo").alreadyExists).toBe(true);
      });

      const create = await j("POST", "/api/mcp/servers", {
        name: "oauth-tool",
        transport: "http",
        url: "https://example.test/mcp",
        envNames: ["TOKEN"],
        envValues: { TOKEN: "env-secret-XYZ" },
        headerValues: { Authorization: "Bearer header-secret-XYZ" },
        oauthClientId: "client-id-1",
        oauthClientSecret: "oauth-client-secret-XYZ",
        oauthScopes: ["read", "write"],
        oauthAuthUrl: "https://auth.example/authorize",
        oauthTokenUrl: "https://auth.example/token",
        allowedTools: ["alpha"],
        deniedTools: ["beta"],
      });
      expect(create.status).toBe(201);
      const server = create.json;
      expect(server).toMatchObject({
        name: "oauth-tool",
        envNames: ["TOKEN"],
        headerNames: ["Authorization"],
        oauthClientId: "client-id-1",
        oauthScopes: ["read", "write"],
        oauthAuthUrl: "https://auth.example/authorize",
        oauthTokenUrl: "https://auth.example/token",
        oauthConnected: false,
        allowedTools: ["alpha"],
        deniedTools: ["beta"],
      });
      for (const secret of ["env-secret-XYZ", "header-secret-XYZ", "oauth-client-secret-XYZ"]) {
        expect(create.text).not.toContain(secret);
      }
      expect(await secretStore.get(`mcp:${server.id}:env:TOKEN`)).toBe("env-secret-XYZ");
      expect(await secretStore.get(`mcp:${server.id}:header:Authorization`)).toBe("Bearer header-secret-XYZ");
      expect(await secretStore.get(`mcp:${server.id}:oauth:client_secret`)).toBe("oauth-client-secret-XYZ");

      const patch1 = await j("PATCH", `/api/mcp/servers/${server.id}`, {
        envNames: ["NEW_ENV"],
        headerValues: { "X-Extra": "header-extra-XYZ" },
        allowedTools: null,
        oauthClientSecret: "",
        oauthScopes: ["read"],
      });
      expect(patch1.status).toBe(200);
      expect(patch1.json.envNames).toEqual(["NEW_ENV"]);
      expect(patch1.json.headerNames).toEqual(expect.arrayContaining(["Authorization", "X-Extra"]));
      expect(patch1.json.allowedTools).toBeNull();
      expect(patch1.json.oauthScopes).toEqual(["read"]);
      expect(patch1.text).not.toContain("header-extra-XYZ");
      expect(await secretStore.get(`mcp:${server.id}:env:TOKEN`)).toBeNull();
      expect(await secretStore.get(`mcp:${server.id}:header:X-Extra`)).toBe("header-extra-XYZ");
      expect(await secretStore.get(`mcp:${server.id}:oauth:client_secret`)).toBeNull();

      const patch2 = await j("PATCH", `/api/mcp/servers/${server.id}`, {
        headerValues: { Authorization: "" },
        envValues: { NEW_ENV: "env-updated-XYZ" },
      });
      expect(patch2.status).toBe(200);
      expect(patch2.json.headerNames).toEqual(["X-Extra"]);
      expect(patch2.json.envNames).toEqual(["NEW_ENV"]);
      expect(patch2.text).not.toContain("env-updated-XYZ");
      expect(await secretStore.get(`mcp:${server.id}:header:Authorization`)).toBeNull();
      expect(await secretStore.get(`mcp:${server.id}:env:NEW_ENV`)).toBe("env-updated-XYZ");

      const st0 = await j("POST", `/api/mcp/servers/${server.id}/oauth/status`, { test: true });
      expect(st0.status).toBe(200);
      expect(st0.json.oauthConnected).toBe(false);
      expect((await j("POST", `/api/mcp/servers/${server.id}/oauth/status`, {})).status).toBe(200);
      expect((await j("POST", "/api/mcp/servers/nope/oauth/status", {})).status).toBe(404);
      await secretStore.set(`mcp:${server.id}:oauth:access_token`, "access-token-XYZ");
      const st1 = await j("POST", `/api/mcp/servers/${server.id}/oauth/status`, { test: true });
      expect(st1.status).toBe(200);
      expect(st1.json.oauthConnected).toBe(true);
      expect(st1.text).not.toContain("access-token-XYZ");
      const st2 = await j("POST", `/api/mcp/servers/${server.id}/oauth/status`, {});
      expect(st2.json.oauthConnected).toBe(true);
      const cleared = await j("DELETE", `/api/mcp/servers/${server.id}/oauth`);
      expect(cleared.status).toBe(200);
      expect(cleared.json.oauthConnected).toBe(false);
      expect(cleared.json.ok).toBe(true);
      expect(await secretStore.get(`mcp:${server.id}:oauth:access_token`)).toBeNull();
      expect(await secretStore.get(`mcp:${server.id}:oauth:client_secret`)).toBeNull();
      expect((await j("DELETE", "/api/mcp/servers/nope/oauth")).status).toBe(404);

      await secretStore.set(`mcp:${server.id}:oauth:access_token`, "token2");
      await j("POST", `/api/mcp/servers/${server.id}/oauth/status`, { connected: true });
      const del = await j("DELETE", `/api/mcp/servers/${server.id}`);
      expect(del.status).toBe(204);
      expect(await secretStore.get(`mcp:${server.id}:oauth:access_token`)).toBeNull();
      expect(await secretStore.get(`mcp:${server.id}:header:X-Extra`)).toBeNull();
      expect(await secretStore.get(`mcp:${server.id}:env:NEW_ENV`)).toBeNull();

      const ex0 = await j("GET", "/api/mcp/expose");
      expect(ex0.status).toBe(200);
      expect(ex0.json).toMatchObject({ enabled: false, toolCount: 5, tokenConfigured: false });
      expect(ex0.json.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      const rot = await j("POST", "/api/mcp/expose/rotate-token");
      expect(rot.status).toBe(200);
      expect(rot.json.ok).toBe(true);
      expect(typeof rot.json.token).toBe("string");
      expect(rot.json.token.length).toBeGreaterThan(20);
      expect(await secretStore.get("mcp:http:bearer_token")).toBe(rot.json.token);
      const ex1 = await j("GET", "/api/mcp/expose");
      expect(ex1.json.tokenConfigured).toBe(true);
      expect(ex1.text).not.toContain(rot.json.token);
      const rot2 = await j("POST", "/api/mcp/expose/rotate-token");
      expect(rot2.json.token).not.toBe(rot.json.token);
      expect(await secretStore.get("mcp:http:bearer_token")).toBe(rot2.json.token);
    });
  });

  it("secret request routes fulfill into SecretStore, update metadata, and never leak values", async () => {
    await withBackend(async ({ j, secretStore, base, dir }) => {
      const mcp = await j("POST", "/api/mcp/servers", {
        name: "sr-tool",
        transport: "http",
        url: "https://example.test/mcp",
      });
      expect(mcp.status).toBe(201);
      const sqlitePath = join(dir, "sr.db");
      const sdb = openDb(sqlitePath);
      sdb.close();
      const dbRes = await j("POST", "/api/connections/databases", {
        label: "SR DB",
        engine: "sqlite",
        filePath: sqlitePath,
      });
      expect(dbRes.status).toBe(201);
      expect(dbRes.json.hasSecret).toBe(false);

      const ws = new WebSocket(base.replace("http", "ws") + "/ws");
      const events: any[] = [];
      ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "secret_request_updated") events.push(m);
      });
      await new Promise<void>((res) => ws.on("open", () => res()));
      try {
        const globalReq = await j("POST", "/api/secrets/requests", {
          label: "Global key",
          reason: "need",
          targetScope: "global",
          envName: "GLOBAL_KEY",
        });
        expect(globalReq.status).toBe(201);
        expect(globalReq.json.status).toBe("pending");
        const envReq = await j("POST", "/api/secrets/requests", {
          label: "Env",
          reason: "need",
          targetScope: "mcp_env",
          targetId: mcp.json.id,
          envName: "API_TOKEN",
        });
        expect(envReq.status).toBe(201);
        const headerReq = await j("POST", "/api/secrets/requests", {
          label: "Header",
          reason: "need",
          targetScope: "mcp_header",
          targetId: mcp.json.id,
          envName: "Authorization",
        });
        const dbReq = await j("POST", "/api/secrets/requests", {
          label: "DB DSN",
          reason: "need",
          targetScope: "database",
          targetId: dbRes.json.id,
        });
        expect(headerReq.status).toBe(201);
        expect(dbReq.status).toBe(201);
        const pending = await j("GET", "/api/secrets/requests?status=pending");
        expect(pending.status).toBe(200);
        expect(pending.json).toHaveLength(4);
        expect(pending.json.map((r: any) => r.id)).toEqual(
          expect.arrayContaining([globalReq.json.id, envReq.json.id, headerReq.json.id, dbReq.json.id]),
        );

        const envFulfill = await j("POST", `/api/secrets/requests/${envReq.json.id}/fulfill`, {
          value: "mcp-env-VALUE-123",
        });
        expect(envFulfill.status).toBe(200);
        expect(envFulfill.json).toMatchObject({ id: envReq.json.id, status: "fulfilled", ok: true });
        expect(envFulfill.json.resolvedAt).toEqual(expect.any(Number));
        expect(envFulfill.text).not.toContain("mcp-env-VALUE-123");
        expect(await secretStore.get(`mcp:${mcp.json.id}:env:API_TOKEN`)).toBe("mcp-env-VALUE-123");
        expect(
          (await j("GET", "/api/mcp/servers")).json.find((s: any) => s.id === mcp.json.id).envNames,
        ).toContain("API_TOKEN");

        const headerFulfill = await j("POST", `/api/secrets/requests/${headerReq.json.id}/fulfill`, {
          value: "Bearer hdr-VALUE-456",
        });
        expect(headerFulfill.status).toBe(200);
        expect(headerFulfill.text).not.toContain("hdr-VALUE-456");
        expect(await secretStore.get(`mcp:${mcp.json.id}:header:Authorization`)).toBe("Bearer hdr-VALUE-456");
        expect(
          (await j("GET", "/api/mcp/servers")).json.find((s: any) => s.id === mcp.json.id).headerNames,
        ).toContain("Authorization");

        const dbFulfill = await j("POST", `/api/secrets/requests/${dbReq.json.id}/fulfill`, {
          value: "sqlite-secret-VALUE-789",
        });
        expect(dbFulfill.status).toBe(200);
        expect(dbFulfill.text).not.toContain("sqlite-secret-VALUE-789");
        expect(await secretStore.get(`db:${dbRes.json.id}:dsn`)).toBe("sqlite-secret-VALUE-789");
        expect(
          (await j("GET", "/api/connections/databases")).json.find((d: any) => d.id === dbRes.json.id).hasSecret,
        ).toBe(true);

        const globalFulfill = await j("POST", `/api/secrets/requests/${globalReq.json.id}/fulfill`, {
          value: "global-VALUE-000",
        });
        expect(globalFulfill.status).toBe(200);
        expect(globalFulfill.text).not.toContain("global-VALUE-000");
        expect(await secretStore.get("global:GLOBAL_KEY")).toBe("global-VALUE-000");

        const fulfilled = await j("GET", "/api/secrets/requests?status=fulfilled");
        expect(fulfilled.status).toBe(200);
        expect(fulfilled.json).toHaveLength(4);
        expect(fulfilled.text).not.toContain("VALUE");

        expect(
          (await j("POST", `/api/secrets/requests/${envReq.json.id}/fulfill`, { value: "again" })).status,
        ).toBe(400);
        expect((await j("POST", `/api/secrets/requests/${envReq.json.id}/cancel`)).status).toBe(400);
        expect((await j("POST", "/api/secrets/requests/missing/fulfill", { value: "x" })).status).toBe(404);
        expect((await j("POST", "/api/secrets/requests/missing/cancel")).status).toBe(404);
        expect((await j("POST", `/api/secrets/requests/${headerReq.json.id}/fulfill`, { value: "" })).status).toBe(400);
        expect(
          (await j("POST", "/api/secrets/requests", { label: "", reason: "x", targetScope: "global" })).status,
        ).toBe(400);

        const cancelReq = await j("POST", "/api/secrets/requests", {
          label: "Cancel me",
          reason: "test",
          targetScope: "global",
          envName: "CANCEL_ME",
        });
        const cancelled = await j("POST", `/api/secrets/requests/${cancelReq.json.id}/cancel`);
        expect(cancelled.status).toBe(200);
        expect(cancelled.json).toMatchObject({ id: cancelReq.json.id, status: "cancelled", ok: true });
        const badTarget = await j("POST", "/api/secrets/requests", {
          label: "Bad target",
          reason: "test",
          targetScope: "mcp_env",
          targetId: "missing-server",
          envName: "X",
        });
        expect(
          (await j("POST", `/api/secrets/requests/${badTarget.json.id}/fulfill`, { value: "v" })).status,
        ).toBe(400);
        const missingTarget = await j("POST", "/api/secrets/requests", {
          label: "Missing target",
          reason: "test",
          targetScope: "database",
        });
        expect(
          (await j("POST", `/api/secrets/requests/${missingTarget.json.id}/fulfill`, { value: "v" })).status,
        ).toBe(400);

        await waitFor(() =>
          events.some((e) => e.request?.id === envReq.json.id && e.request.status === "fulfilled"),
        );
        const serialized = JSON.stringify(events);
        for (const secret of ["mcp-env-VALUE-123", "hdr-VALUE-456", "sqlite-secret-VALUE-789", "global-VALUE-000"]) {
          expect(serialized).not.toContain(secret);
        }
      } finally {
        ws.close();
      }
    });
  });

  it("SSH host CRUD/config aliases and Tailscale routes report honest CLI status and spawn args", async () => {
    await withBackend(async ({ j, dir }) => {
      const fakeHome = join(dir, "home");
      mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".ssh", "config"),
        [
          "Host alpha",
          "  HostName alpha.example.com",
          "  User alice",
          "  Port 2222",
          "  IdentityFile ~/.ssh/id_alpha",
          "Host beta",
          "  HostName beta.example.com",
          "",
        ].join("\n"),
      );
      const emptyBin = join(dir, "empty-bin");
      mkdirSync(emptyBin, { recursive: true });
      const bin = join(dir, "bin");
      mkdirSync(bin, { recursive: true });
      const sshLog = join(dir, "ssh-args.log");
      const tsLog = join(dir, "ts-args.log");
      const sshScript = `#!/bin/sh
for a in "$@"; do echo "$a"; done > "$FAKE_SSH_LOG"
case "$*" in
  *"echo ok"*) echo ok; exit 0;;
  *"fake-fail"*) echo "no route" >&2; exit 255;;
  *) echo "fake-ssh-ran"; exit 0;;
esac
`;
      const tsScript = `#!/bin/sh
for a in "$@"; do echo "$a"; done >> "$FAKE_TS_LOG"
case "$1 $2" in
  "status --json") echo '{"BackendState":"Running","Self":{"HostName":"box","DNSName":"box.tail.ts.net.","TailscaleIPs":["100.64.0.1"]},"Peer":{}}'; exit 0;;
  "serve --bg") echo "https://box.tail.ts.net/"; exit 0;;
  "serve off") echo "serve disabled"; exit 0;;
  "serve --https=8443") echo "serve disabled"; exit 0;;
  "serve status") echo '{}'; exit 0;;
esac
exit 1
`;
      writeFileSync(join(bin, "ssh"), sshScript, { mode: 0o755 });
      writeFileSync(join(bin, "tailscale"), tsScript, { mode: 0o755 });

      await withEnv({ HOME: fakeHome, PATH: emptyBin }, async () => {
        const aliases = await j("GET", "/api/connections/ssh/config-aliases");
        expect(aliases.status).toBe(200);
        expect(aliases.json).toEqual([
          { alias: "alpha", hostname: "alpha.example.com", user: "alice", port: 2222 },
          { alias: "beta", hostname: "beta.example.com", user: null, port: null },
        ]);
        expect(aliases.text).not.toContain("id_alpha");

        const created = await j("POST", "/api/connections/ssh", {
          label: "Alpha box",
          hostname: "alpha.example.com",
          user: "alice",
          port: 2222,
          alias: "alpha",
          identityNote: "key noted only",
        });
        expect(created.status).toBe(201);
        expect(created.json).toMatchObject({
          label: "Alpha box",
          hostname: "alpha.example.com",
          user: "alice",
          port: 2222,
          alias: "alpha",
          identityNote: "key noted only",
          enabled: true,
        });
        const id = created.json.id;
        expect((await j("POST", "/api/connections/ssh", { label: "", hostname: "x" })).status).toBe(400);
        expect((await j("GET", "/api/connections/ssh")).json.map((h: any) => h.id)).toContain(id);
        const patched = await j("PATCH", `/api/connections/ssh/${id}`, {
          label: "Alpha 2",
          port: 2200,
          enabled: false,
        });
        expect(patched.status).toBe(200);
        expect(patched.json).toMatchObject({ label: "Alpha 2", port: 2200, enabled: false });
        expect((await j("PATCH", "/api/connections/ssh/missing", { label: "x" })).status).toBe(404);
        expect((await j("DELETE", "/api/connections/ssh/missing")).status).toBe(404);

        const missingTest = await j("POST", `/api/connections/ssh/${id}/test`, {});
        expect(missingTest.status).toBe(200);
        expect(missingTest.json).toMatchObject({ ok: false, hostname: null, error: "ssh CLI not installed" });
        const missingExec = await j("POST", `/api/connections/ssh/${id}/exec`, {
          command: "uptime",
          args: ["-p"],
        });
        expect(missingExec.status).toBe(200);
        expect(missingExec.json).toMatchObject({ ok: false, exitCode: null, stdout: "", timedOut: false });
        expect(missingExec.json.stderr).toContain("ssh CLI not installed");
        expect((await j("POST", `/api/connections/ssh/${id}/exec`, {})).status).toBe(400);
        expect((await j("POST", "/api/connections/ssh/missing/test", {})).status).toBe(404);
        expect((await j("POST", "/api/connections/ssh/missing/exec", { command: "x" })).status).toBe(404);

        const tsMissing = await j("GET", "/api/connections/tailscale/status");
        expect(tsMissing.status).toBe(200);
        expect(tsMissing.json).toEqual({
          installed: false,
          loggedIn: false,
          self: null,
          peers: [],
          serveUrl: null,
          error: "tailscale CLI not installed",
        });
        expect((await j("POST", "/api/connections/tailscale/serve", { port: 4317 })).status).toBe(400);
        expect((await j("POST", "/api/connections/tailscale/serve", { confirm: false })).status).toBe(400);
        const tsServeMissing = await j("POST", "/api/connections/tailscale/serve", {
          port: 4317,
          confirm: true,
        });
        expect(tsServeMissing.status).toBe(200);
        expect(tsServeMissing.json).toMatchObject({
          ok: false,
          serveUrl: null,
          error: "tailscale CLI not installed",
        });
        const tsOffMissing = await j("POST", "/api/connections/tailscale/serve/off");
        expect(tsOffMissing.status).toBe(200);
        expect(tsOffMissing.json).toMatchObject({ ok: false, error: "tailscale CLI not installed" });
      });

      await withEnv({ HOME: fakeHome, PATH: bin, FAKE_SSH_LOG: sshLog, FAKE_TS_LOG: tsLog }, async () => {
        const hosts = await j("GET", "/api/connections/ssh");
        const host = hosts.json.find((h: any) => h.hostname === "alpha.example.com");
        expect(host).toBeTruthy();
        const testRes = await j("POST", `/api/connections/ssh/${host.id}/test`, {});
        expect(testRes.status).toBe(200);
        expect(testRes.json).toMatchObject({ ok: true, hostname: "alpha.example.com", error: null });
        const spawned = readFileSync(sshLog, "utf8").split("\n").filter(Boolean);
        expect(spawned).toEqual(
          expect.arrayContaining(["BatchMode=yes", "ConnectTimeout=5", "alice@alpha.example.com", "echo", "ok"]),
        );
        const execRes = await j("POST", `/api/connections/ssh/${host.id}/exec`, {
          command: "uptime",
          args: ["-p"],
        });
        expect(execRes.status).toBe(200);
        expect(execRes.json).toMatchObject({
          ok: true,
          exitCode: 0,
          stdout: "fake-ssh-ran\n",
          stderr: "",
          timedOut: false,
        });
        const execArgs = readFileSync(sshLog, "utf8").split("\n").filter(Boolean);
        expect(execArgs).toEqual(expect.arrayContaining(["alice@alpha.example.com", "uptime", "-p"]));

        const tsStatus = await j("GET", "/api/connections/tailscale/status");
        expect(tsStatus.status).toBe(200);
        expect(tsStatus.json).toMatchObject({ installed: true, loggedIn: true, error: null });
        expect(tsStatus.json.self).toMatchObject({
          name: "box",
          dnsName: "box.tail.ts.net.",
          ips: ["100.64.0.1"],
        });
        const served = await j("POST", "/api/connections/tailscale/serve", {
          port: 4567,
          confirm: true,
        });
        expect(served.status).toBe(200);
        expect(served.json).toMatchObject({ ok: true, serveUrl: "https://box.tail.ts.net/", error: null });
        const off = await j("POST", "/api/connections/tailscale/serve/off");
        expect(off.status).toBe(200);
        expect(off.json).toMatchObject({ ok: true, error: null });
        // httpsPort passthrough: scoped serve + scoped off keep :443 routes safe.
        expect(
          (await j("POST", "/api/connections/tailscale/serve", { httpsPort: 0, confirm: true })).status,
        ).toBe(400);
        const servedHttps = await j("POST", "/api/connections/tailscale/serve", {
          httpsPort: 8443,
          confirm: true,
        });
        expect(servedHttps.status).toBe(200);
        expect(servedHttps.json).toMatchObject({ ok: true, error: null });
        const offScoped = await j("POST", "/api/connections/tailscale/serve/off", { httpsPort: 8443 });
        expect(offScoped.status).toBe(200);
        expect(offScoped.json).toMatchObject({ ok: true, error: null });
        const tsArgs = readFileSync(tsLog, "utf8").split("\n").filter(Boolean);
        expect(tsArgs).toEqual(
          expect.arrayContaining(["serve", "--bg", "4567", "off", "--https=8443"]),
        );
      });

      const list = await j("GET", "/api/connections/ssh");
      const host = list.json.find((h: any) => h.hostname === "alpha.example.com");
      expect((await j("DELETE", `/api/connections/ssh/${host.id}`)).status).toBe(204);
      expect((await j("GET", "/api/connections/ssh")).json).toEqual([]);
    });
  });

  it("database connection routes probe SQLite live and report missing Postgres/MySQL drivers honestly without leaking secrets", async () => {
    await withBackend(async ({ j, secretStore, dir }) => {
      const sqlitePath = join(dir, "probe.sqlite");
      const sdb = openDb(sqlitePath);
      sdb.close();
      const created = await j("POST", "/api/connections/databases", {
        label: "Local",
        engine: "sqlite",
        filePath: sqlitePath,
        secretValue: "dsn-secret-XYZ",
      });
      expect(created.status).toBe(201);
      expect(created.json).toMatchObject({
        label: "Local",
        engine: "sqlite",
        filePath: sqlitePath,
        hasSecret: true,
        readOnly: true,
        enabled: true,
      });
      expect(created.text).not.toContain("dsn-secret-XYZ");
      expect(await secretStore.get(`db:${created.json.id}:dsn`)).toBe("dsn-secret-XYZ");
      const list = await j("GET", "/api/connections/databases");
      expect(list.json.map((d: any) => d.id)).toContain(created.json.id);
      expect(list.text).not.toContain("dsn-secret-XYZ");
      const probe = await j("POST", `/api/connections/databases/${created.json.id}/test`, {});
      expect(probe.status).toBe(200);
      expect(probe.json).toMatchObject({ ok: true, engine: "sqlite", status: "connected", error: null });
      expect(probe.json.tables).toContain("threads");
      expect(probe.text).not.toContain("dsn-secret-XYZ");

      const patched = await j("PATCH", `/api/connections/databases/${created.json.id}`, {
        label: "Local 2",
        secretValue: "",
      });
      expect(patched.status).toBe(200);
      expect(patched.json).toMatchObject({ label: "Local 2", hasSecret: false });
      expect(await secretStore.get(`db:${created.json.id}:dsn`)).toBeNull();
      const repatched = await j("PATCH", `/api/connections/databases/${created.json.id}`, {
        secretValue: "new-dsn-secret-XYZ",
      });
      expect(repatched.status).toBe(200);
      expect(repatched.json.hasSecret).toBe(true);
      expect(repatched.text).not.toContain("new-dsn-secret-XYZ");
      expect(await secretStore.get(`db:${created.json.id}:dsn`)).toBe("new-dsn-secret-XYZ");

      const pg = await j("POST", "/api/connections/databases", {
        label: "PG",
        engine: "postgres",
        host: "127.0.0.1",
        port: 5432,
        databaseName: "app",
        secretValue: "postgres://user:super-secret-pw@127.0.0.1:5432/app",
      });
      expect(pg.status).toBe(201);
      expect(pg.text).not.toContain("super-secret-pw");
      const pgProbe = await j("POST", `/api/connections/databases/${pg.json.id}/test`, {});
      expect(pgProbe.status).toBe(200);
      expect(pgProbe.json).toMatchObject({ ok: false, engine: "postgres" });
      // Driver present: a real connection/auth error; driver absent: honest driver_not_installed.
      expect(["error", "driver_not_installed"]).toContain(pgProbe.json.status);
      expect(pgProbe.json.error).toBeTruthy();
      expect(pgProbe.text).not.toContain("super-secret-pw");

      const my = await j("POST", "/api/connections/databases", {
        label: "MySQL",
        engine: "mysql",
        host: "127.0.0.1",
        port: 3306,
        databaseName: "app",
        secretValue: "mysql-pw-secret",
      });
      expect(my.status).toBe(201);
      const myProbe = await j("POST", `/api/connections/databases/${my.json.id}/test`, {});
      expect(myProbe.status).toBe(200);
      expect(myProbe.json).toMatchObject({ ok: false, engine: "mysql" });
      expect(["error", "driver_not_installed"]).toContain(myProbe.json.status);
      expect(myProbe.text).not.toContain("mysql-pw-secret");

      expect((await j("POST", "/api/connections/databases", { label: "", engine: "sqlite" })).status).toBe(400);
      expect((await j("PATCH", "/api/connections/databases/missing", { label: "x" })).status).toBe(404);
      expect((await j("POST", "/api/connections/databases/missing/test", {})).status).toBe(404);
      expect((await j("DELETE", "/api/connections/databases/missing")).status).toBe(404);
      expect((await j("DELETE", `/api/connections/databases/${created.json.id}`)).status).toBe(204);
      expect(await secretStore.get(`db:${created.json.id}:dsn`)).toBeNull();
      expect((await j("GET", "/api/connections/databases")).json.map((d: any) => d.id)).not.toContain(
        created.json.id,
      );
    });
  });

  it("managed service routes start, log, restart, stop, and remove local processes", async () => {
    await withBackend(async ({ j }) => {
      const script = "console.log('svc-started'); console.error('svc-err'); setInterval(() => {}, 1000);";
      const created = await j("POST", "/api/services", {
        name: "demo-svc",
        command: process.execPath,
        args: ["-e", script],
      });
      expect(created.status).toBe(201);
      expect(created.json).toMatchObject({
        name: "demo-svc",
        command: process.execPath,
        args: ["-e", script],
        status: "stopped",
        pid: null,
        autoRestart: false,
      });
      const id = created.json.id;
      expect((await j("GET", "/api/services")).json.map((s: any) => s.id)).toContain(id);
      const patched = await j("PATCH", `/api/services/${id}`, { name: "demo-svc-2", port: 4000 });
      expect(patched.status).toBe(200);
      expect(patched.json).toMatchObject({ name: "demo-svc-2", port: 4000 });

      const started = await j("POST", `/api/services/${id}/start`);
      expect(started.status).toBe(200);
      expect(started.json).toMatchObject({ status: "running" });
      expect(typeof started.json.pid).toBe("number");
      await waitFor(async () => {
        const logs = await j("GET", `/api/services/${id}/logs?lines=50`);
        return (
          logs.status === 200 &&
          Array.isArray(logs.json.lines) &&
          logs.json.lines.includes("svc-started") &&
          logs.json.lines.includes("[stderr] svc-err")
        );
      });
      const logs = await j("GET", `/api/services/${id}/logs`);
      expect(logs.status).toBe(200);
      expect(logs.json.serviceId).toBe(id);
      expect(logs.json.total).toBeGreaterThanOrEqual(2);
      const restarted = await j("POST", `/api/services/${id}/restart`);
      expect(restarted.status).toBe(200);
      expect(restarted.json.status).toBe("running");
      const stopped = await j("POST", `/api/services/${id}/stop`);
      expect(stopped.status).toBe(200);
      expect(stopped.json).toMatchObject({ status: "stopped", pid: null });
      const afterLogs = await j("GET", `/api/services/${id}/logs?lines=500`);
      expect(afterLogs.status).toBe(200);
      expect(afterLogs.json.lines).toEqual(expect.arrayContaining(["svc-started", "[stderr] svc-err"]));

      expect((await j("POST", "/api/services", { name: "bad", command: "" })).status).toBe(400);
      for (const suffix of ["missing/start", "missing/stop", "missing/restart"]) {
        expect((await j("POST", `/api/services/${suffix}`)).status).toBe(404);
      }
      expect((await j("GET", "/api/services/missing/logs")).status).toBe(404);
      expect((await j("PATCH", "/api/services/missing", { name: "x" })).status).toBe(404);
      expect((await j("DELETE", "/api/services/missing")).status).toBe(404);
      expect((await j("DELETE", `/api/services/${id}`)).status).toBe(204);
      expect((await j("GET", `/api/services/${id}/logs`)).status).toBe(404);
      expect((await j("GET", "/api/services")).json.find((s: any) => s.id === id)).toBeUndefined();
    });
  });

  it("GET /api/ports returns an honest listening-ports list", async () => {
    await withBackend(async ({ j }) => {
      const res = await j("GET", "/api/ports");
      expect(res.status).toBe(200);
      expect(Array.isArray(res.json.ports)).toBe(true);
      for (const p of res.json.ports) {
        expect(Number.isInteger(p.port)).toBe(true);
        expect(typeof p.bind).toBe("string");
        expect(["tcp", "tcp6"]).toContain(p.protocol);
        expect(typeof p.isSelf).toBe("boolean");
        expect(p.pid === null || Number.isInteger(p.pid)).toBe(true);
        expect(p.processName === null || typeof p.processName === "string").toBe(true);
        expect(p.serviceId === null || typeof p.serviceId === "string").toBe(true);
        expect(p.serviceName === null || typeof p.serviceName === "string").toBe(true);
        expect(p.url === null || typeof p.url === "string").toBe(true);
      }
    });
  });

  it("schedule routes validate cron/runAt, run-now updates state, broadcasts WS events, and keeps disabled one-time tasks disabled", async () => {
    await withBackend(async ({ base, j }) => {
      const ws = new WebSocket(base.replace("http", "ws") + "/ws");
      const triggered: any[] = [];
      ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "schedule_triggered") triggered.push(m);
      });
      await new Promise<void>((res) => ws.on("open", () => res()));
      try {
        const cron = await j("POST", "/api/schedules", {
          name: "cron-task",
          prompt: "run cron",
          cronExpression: "*/5 * * * *",
        });
        expect(cron.status).toBe(201);
        expect(cron.json).toMatchObject({
          name: "cron-task",
          prompt: "run cron",
          cronExpression: "*/5 * * * *",
          runAt: null,
          enabled: true,
          lastRunAt: null,
          lastStatus: null,
          lastError: null,
        });
        expect(typeof cron.json.nextRunAt).toBe("number");
        expect(cron.json.nextRunAt).toBeGreaterThan(Date.now() - 1000);
        const onceAt = Date.now() + 60_000;
        const once = await j("POST", "/api/schedules", {
          name: "once-task",
          prompt: "run once",
          runAt: onceAt,
        });
        expect(once.status).toBe(201);
        expect(once.json).toMatchObject({
          cronExpression: null,
          runAt: onceAt,
          nextRunAt: onceAt,
          enabled: true,
        });
        expect(
          (await j("POST", "/api/schedules", { name: "bad-cron", prompt: "x", cronExpression: "not a cron" })).status,
        ).toBe(400);
        expect((await j("POST", "/api/schedules", { name: "neither", prompt: "x" })).status).toBe(400);
        expect(
          (await j("POST", "/api/schedules", {
            name: "both",
            prompt: "x",
            cronExpression: "* * * * *",
            runAt: onceAt,
          })).status,
        ).toBe(400);
        expect((await j("GET", "/api/schedules")).json.map((s: any) => s.id)).toEqual(
          expect.arrayContaining([cron.json.id, once.json.id]),
        );

        const runCron = await j("POST", `/api/schedules/${cron.json.id}/run-now`);
        expect(runCron.status).toBe(200);
        expect(runCron.json.ok).toBe(true);
        expect(runCron.json.lastStatus).toBe("ok");
        expect(runCron.json.lastError).toBeNull();
        expect(typeof runCron.json.lastRunAt).toBe("number");
        expect(runCron.json.enabled).toBe(true);
        expect(runCron.json.nextRunAt).toBeGreaterThan(runCron.json.lastRunAt);
        await waitFor(() => triggered.some((e) => e.taskId === cron.json.id));
        const evt = triggered.find((e) => e.taskId === cron.json.id);
        expect(evt).toMatchObject({
          type: "schedule_triggered",
          taskId: cron.json.id,
          name: "cron-task",
          threadId: null,
          prompt: "run cron",
        });
        expect(typeof evt.at).toBe("number");

        const patched = await j("PATCH", `/api/schedules/${once.json.id}`, { enabled: false });
        expect(patched.status).toBe(200);
        expect(patched.json).toMatchObject({ enabled: false, nextRunAt: null });
        const runDisabled = await j("POST", `/api/schedules/${once.json.id}/run-now`);
        expect(runDisabled.status).toBe(200);
        expect(runDisabled.json.ok).toBe(true);
        expect(runDisabled.json.enabled).toBe(false);
        expect(runDisabled.json.nextRunAt).toBeNull();
        expect(typeof runDisabled.json.lastRunAt).toBe("number");
        expect(
          (await j("PATCH", `/api/schedules/${cron.json.id}`, { cronExpression: "bogus" })).status,
        ).toBe(400);
        expect((await j("PATCH", "/api/schedules/missing", { enabled: false })).status).toBe(404);
        expect((await j("POST", "/api/schedules/missing/run-now")).status).toBe(404);
        expect((await j("DELETE", `/api/schedules/${cron.json.id}`)).status).toBe(204);
        expect((await j("DELETE", "/api/schedules/missing")).status).toBe(404);
        expect((await j("GET", "/api/schedules")).json.map((s: any) => s.id)).not.toContain(cron.json.id);
      } finally {
        ws.close();
      }
    });
  });

  it("detached terminal REST routes work and terminal WS attachment survives socket close", async () => {
    await withBackend(async ({ base, j, dir }) => {
      const cwd = join(dir, "term-cwd");
      mkdirSync(cwd, { recursive: true });
      const created = await j("POST", "/api/terminals", { cwd, cols: 100, rows: 30 });
      expect(created.status).toBe(201);
      expect(created.json.id).toBe(created.json.termId);
      expect(created.json).toMatchObject({
        projectId: null,
        threadId: null,
        cols: 100,
        rows: 30,
        alive: true,
      });
      expect(typeof created.json.pid).toBe("number");
      const termId = created.json.id;
      const dup = await j("POST", "/api/terminals", { cwd, termId });
      expect(dup.status).toBe(409);
      expect((await j("POST", "/api/terminals", { cwd, termId: "bad\u0000id" })).status).toBe(400);
      expect((await j("POST", "/api/terminals", { cols: 1 })).status).toBe(400);
      const list = await j("GET", "/api/terminals");
      expect(list.json.map((t: any) => t.id)).toContain(termId);

      const sent = await j("POST", `/api/terminals/${termId}/input`, { data: "echo REST_OK\n" });
      expect(sent.status).toBe(200);
      expect(sent.json).toEqual({ ok: true });
      await waitFor(async () => {
        const rec = await j("GET", `/api/terminals/${termId}`);
        return rec.status === 200 && typeof rec.json.scrollback === "string" && rec.json.scrollback.includes("REST_OK");
      });
      const resized = await j("POST", `/api/terminals/${termId}/resize`, { cols: 120, rows: 40 });
      expect(resized.status).toBe(200);
      expect(resized.json).toEqual({ ok: true, cols: 120, rows: 40 });
      const rec = await j("GET", `/api/terminals/${termId}`);
      expect(rec.json).toMatchObject({ cols: 120, rows: 40, alive: true });
      expect((await j("POST", `/api/terminals/${termId}/resize`, { cols: 1, rows: 40 })).status).toBe(400);
      expect((await j("POST", "/api/terminals/missing/input", { data: "x" })).status).toBe(404);
      expect((await j("POST", "/api/terminals/missing/resize", { cols: 80, rows: 24 })).status).toBe(404);
      expect((await j("GET", "/api/terminals/missing")).status).toBe(404);
      expect((await j("DELETE", "/api/terminals/missing")).status).toBe(404);

      const ws = new WebSocket(base.replace("http", "ws") + "/ws");
      const outputs: any[] = [];
      ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "terminal_output") outputs.push(m);
      });
      await new Promise<void>((res) => ws.on("open", () => res()));
      ws.send(JSON.stringify({ type: "terminal_open", termId }));
      await sleep(50);
      ws.send(JSON.stringify({ type: "terminal_input", termId, data: "echo WS_ATTACH_OK\n" }));
      await waitFor(() => outputs.some((o) => o.termId === termId && o.data.includes("WS_ATTACH_OK")));
      ws.send(JSON.stringify({ type: "terminal_resize", termId, cols: 90, rows: 25 }));
      await waitFor(async () => {
        const r = await j("GET", `/api/terminals/${termId}`);
        return r.json.cols === 90 && r.json.rows === 25;
      });
      await new Promise<void>((res) => {
        ws.once("close", () => res());
        ws.close();
      });
      await sleep(100);
      const aliveAfter = await j("GET", `/api/terminals/${termId}`);
      expect(aliveAfter.status).toBe(200);
      expect(aliveAfter.json.alive).toBe(true);
      expect(aliveAfter.json.scrollback).toContain("WS_ATTACH_OK");

      expect((await j("DELETE", `/api/terminals/${termId}`)).status).toBe(204);
      expect((await j("GET", `/api/terminals/${termId}`)).status).toBe(404);
      expect((await j("DELETE", `/api/terminals/${termId}`)).status).toBe(404);
      expect((await j("POST", `/api/terminals/${termId}/input`, { data: "x" })).status).toBe(404);
      expect((await j("POST", `/api/terminals/${termId}/resize`, { cols: 80, rows: 24 })).status).toBe(404);
    });
  });

  it("POST /api/profiles/:id/login-pty enforces LoginStartSchema and bridge.loginCommandSpec", async () => {
    const d = mkdtempSync(join(tmpdir(), "nc-login-pty-"));
    const db = openDb(join(d, "app.db"));
    const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
    const ptyBridge: any = {
      harnessId: "opencode",
      displayName: "OpenCode Fake",
      capabilities: () => ({ manualCompaction: false, contextUsage: false, fork: false, editMessage: false }),
      authMethods: () => [{ id: "oauth_cli", label: "OAuth", kind: "oauth_cli", interactivePty: true }],
      startLogin: () => { throw new Error("unused"); },
      loginCommandSpec: (_profile: any, opts?: { target?: string; method?: string }) => ({
        command: process.execPath,
        args: ["-e", `console.log("PTY_LOGIN:" + ${JSON.stringify(opts?.target ?? "default")}); process.exit(0);`],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        cwd: d,
      }),
      discover: async () => ({ authenticated: true, models: [], quota: null }),
      openSession: async () => { throw new Error("unused"); },
    };
    const plainBridge: any = {
      harnessId: "mock",
      displayName: "No PTY",
      capabilities: () => ({ manualCompaction: false, contextUsage: false, fork: false, editMessage: false }),
      authMethods: () => [{ id: "oauth_cli", label: "OAuth", kind: "oauth_cli" }],
      startLogin: () => { throw new Error("unused"); },
      discover: async () => ({ authenticated: false, models: [], quota: null }),
      openSession: async () => { throw new Error("unused"); },
    };
    const ctx = await buildApp({
      repos: createRepositories(db),
      secretStore: ss,
      bridges: { opencode: ptyBridge, mock: plainBridge },
      noodlecupHome: d,
      allowMock: true,
    });
    try {
      const repos = createRepositories(db);
      const unsupported = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "oauth_cli", credentialDir: d });
      const supported = repos.profiles.create({ harnessId: "opencode", name: "oc", authMethod: "oauth_cli", credentialDir: d });

      const rUnsupported = await ctx.app.inject({
        method: "POST",
        url: `/api/profiles/${unsupported.id}/login-pty`,
        payload: {},
      });
      expect(rUnsupported.statusCode).toBe(400);

      const rFlagInjection = await ctx.app.inject({
        method: "POST",
        url: `/api/profiles/${supported.id}/login-pty`,
        payload: { target: "--help" },
      });
      expect(rFlagInjection.statusCode).toBe(400);

      const rNullByte = await ctx.app.inject({
        method: "POST",
        url: `/api/profiles/${supported.id}/login-pty`,
        payload: { method: "oauth\0bad" },
      });
      expect(rNullByte.statusCode).toBe(400);

      const rOk = await ctx.app.inject({
        method: "POST",
        url: `/api/profiles/${supported.id}/login-pty`,
        payload: { target: "anthropic" },
      });
      expect(rOk.statusCode).toBe(201);
      const body = rOk.json();
      expect(typeof body.termId).toBe("string");
      expect(body.profileId).toBe(supported.id);
      expect(body.env).toBeUndefined();
      // Verify /login also rejects unsafe payloads with 400.
      const rLoginBad = await ctx.app.inject({
        method: "POST",
        url: `/api/profiles/${supported.id}/login`,
        payload: { target: "--help" },
      });
      expect(rLoginBad.statusCode).toBe(400);
    } finally {
      await ctx.close();
      db.close();
      rmSync(d, { recursive: true, force: true });
    }
  });
});
