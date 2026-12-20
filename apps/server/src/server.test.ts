import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import WebSocket from "ws";
import { openDb, createRepositories } from "@noodlecup/db";
import { buildApp, type BuiltApp } from "./app.js";
import { createSecretStore } from "./secrets/store.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean | Promise<boolean>, ms = 10000): Promise<void> {
  const start = Date.now();
  while (!(await fn())) { if (Date.now() - start > ms) throw new Error("waitFor timeout"); await sleep(20); }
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

  it("GET /api/threads/:id/context, compact, reset-context with the mock bridge", async () => {
    const t = await j("POST", "/api/threads", { projectId, profileId, title: "Ctx" });
    expect(t.status).toBe(201);
    const tid = t.json.id;

    // Context before any session: no session row yet.
    const before = await j("GET", `/api/threads/${tid}/context`);
    expect(before.status).toBe(200);
    expect(before.json.profileId).toBe(profileId);
    expect(before.json.capabilities.manualCompaction).toBe(true);
    expect(before.json.harnessSessionId).toBeNull();

    // One turn: mock emits context_usage, persisted onto thread_sessions only.
    const send = await j("POST", `/api/threads/${tid}/messages`, { text: "fill context" });
    expect(send.status).toBe(202);
    await waitFor(async () => (await j("GET", `/api/threads/${tid}/context`)).json.usedTokens !== null);
    const ctx = await j("GET", `/api/threads/${tid}/context`);
    expect(ctx.json.harnessSessionId).toBe("mock-session");
    expect(ctx.json.usedTokens).toBeGreaterThan(0);
    expect(ctx.json.limitTokens).toBeGreaterThan(0);
    expect(ctx.json.usedPct).toBeGreaterThanOrEqual(0);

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
    const reset = await j("POST", `/api/threads/${tid}/reset-context`, { withHandoff: false });
    expect(reset.status).toBe(200);
    const ctx3 = await j("GET", `/api/threads/${tid}/context`);
    expect(ctx3.json.harnessSessionId).toBeNull();
    expect(ctx3.json.usedTokens).toBeNull();
    const events3 = await j("GET", `/api/threads/${tid}/events?afterSeq=0`);
    expect(events3.json.some((e: any) => e.type === "user_message")).toBe(true);
    expect(events3.json.some((e: any) => e.type === "compaction")).toBe(true);

    // 404s
    expect((await j("GET", `/api/threads/nope/context`)).status).toBe(404);
    expect((await j("POST", `/api/threads/nope/compact`, {})).status).toBe(404);
    expect((await j("POST", `/api/threads/nope/reset-context`, {})).status).toBe(404);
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
});
