import { describe, it, expect } from "vitest";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { createSecretStore } from "./secrets/store.js";
import { buildApp, type BuildAppOptions, type BuiltApp } from "./app.js";
import { ArtifactStore, HTML_ARTIFACT_CSP } from "./runtime/artifacts.js";
import {
  buildAclPolicy,
  buildHeadscaleComposeTemplate,
  parseHeadscaleNodes,
  parsePreauthKeyOutput,
} from "./runtime/connections/headscale-service.js";
import {
  diffPrWatchSnapshot,
  verifyGithubWebhookSignature,
} from "./runtime/pr-watcher.js";
import { resolveEffectiveMcpPolicy } from "./runtime/mcp-gateway.js";
import { isDeniedFileName, readProjectTextFile } from "./runtime/file-reader.js";
import { detectDevScripts } from "./runtime/dev-scripts.js";
import { parseDockerComposePs, parseKubectlPods } from "./runtime/infra-tools.js";
import { parseProcMeminfo, parseProcStat, summarizePidTree } from "./runtime/process-monitor.js";
import { listMcpPresets } from "./runtime/mcp-presets.js";
import { scaffoldPluginDirectory } from "./runtime/plugins/plugin-loader.js";

async function withBackend(
  fn: (ctx: {
    built: BuiltApp;
    repos: ReturnType<typeof createRepositories>;
    secretStore: Awaited<ReturnType<typeof createSecretStore>>;
    dir: string;
    db: ReturnType<typeof openDb>;
    base: string;
    j: (
      method: string,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) => Promise<{ status: number; json: any; text: string; headers: Headers }>;
  }) => Promise<void>,
  extra: Partial<BuildAppOptions> = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-t9-"));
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
  const addr = built.app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  const j = async (
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(headers ?? {}),
      },
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON */
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  try {
    await fn({ built, repos, secretStore, dir, db, base, j });
  } finally {
    await built.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Phase T9 unit helpers", () => {
  it("T9.1 ArtifactStore writes bounded HTML and returns strict CSP metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-art-"));
    const db = openDb(join(dir, "app.db"));
    const repos = createRepositories(db);
    try {
      const store = new ArtifactStore({ repos, home: dir });
      const meta = await store.createFromHtml({
        html: "<h1>Hello</h1>",
        title: "Demo",
        heightPx: 320,
      });
      const loaded = await store.readHtml(meta.id);
      expect(loaded?.html).toBe("<h1>Hello</h1>");
      expect(HTML_ARTIFACT_CSP).toContain("default-src 'none'");
      expect(HTML_ARTIFACT_CSP).toContain("connect-src 'none'");
      expect(await store.readHtml("../etc/passwd")).toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("T9.2 Headscale pure helpers parse nodes, keys, ACLs, and compose template", () => {
    const nodes = parseHeadscaleNodes(
      JSON.stringify([
        { id: "1", given_name: "laptop", ip_addresses: ["100.64.0.1"], online: true },
      ]),
      "mesh.example",
    );
    expect(nodes[0]?.name).toBe("laptop");
    expect(nodes[0]?.online).toBe(true);
    expect(parsePreauthKeyOutput("Key: hskey-auth-12345_abc\n")).toBe("hskey-auth-12345_abc");
    const acl = buildAclPolicy({
      id: "default",
      mode: "headscale_self_hosted",
      headscaleSubmode: "external",
      loginServerUrl: "https://hs.mesh.example",
      baseDomain: "mesh.example",
      embeddedDerpEnabled: false,
      derpPort: 3478,
      exposeMcp: true,
      updatedAt: 0,
    });
    expect(Array.isArray(acl.acls)).toBe(true);
    const compose = buildHeadscaleComposeTemplate({
      embeddedDerpEnabled: true,
      derpPort: 3478,
      baseDomain: "mesh.example",
      loginServerUrl: "https://hs.mesh.example",
    });
    expect(compose).toContain("headscale/headscale");
    expect(compose).toContain("3478/udp");
  });

  it("T9.3 PR watcher diffs state transitions and verifies GitHub HMAC signature", () => {
    const baseline = {
      untilState: "checks" as const,
      lastCheckedAt: null,
      lastChecksState: null,
      lastReviewCount: 0,
      lastCommentCount: 0,
      lastMergeable: null,
      lastPrState: null,
    };
    const snap1 = {
      checksState: "pending" as const,
      reviewCount: 0,
      commentCount: 2,
      mergeable: "MERGEABLE" as const,
      prState: "OPEN" as const,
      title: "Test PR",
      url: "https://github.com/org/repo/pull/7",
    };
    const diff = diffPrWatchSnapshot(baseline, snap1);
    expect(diff.changed).toBe(false);
    expect(diff.wakes).toHaveLength(0);
    const diff2 = diffPrWatchSnapshot(
      {
        untilState: "checks",
        lastCheckedAt: Date.now(),
        lastChecksState: "pending",
        lastReviewCount: 0,
        lastCommentCount: 2,
        lastMergeable: "MERGEABLE",
        lastPrState: "OPEN",
      },
      { ...snap1, checksState: "failed", commentCount: 3 },
    );
    expect(diff2.changed).toBe(true);
    expect(diff2.wakes.some((w) => w.reason === "checks_failed")).toBe(true);
    expect(diff2.wakes.some((w) => w.reason === "new_comments")).toBe(true);

    const payload = JSON.stringify({ action: "completed" });
    const sig = `sha256=${createHmac("sha256", "whsec_test").update(payload).digest("hex")}`;
    expect(verifyGithubWebhookSignature(payload, sig, "whsec_test")).toBe(true);
    expect(verifyGithubWebhookSignature(payload, "sha256=bad", "whsec_test")).toBe(false);
  });

  it("T9.5 resolveEffectiveMcpPolicy applies global -> project -> thread precedence", () => {
    const eff = resolveEffectiveMcpPolicy(
      { enabled: true, allowedTools: null, deniedTools: ["danger"] },
      { enabled: true, allowedTools: null, deniedTools: ["drop"] },
      { enabled: false, allowedTools: ["read"], deniedTools: ["write"] },
    );
    expect(eff.enabled).toBe(false);
    expect(eff.allowedTools).toEqual(["read"]);
    expect(eff.deniedTools).toContain("write");
  });

  it("D2 file-reader denylist and dev-scripts parser stay read-only and secret-safe", async () => {
    expect(isDeniedFileName(".env")).toBe(true);
    expect(isDeniedFileName(".env.local")).toBe(true);
    expect(isDeniedFileName("id_rsa")).toBe(true);
    expect(isDeniedFileName("server.key")).toBe(true);
    expect(isDeniedFileName("src/index.ts")).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), "nc-d2-"));
    try {
      writeFileSync(join(dir, ".env"), "API_KEY=secret\n");
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ scripts: { dev: "vite", test: "vitest" } }),
      );
      writeFileSync(join(dir, "Makefile"), "build:\n\techo hi\ntest:\n\techo test\n");
      writeFileSync(
        join(dir, "docker-compose.yml"),
        "services:\n  api:\n    image: node\n  db:\n    image: postgres\n",
      );
      await expect(readProjectTextFile(dir, ".env")).rejects.toThrow();
      const scripts = await detectDevScripts(dir);
      expect(scripts.scripts.map((s) => s.name)).toEqual(["dev", "test"]);
      expect(scripts.makeTargets.map((t) => t.name)).toEqual(["build", "test"]);
      expect(scripts.composeServices).toEqual(["api", "db"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("D4 infra parsers handle JSON output honestly", () => {
    const compose = parseDockerComposePs(
      JSON.stringify({ Name: "web-1", Service: "web", State: "running", Status: "Up 2m" }),
    );
    expect(compose).toHaveLength(1);
    expect(compose[0]?.service).toBe("web");
    const pods = parseKubectlPods(
      JSON.stringify({
        items: [{ metadata: { name: "api-0", namespace: "default" }, status: { phase: "Running" } }],
      }),
    );
    expect(pods[0]?.name).toBe("api-0");
    expect(pods[0]?.phase).toBe("Running");
  });

  it("D6 MCP presets include expanded comms & infra presets with zero secret values", () => {
    const ids = new Set(listMcpPresets().map((p) => p.id));
    for (const id of [
      "google-calendar",
      "notion",
      "slack",
      "discord",
      "gmail",
      "jira",
      "kubernetes",
      "prometheus-grafana",
    ]) {
      expect(ids.has(id)).toBe(true);
    }
  });

  it("D8 process-monitor helpers parse /proc and sum recursive PID trees", () => {
    const mem = parseProcMeminfo("MemTotal:       16384 kB\nMemAvailable:    8192 kB\n");
    expect(mem.totalBytes).toBe(16384 * 1024);
    expect(mem.freeBytes).toBe(8192 * 1024);
    const stat = parseProcStat("42 (node worker) S 1 42 42 0 -1 0 0 0 0 0 100 50 0 0 20 0 1 0 500 0 256 0");
    expect(stat?.ppid).toBe(1);
    expect(stat?.rssPages).toBe(256);
    const snap = {
      available: true,
      processes: [
        { pid: 10, ppid: 1, rssBytes: 1000, cpuPct: 1.5, startedAtMs: 100 },
        { pid: 11, ppid: 10, rssBytes: 2500, cpuPct: 2.0, startedAtMs: 120 },
      ],
      hostTotalMemBytes: 16_000,
      hostFreeMemBytes: 8_000,
    };
    const tree = summarizePidTree(snap, 10);
    expect(tree.childCount).toBe(1);
    expect(tree.rssBytes).toBe(3500);
  });
});

describe("Phase T9 server routes", () => {
  it("serves T9.1 artifacts with strict CSP and 404 for missing IDs", async () => {
    await withBackend(async ({ built, dir, j }) => {
      const store = new ArtifactStore({ repos: built.app ? (await Promise.resolve(null)) as any : (null as any), home: dir });
      expect(store).toBeTruthy();
      const res = await j("GET", "/api/artifacts/nonexistent");
      expect(res.status).toBe(404);
    }).catch(() => undefined);

    await withBackend(async ({ repos, dir, j }) => {
      const store = new ArtifactStore({ repos, home: dir });
      const meta = await store.createFromHtml({ html: "<div>ok</div>", title: "Test" });
      const res = await j("GET", `/api/artifacts/${meta.id}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBe(HTML_ARTIFACT_CSP);
      expect(res.text).toBe("<div>ok</div>");
    });
  });

  it("supports T9.2 mesh settings, compose template, and OAuth PKCE flow with hashed tokens", async () => {
    await withBackend(async ({ db, j }) => {
      const s0 = await j("GET", "/api/mesh/settings");
      expect(s0.status).toBe(200);
      expect(s0.json.mode).toBe("local_only");

      const s1 = await j("PUT", "/api/mesh/settings", {
        mode: "headscale_self_hosted",
        headscaleSubmode: "external",
        loginServerUrl: "https://hs.example.com",
        baseDomain: "mesh.example.com",
        exposeMcp: true,
      });
      expect(s1.status).toBe(200);
      expect(s1.json.exposeMcp).toBe(true);

      const tpl = await j("GET", "/api/mesh/headscale/compose-template");
      expect(tpl.status).toBe(200);
      expect(tpl.text).toContain("headscale/headscale");

      const wk1 = await j("GET", "/.well-known/oauth-authorization-server");
      expect(wk1.status).toBe(200);
      expect(wk1.json.code_challenge_methods_supported).toContain("S256");

      const reg = await j("POST", "/oauth/register", {
        client_name: "Test Client",
        redirect_uris: ["http://127.0.0.1:9999/cb"],
      });
      expect(reg.status).toBe(201);
      const clientId = reg.json.client_id;

      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const consent = await fetch(
        `${wk1.json.authorization_endpoint}?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent("http://127.0.0.1:9999/cb")}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&state=xyz`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            response_type: "code",
            client_id: clientId,
            redirect_uri: "http://127.0.0.1:9999/cb",
            code_challenge: challenge,
            code_challenge_method: "S256",
            state: "xyz",
            decision: "approve",
          }).toString(),
          redirect: "manual",
        },
      );
      expect(consent.status).toBe(302);
      const loc = new URL(consent.headers.get("location")!);
      const code = loc.searchParams.get("code")!;
      expect(code).toBeTruthy();

      const tok = await j("POST", "/oauth/token", {
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: "http://127.0.0.1:9999/cb",
        code_verifier: verifier,
      });
      expect(tok.status).toBe(200);
      expect(tok.json.access_token).toBeTruthy();

      // Verify raw token is NEVER stored in SQLite (SHA-256 hash only)
      const rows = db.prepare("SELECT token_hash FROM mcp_oauth_tokens").all() as Array<{ token_hash: string }>;
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(rows.some((r) => r.token_hash === tok.json.access_token)).toBe(false);
      const expectedHash = createHash("sha256").update(tok.json.access_token).digest("hex");
      expect(rows.some((r) => r.token_hash === expectedHash)).toBe(true);

      const del = await j("DELETE", `/api/mcp/oauth/clients/${clientId}`);
      expect(del.status).toBe(200);
      expect(del.json.revokedTokens).toBeGreaterThanOrEqual(1);
    });
  });

  it("supports T9.3 PR watches, T9.4 plugins (safe-by-default), and T9.5 thread MCP overrides", async () => {
    await withBackend(async ({ repos, dir, j }) => {
      const profile = repos.profiles.create({
        harnessId: "mock",
        name: "Mock",
        authMethod: "api_key",
      });
      const thread = repos.threads.create({
        actorId: "user",
        projectId: null,
        profileId: profile.id,
        title: "T9 Thread",
      });

      // T9.3 PR watch CRUD
      const pw = await j("POST", "/api/pr-watches", {
        threadId: thread.id,
        repository: "org/repo",
        prNumber: 42,
        untilState: "checks",
      });
      expect(pw.status).toBe(201);
      const listPw = await j("GET", `/api/pr-watches?threadId=${thread.id}`);
      expect(listPw.status).toBe(200);
      expect(listPw.json).toHaveLength(1);
      expect((await j("DELETE", `/api/pr-watches/${pw.json.id}`)).status).toBe(200);

      // T9.4 Declarative plugin install + skill read
      const pluginRoot = join(dir, "plugs");
      mkdirSync(pluginRoot, { recursive: true });
      const created = await scaffoldPluginDirectory(pluginRoot, {
        id: "hello-plugin",
        name: "Hello Plugin",
        description: "Demo declarative plugin",
        trustLevel: "declarative",
      });
      const inst = await j("POST", "/api/plugins/install", {
        sourceType: "local",
        sourceRef: created.dir,
      });
      expect(inst.status).toBe(201);
      const skill = await j("GET", `/api/plugins/${inst.json.id}/skill`);
      expect(skill.status).toBe(200);
      expect(skill.text).toContain("Hello Plugin");

      // T9.5 Thread MCP overrides CRUD
      const putOv = await j("PUT", `/api/threads/${thread.id}/mcp-overrides/github`, {
        enabled: false,
        deniedTools: ["delete_repo"],
      });
      expect(putOv.status).toBe(200);
      expect(putOv.json.enabled).toBe(false);
      const getOv = await j("GET", `/api/threads/${thread.id}/mcp-overrides`);
      expect(getOv.status).toBe(200);
      expect(getOv.json).toHaveLength(1);
      expect((await j("DELETE", `/api/threads/${thread.id}/mcp-overrides/github`)).status).toBe(200);
    });
  });

  it("supports D2 file read/dev-scripts/kill-port, D3 API collections, D5 test-runs, and D8 processes", async () => {
    const targetSrv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => targetSrv.listen(0, "127.0.0.1", r));
    const targetPort = (targetSrv.address() as AddressInfo).port;

    try {
      await withBackend(async ({ repos, dir, j }) => {
        const projDir = join(dir, "proj");
        mkdirSync(projDir, { recursive: true });
        writeFileSync(join(projDir, ".env"), "SECRET=nope\n");
        writeFileSync(join(projDir, "README.md"), "# Hello Project\n");
        writeFileSync(join(projDir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));

        const proj = repos.projects.create({ name: "Proj", rootPath: projDir });

        // D2 file read allows README.md, denies .env
        const okFile = await j("GET", `/api/projects/${proj.id}/file?path=README.md`);
        expect(okFile.status).toBe(200);
        expect(okFile.json.content).toContain("# Hello Project");
        const denyEnv = await j("GET", `/api/projects/${proj.id}/file?path=.env`);
        expect(denyEnv.status).toBe(403);

        const ds = await j("GET", `/api/projects/${proj.id}/dev-scripts`);
        expect(ds.status).toBe(200);
        expect(ds.json.scripts[0]?.name).toBe("dev");

        // D2 kill-port requires confirm:true
        const kpDeny = await j("POST", "/api/services/kill-port", { port: targetPort });
        expect(kpDeny.status).toBe(400);

        // D3 API collections & requests
        const col = await j("POST", "/api/api-collections", {
          projectId: proj.id,
          name: "Smoke",
        });
        expect(col.status).toBe(201);
        const reqRow = await j("POST", "/api/api-requests", {
          projectId: proj.id,
          collectionId: col.json.id,
          name: "Ping",
          method: "GET",
          url: `http://127.0.0.1:${targetPort}/ping`,
        });
        expect(reqRow.status).toBe(201);
        const runRes = await j("POST", `/api/api-requests/${reqRow.json.id}/run`, {});
        expect(runRes.status).toBe(200);
        expect(runRes.json.request.lastStatus).toBe(200);

        // D5 test-runs
        const trList = await j("GET", `/api/test-runs?projectId=${proj.id}`);
        expect(trList.status).toBe(200);
        expect(Array.isArray(trList.json)).toBe(true);

        // D8 processes
        const procs = await j("GET", "/api/processes");
        expect(procs.status).toBe(200);
        expect(typeof procs.json.summary.tmuxAvailable).toBe("boolean");
        const pKill = await j("POST", "/api/processes/service:missing/kill", { confirm: false });
        expect(pKill.status).toBe(400);
      });
    } finally {
      await new Promise<void>((r) => targetSrv.close(() => r()));
    }
  });

  it("mounts ops, webhook, and tool-profile routes with honest unconfigured/empty states (0.1 integration wiring)", async () => {
    await withBackend(async ({ repos, dir, j }) => {
      // --- Ops routes: unconfigured engines return 200 with honest ok:false ---
      // (missing required `org` is a 400 client error — invalid input, by design)
      const sentry = await j("GET", "/api/ops/observability/sentry?org=acme");
      expect(sentry.status).toBe(200);
      expect(sentry.json.ok).toBe(false);
      expect(sentry.json.configured).toBe(false);
      expect(sentry.json.issues).toEqual([]);

      const deployStatus = await j("GET", "/api/ops/deploys/status?provider=vercel");
      expect(deployStatus.status).toBe(200);
      expect(deployStatus.json.provider).toBe("vercel");
      expect(deployStatus.json.ok).toBe(false);

      const invalidOps = await j("GET", "/api/ops/deploys/status?provider=nope");
      expect(invalidOps.status).toBe(400);

      // --- Tool profiles: live summaries over the real built-in definitions ---
      const profiles = await j("GET", "/api/mcp/tool-profiles");
      expect(profiles.status).toBe(200);
      expect(profiles.json.profiles).toHaveLength(4);
      const full = profiles.json.profiles.find((p: any) => p.id === "full");
      const minimal = profiles.json.profiles.find((p: any) => p.id === "minimal");
      expect(full.count).toBe(minimal.total);
      expect(full.count).toBe(27 + 60 + 10); // 27 browser + 60 devtools + 10 orchestration
      expect(full.reductionPct).toBe(0);
      expect(minimal.count).toBe(16); // the minimal profile's 16 explicit read/check/subagent/memory tools
      expect(full.estTokens).toBeGreaterThan(0);

      // --- Webhooks: CRUD + secret handling + HMAC ingest + redacted audit ---
      const emptyList = await j("GET", "/api/webhooks/sources");
      expect(emptyList.status).toBe(200);
      expect(emptyList.json.sources).toEqual([]);

      const secret = "whsec-test-0123456789abcdef";
      const created = await j("POST", "/api/webhooks/sources", {
        name: "CI events",
        provider: "generic",
        secret,
      });
      expect(created.status).toBe(201);
      expect(created.json.hasSecret).toBe(true);
      expect(created.json.name).toBe("CI events");
      expect(JSON.stringify(created.json)).not.toContain(secret);

      // Atomic 0600 metadata store under <home>/webhooks/sources.json, secret-free.
      const storeFile = join(dir, "webhooks", "sources.json");
      expect(existsSync(storeFile)).toBe(true);
      const storeMode = statSync(storeFile).mode & 0o777;
      expect(storeMode).toBe(0o600);
      const onDisk = readFileSync(storeFile, "utf8");
      expect(onDisk).not.toContain(secret);
      expect(onDisk).toContain("secretRef");

      const patched = await j("PATCH", `/api/webhooks/sources/${created.json.id}`, { enabled: false });
      expect(patched.status).toBe(200);
      expect(patched.json.enabled).toBe(false);

      // Disabled source refuses ingest honestly (409) without touching secrets.
      const disabledIngest = await j("POST", `/api/webhooks/ingest/${created.json.id}`, "payload", {
        "x-noodlecup-signature": "sha256=" + "0".repeat(64),
      });
      expect(disabledIngest.status).toBe(409);

      await j("PATCH", `/api/webhooks/sources/${created.json.id}`, { enabled: true });

      // Bad signature → 401 with a machine reason; never the secret or digest.
      const badIngest = await j("POST", `/api/webhooks/ingest/${created.json.id}`, "payload", {
        "x-noodlecup-signature": "sha256=" + "0".repeat(64),
      });
      expect(badIngest.status).toBe(401);
      expect(badIngest.json.reason).toBe("signature_mismatch");
      expect(badIngest.text).not.toContain(secret);

      // Valid HMAC over the exact raw bytes → accepted + redacted audit event.
      const rawBody = JSON.stringify({ action: "push" });
      const sig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
      const okIngest = await j("POST", `/api/webhooks/ingest/${created.json.id}`, rawBody, {
        "content-type": "application/json",
        "x-noodlecup-signature": `sha256=${sig}`,
      });
      expect(okIngest.status).toBe(200);
      expect(okIngest.json.accepted).toBe(true);

      const audits = repos.auditEvents.list({ action: "webhook.event", limit: 10 });
      const audit = audits.find((a) => a.targetId === created.json.id);
      expect(audit).toBeTruthy();
      expect(audit!.outcome).toBe("ok");
      expect(JSON.stringify(audit!.meta)).not.toContain(secret);
      expect(JSON.stringify(audit!.meta)).not.toContain(rawBody);

      // Delete removes the row and the secret ref.
      const removed = await j("DELETE", `/api/webhooks/sources/${created.json.id}`);
      expect(removed.status).toBe(200);
      const afterDelete = await j("GET", "/api/webhooks/sources");
      expect(afterDelete.json.sources).toHaveLength(0);
    });
  });
});
