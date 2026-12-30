import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepositories, openDb } from "@noodlecup/db";
import { buildApp } from "./app.js";
import { createSecretStore } from "./secrets/store.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-tracka-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}
function makeRepo(): string {
  const dir = tempDir("nc-tracka-repo-");
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.email", "test@test.local");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "index.ts"), "export const hello = 1;\n");
  mkdirSync(join(dir, "node_modules/pkg"), { recursive: true });
  writeFileSync(join(dir, "node_modules/pkg/index.js"), "ignored\n");
  git(dir, "add", "index.ts");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function makeHarness() {
  const home = tempDir("nc-tracka-home-");
  const repo = makeRepo();
  const db = openDb(":memory:");
  const repos = createRepositories(db);
  const ss = await createSecretStore({ backend: "encrypted-file", homeDir: home });
  const built = await buildApp({ repos, secretStore: ss, noodlecupHome: home, allowMock: true });
  const prof = repos.profiles.create({
    harnessId: "mock",
    name: "Mock",
    authMethod: "api_key",
    envVarName: "MOCK_API_KEY",
    credentialDir: join(home, "prof"),
  });
  const proj = repos.projects.create({ name: "TrackA", rootPath: repo });
  const thread = repos.threads.create({ projectId: proj.id, profileId: prof.id, title: "Main" });
  return { home, repo, db, repos, app: built.app, built, prof, proj, thread };
}

describe("Track A integration routes", () => {
  it("supports attachments upload/list/download and enforces MIME allowlist", async () => {
    const h = await makeHarness();
    try {
      const dataBase64 = Buffer.from("hello attachment").toString("base64");
      const up = await h.app.inject({
        method: "POST",
        url: `/api/threads/${h.thread.id}/attachments`,
        payload: { name: "note.txt", mimeType: "text/plain", dataBase64 },
      });
      expect(up.statusCode).toBe(201);
      const att = up.json();
      expect(att.kind).toBe("file");
      expect(att.url).toBe(`/api/threads/${h.thread.id}/attachments/${att.id}`);

      const list = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/attachments` });
      expect(list.statusCode).toBe(200);
      expect(list.json()).toHaveLength(1);

      const dl = await h.app.inject({ method: "GET", url: att.url });
      expect(dl.statusCode).toBe(200);
      expect(dl.headers["x-content-type-options"]).toBe("nosniff");
      expect(dl.body).toBe("hello attachment");

      const badMime = await h.app.inject({
        method: "POST",
        url: `/api/threads/${h.thread.id}/attachments`,
        payload: { name: "evil.exe", mimeType: "application/x-msdownload", dataBase64 },
      });
      expect(badMime.statusCode).toBe(400);
    } finally {
      await h.built.close();
      h.db.close();
    }
  });

  it("returns null stats until real usage events exist, then aggregates honestly", async () => {
    const h = await makeHarness();
    try {
      const empty = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/stats` });
      expect(empty.statusCode).toBe(200);
      expect(empty.json()).toEqual({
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

      h.repos.threadEvents.append(h.thread.id, "local-user", {
        type: "usage",
        inputTokens: 120,
        outputTokens: 45,
        costUsd: 0.0025,
      });
      h.repos.threadEvents.append(h.thread.id, "local-user", {
        type: "usage",
        inputTokens: 80,
        outputTokens: 15,
      });
      h.repos.threadSessions.upsert({ threadId: h.thread.id, profileId: h.prof.id, harnessSessionId: "s-stats" });
      h.repos.threadSessions.updateUsage(h.thread.id, h.prof.id, {
        usedTokens: 260,
        limitTokens: 1000,
        usedPct: 26,
      });

      const real = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/stats` });
      expect(real.statusCode).toBe(200);
      const body = real.json();
      expect(body.inputTokens).toBe(200);
      expect(body.outputTokens).toBe(60);
      expect(body.reasoningTokens).toBeNull();
      expect(body.cacheReadTokens).toBeNull();
      expect(body.cacheWriteTokens).toBeNull();
      expect(body.costUsd).toBeCloseTo(0.0025, 6);
      expect(body.contextUsedTokens).toBe(260);
      expect(body.contextLimitTokens).toBe(1000);
      expect(body.contextUsedPct).toBe(26);
    } finally {
      await h.built.close();
      h.db.close();
    }
  });

  it("serves skills discovery, prompts CRUD, queue CRUD, thread export, and bounded project files", async () => {
    const h = await makeHarness();
    try {
      // Seed a workspace skill.
      const skillDir = join(h.repo, ".agents/skills/demo");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "---\nname: demo-skill\ndescription: Demo skill\n---\nBody\n");

      const skills = await h.app.inject({ method: "GET", url: `/api/skills?projectId=${h.proj.id}` });
      expect(skills.statusCode).toBe(200);
      expect(skills.json().some((s: any) => s.name === "demo-skill")).toBe(true);

      // Prompts CRUD.
      const pCreate = await h.app.inject({
        method: "POST",
        url: "/api/prompts",
        payload: { title: "Review", content: "Check bugs" },
      });
      expect(pCreate.statusCode).toBe(201);
      const pId = pCreate.json().id;
      const pList = await h.app.inject({ method: "GET", url: "/api/prompts" });
      expect(pList.json().some((p: any) => p.id === pId)).toBe(true);
      const pPatch = await h.app.inject({
        method: "PATCH",
        url: `/api/prompts/${pId}`,
        payload: { title: "Deep Review" },
      });
      expect(pPatch.json().title).toBe("Deep Review");
      const pDel = await h.app.inject({ method: "DELETE", url: `/api/prompts/${pId}` });
      expect(pDel.statusCode).toBe(204);

      // Queue CRUD.
      const qAdd = await h.app.inject({
        method: "POST",
        url: `/api/threads/${h.thread.id}/queue`,
        payload: { text: "Next message" },
      });
      expect(qAdd.statusCode).toBe(201);
      const qId = qAdd.json().id;
      const qList = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/queue` });
      expect(qList.json()).toHaveLength(1);
      const qDel = await h.app.inject({ method: "DELETE", url: `/api/threads/${h.thread.id}/queue/${qId}` });
      expect(qDel.statusCode).toBe(204);

      // Export md & json.
      h.repos.threadEvents.append(h.thread.id, "local-user", {
        type: "user_message",
        text: "Hello Noodlecup",
      });
      const md = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/export?format=md` });
      expect(md.statusCode).toBe(200);
      expect(md.headers["content-disposition"]).toContain("attachment");
      expect(md.body).toContain("Hello Noodlecup");
      const js = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/export?format=json` });
      expect(js.statusCode).toBe(200);
      expect(JSON.parse(js.body).thread.id).toBe(h.thread.id);

      // Project files skips node_modules and filters by query.
      const files = await h.app.inject({ method: "GET", url: `/api/projects/${h.proj.id}/files?q=index` });
      expect(files.statusCode).toBe(200);
      expect(files.json().files).toContain("index.ts");
      expect(files.json().files.some((f: string) => f.includes("node_modules"))).toBe(false);
    } finally {
      await h.built.close();
      h.db.close();
    }
  });

  it("supports safe git stage/unstage/commit and rejects empty commits", async () => {
    const h = await makeHarness();
    try {
      writeFileSync(join(h.repo, "index.ts"), "export const hello = 2;\n");

      const emptyCommit = await h.app.inject({
        method: "POST",
        url: `/api/projects/${h.proj.id}/git/commit`,
        payload: { message: "nothing staged" },
      });
      expect(emptyCommit.statusCode).toBe(400);

      const stage = await h.app.inject({
        method: "POST",
        url: `/api/projects/${h.proj.id}/git/stage`,
        payload: { paths: ["index.ts"] },
      });
      expect(stage.statusCode).toBe(200);
      expect(stage.json().dirty).toBe(true);
      const diffStaged = await h.app.inject({ method: "GET", url: `/api/projects/${h.proj.id}/git/diff` });
      expect(diffStaged.json().files.some((f: any) => f.path === "index.ts" && f.staged === true)).toBe(true);

      const unstage = await h.app.inject({
        method: "POST",
        url: `/api/projects/${h.proj.id}/git/unstage`,
        payload: { paths: ["index.ts"] },
      });
      expect(unstage.statusCode).toBe(200);
      const diffUnstaged = await h.app.inject({ method: "GET", url: `/api/projects/${h.proj.id}/git/diff` });
      expect(diffUnstaged.json().files.some((f: any) => f.path === "index.ts" && f.staged === true)).toBe(false);

      await h.app.inject({
        method: "POST",
        url: `/api/projects/${h.proj.id}/git/stage`,
        payload: { all: true },
      });
      const commit = await h.app.inject({
        method: "POST",
        url: `/api/projects/${h.proj.id}/git/commit`,
        payload: { message: "bump hello" },
      });
      expect(commit.statusCode).toBe(200);
      expect(commit.json().hash).toMatch(/^[0-9a-f]{7,40}$/);
    } finally {
      await h.built.close();
      h.db.close();
    }
  });

  it("exposes tickets, locks, handovers, checkpoints, and conflict radar routes", async () => {
    const h = await makeHarness();
    try {
      const tCreate = await h.app.inject({
        method: "POST",
        url: "/api/tickets",
        payload: { projectId: h.proj.id, task: "Wire M0", type: "feature", criteria: ["green"] },
      });
      expect(tCreate.statusCode).toBe(201);
      const tId = tCreate.json().id;

      const tGet = await h.app.inject({ method: "GET", url: `/api/tickets/${tId}` });
      expect(tGet.statusCode).toBe(200);
      expect(tGet.json().ticket.id).toBe(tId);

      const locks = await h.app.inject({ method: "GET", url: `/api/locks?projectId=${h.proj.id}` });
      expect(locks.statusCode).toBe(200);
      const handovers = await h.app.inject({ method: "GET", url: `/api/handovers?projectId=${h.proj.id}` });
      expect(handovers.statusCode).toBe(200);
      const ckpts = await h.app.inject({ method: "GET", url: `/api/threads/${h.thread.id}/checkpoints` });
      expect(ckpts.statusCode).toBe(200);
      const conflicts = await h.app.inject({ method: "GET", url: `/api/projects/${h.proj.id}/git/conflicts` });
      expect(conflicts.statusCode).toBe(200);
      expect(conflicts.json().pairs).toEqual([]);
    } finally {
      await h.built.close();
      h.db.close();
    }
  });
});
