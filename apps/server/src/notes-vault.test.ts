import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, createRepositories } from "@noodlecup/db";
import { buildApp, type BuiltApp } from "./app.js";
import { createSecretStore } from "./secrets/store.js";

describe("notes + vault REST routes", () => {
  let dir: string;
  let built: BuiltApp;
  let base: string;
  let projectId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "nc-notes-vault-"));
    const db = openDb(join(dir, "app.db"));
    const repos = createRepositories(db);
    const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
    built = await buildApp({ repos, secretStore, noodlecupHome: dir, allowMock: true, sessionIdleMs: 0 });
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = built.app.server.address() as any;
    base = `http://127.0.0.1:${addr.port}`;
    const proj = repos.projects.create({ name: "NV", rootPath: join(dir, "proj") });
    projectId = proj.id;
    mkdirSync(join(dir, "proj", "docs"), { recursive: true });
    writeFileSync(join(dir, "proj", "docs", "guide.md"), "# Guide\n\nhello vault\n");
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

  it("notes CRUD over REST with filters", async () => {
    const created = await j("POST", "/api/notes", {
      title: "First", body: "hello notes", tags: ["demo"], projectId,
    });
    expect(created.status).toBe(201);
    expect(created.json.title).toBe("First");
    const id = created.json.id as string;

    const list = await j("GET", `/api/notes?projectId=${projectId}`);
    expect(list.status).toBe(200);
    expect(list.json.map((n: any) => n.id)).toContain(id);

    const searched = await j("GET", "/api/notes?q=HELLO");
    expect(searched.json.map((n: any) => n.id)).toContain(id);

    const badProject = await j("POST", "/api/notes", { title: "x", projectId: "missing" });
    expect(badProject.status).toBe(404);

    const checklist = await j("POST", "/api/notes", {
      kind: "checklist",
      checklistItems: [{ id: "a", text: "one", done: false }],
    });
    expect(checklist.status).toBe(201);
    const patched = await j("PATCH", `/api/notes/${checklist.json.id}`, {
      checklistItems: [{ id: "a", text: "one", done: true }],
      pinned: true,
    });
    expect(patched.json.checklistItems[0].done).toBe(true);
    expect(patched.json.pinned).toBe(true);

    const archived = await j("PATCH", `/api/notes/${id}`, { archived: true });
    expect(archived.json.archived).toBe(true);
    const archivedList = await j("GET", "/api/notes?archived=true");
    expect(archivedList.json.map((n: any) => n.id)).toContain(id);
    const activeList = await j("GET", "/api/notes");
    expect(activeList.json.map((n: any) => n.id)).not.toContain(id);

    const del = await j("DELETE", `/api/notes/${id}`);
    expect(del.status).toBe(204);
    const delAgain = await j("DELETE", `/api/notes/${id}`);
    expect(delAgain.status).toBe(404);
  });

  it("vault tree/file/write/archive/restore/delete over REST", async () => {
    const put = await j("PUT", "/api/vault/file", {
      source: "vault", path: "ideas/one.md", content: "# One\n\n[[two]] link\n",
    });
    expect(put.status).toBe(200);
    expect(put.json.words).toBeGreaterThan(0);

    const tree = await j("GET", "/api/vault/tree?source=vault");
    expect(tree.status).toBe(200);
    expect(JSON.stringify(tree.json)).toContain("ideas/one.md");

    const file = await j("GET", "/api/vault/file?source=vault&path=ideas/one.md");
    expect(file.json.content).toContain("# One");

    const traversal = await j("GET", "/api/vault/file?source=vault&path=..%2Fescape.md");
    expect(traversal.status).toBe(403);

    const archived = await j("POST", "/api/vault/archive", { source: "vault", path: "ideas/one.md" });
    expect(archived.status).toBe(200);
    expect(archived.json.path).toBe("vault/ideas/one.md");

    const restored = await j("POST", "/api/vault/restore", { path: "vault/ideas/one.md" });
    expect(restored.status).toBe(200);
    expect(restored.json.path).toBe("ideas/one.md");

    const del = await j("DELETE", "/api/vault/file?source=vault&path=ideas/one.md");
    expect(del.status).toBe(204);
  });

  it("project-docs archive requires confirmation over REST", async () => {
    const denied = await j("POST", "/api/vault/archive", {
      source: "project-docs", path: "guide.md", projectId,
    });
    expect(denied.status).toBe(400);
    const ok = await j("POST", "/api/vault/archive", {
      source: "project-docs", path: "guide.md", projectId, confirm: true,
    });
    expect(ok.status).toBe(200);
    expect(existsSync(join(dir, "proj", "docs", "guide.md"))).toBe(false);
  });
});
