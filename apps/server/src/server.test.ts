import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import WebSocket from "ws";
import { openDb, createRepositories } from "@noodlecup/db";
import { buildApp, type BuiltApp } from "./app.js";
import { createSecretStore } from "./secrets/store.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, ms = 10000): Promise<void> {
  const start = Date.now();
  while (!fn()) { if (Date.now() - start > ms) throw new Error("waitFor timeout"); await sleep(20); }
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
});
