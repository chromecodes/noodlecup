import { describe, expect, it } from "vitest";
import {
  DEPLOY_PROVIDERS,
  deployTokenSecretRef,
  fetchDeployLogs,
  fetchDeployStatus,
  isDeployProvider,
  mapDeployInfo,
  type SpawnImpl,
} from "./deploy-connectors.js";
import type { SecretStore } from "../secrets/store.js";

function fakeStore(tokens: Record<string, string | null>): SecretStore {
  return {
    async get(ref) {
      return ref in tokens ? tokens[ref]! : null;
    },
    async set() {},
    async delete() {},
    backend() {
      return "encrypted-file";
    },
  };
}

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const okSpawn = (stdout = "", stderr = "", code = 0): SpawnImpl =>
  async () => ({ code, stdout, stderr, timedOut: false });

const enoentSpawn = (cli: string): SpawnImpl =>
  async (cmd) => {
    expect(cmd).toBe(cli);
    return { code: -1, stdout: "", stderr: `spawn ${cli} ENOENT`, timedOut: false };
  };

describe("provider registry helpers", () => {
  it("exposes exactly the four supported providers with honest refs", () => {
    expect(DEPLOY_PROVIDERS).toEqual(["vercel", "cloudflare", "fly", "railway"]);
    expect(deployTokenSecretRef("vercel")).toBe("deploy:vercel-token");
    expect(isDeployProvider("fly")).toBe(true);
    expect(isDeployProvider("heroku")).toBe(false);
  });

  it("maps raw deployment objects honestly with nulls for absent fields", () => {
    expect(mapDeployInfo({ uid: "d1", name: "site", url: "x.vercel.app", readyState: "READY", createdAt: 1700000000000 })).toEqual({
      id: "d1",
      name: "site",
      url: "x.vercel.app",
      state: "READY",
      createdAt: new Date(1700000000000).toISOString(),
      updatedAt: null,
    });
    expect(mapDeployInfo("junk")).toEqual({ id: null, name: null, url: null, state: null, createdAt: null, updatedAt: null });
  });
});

describe("fetchDeployStatus — API mode", () => {
  it("vercel: GETs v6 deployments with the bearer token and maps fields", async () => {
    const seen: { url: string; auth?: string }[] = [];
    const res = await fetchDeployStatus("vercel", {
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
      teamId: "team1",
      limit: 2,
      fetchImpl: async (url, init) => {
        seen.push({ url: String(url), auth: (init?.headers as Record<string, string>).authorization });
        return jsonRes({
          deployments: [
            { uid: "d1", name: "site", url: "site.vercel.app", readyState: "READY", createdAt: 1700000000000 },
            { uid: "d2", name: "site", url: "site-abc.vercel.app", readyState: "ERROR" },
          ],
        });
      },
    });
    expect(seen[0]!.url).toContain("https://api.vercel.com/v6/deployments?limit=2&teamId=team1");
    expect(seen[0]!.auth).toBe("Bearer vc-secret-token");
    expect(res).toMatchObject({ ok: true, configured: true, available: true, method: "api" });
    expect(res.deployments).toHaveLength(2);
    expect(res.deployments[0]).toMatchObject({ id: "d1", state: "READY" });
    expect(res.deployments[1]!.state).toBe("ERROR");
    expect(res.deployments[1]!.createdAt).toBeNull();
  });

  it("cloudflare: requires accountId in API mode (honest error, no fabrication)", async () => {
    const res = await fetchDeployStatus("cloudflare", {
      secretStore: fakeStore({ "deploy:cloudflare-token": "cf-token" }),
    });
    expect(res.ok).toBe(false);
    expect(res.configured).toBe(true);
    expect(res.method).toBe("api");
    expect(res.error).toMatch(/accountId/);

    const ok = await fetchDeployStatus("cloudflare", {
      secretStore: fakeStore({ "deploy:cloudflare-token": "cf-token" }),
      accountId: "acc123",
      fetchImpl: async (url, init) => {
        expect(String(url)).toContain("/accounts/acc123/workers/scripts");
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer cf-token");
        return jsonRes({ success: true, result: [{ id: "worker-a", created_on: "2025-01-01T00:00:00Z", modified_on: "2025-01-02T00:00:00Z" }] });
      },
    });
    expect(ok.ok).toBe(true);
    expect(ok.deployments[0]).toMatchObject({ id: "worker-a", name: "worker-a", state: "deployed" });
  });

  it("fly: POSTs GraphQL and surfaces GraphQL errors honestly", async () => {
    const ok = await fetchDeployStatus("fly", {
      secretStore: fakeStore({ "deploy:fly-token": "fly-tok" }),
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe("https://api.fly.io/graphql");
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer fly-tok");
        const body = JSON.parse(String(init?.body));
        expect(body.query).toContain("apps(first: 10)");
        return jsonRes({ data: { apps: { nodes: [{ name: "web", status: "running", deployed: true, createdAt: "2025-02-03T04:05:06Z" }] } } });
      },
    });
    expect(ok.ok).toBe(true);
    expect(ok.deployments[0]).toMatchObject({ id: null, name: "web", state: "running", createdAt: "2025-02-03T04:05:06.000Z" });

    const gqlErr = await fetchDeployStatus("fly", {
      secretStore: fakeStore({ "deploy:fly-token": "fly-tok" }),
      fetchImpl: async () => jsonRes({ errors: [{ message: "Unauthorized fly-tok" }] }),
    });
    expect(gqlErr.ok).toBe(false);
    expect(gqlErr.error).not.toContain("fly-tok");
    expect(gqlErr.error).toContain("GraphQL error");
  });

  it("railway: POSTs GraphQL projects query and maps edges", async () => {
    const res = await fetchDeployStatus("railway", {
      secretStore: fakeStore({ "deploy:railway-token": "rw-tok" }),
      limit: 3,
      fetchImpl: async (_url, init) => {
        expect(JSON.parse(String(init?.body)).query).toContain("projects(first: 3)");
        return jsonRes({ data: { projects: { edges: [{ node: { id: "p1", name: "prod", createdAt: "2025-03-01T00:00:00Z" } }] } } });
      },
    });
    expect(res.ok).toBe(true);
    expect(res.deployments[0]).toMatchObject({ id: "p1", name: "prod" });
  });

  it("redacts the token from API HTTP errors and fetch failures", async () => {
    const res = await fetchDeployStatus("vercel", {
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
      fetchImpl: async () => jsonRes({ error: "bad token vc-secret-token" }, 403),
    });
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain("vc-secret-token");
    expect(res.error).toContain("403");

    const res2 = await fetchDeployStatus("vercel", {
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
      fetchImpl: async () => {
        throw new Error("vc-secret-token leaked in message");
      },
    });
    expect(res2.error).not.toContain("vc-secret-token");
  });
});

describe("fetchDeployStatus — CLI fallback", () => {
  it("honestly reports a missing CLI (configured:false, method:none)", async () => {
    const res = await fetchDeployStatus("vercel", {
      secretStore: fakeStore({}),
      spawnImpl: enoentSpawn("vercel"),
    });
    expect(res).toMatchObject({
      ok: false,
      configured: false,
      available: false,
      method: "none",
      error: "vercel CLI not installed",
    });
    expect(res.deployments).toEqual([]);
  });

  it("parses JSON CLI output (vercel ls --json)", async () => {
    const calls: { cmd: string; args: string[] }[] = [];
    const res = await fetchDeployStatus("vercel", {
      spawnImpl: async (cmd, args) => {
        calls.push({ cmd, args });
        return {
          code: 0,
          stdout: JSON.stringify([{ uid: "d9", name: "site", url: "site.vercel.app", readyState: "READY" }]),
          stderr: "",
          timedOut: false,
        };
      },
    });
    expect(calls[0]).toEqual({ cmd: "vercel", args: ["ls", "--json"] });
    expect(res).toMatchObject({ ok: true, configured: true, available: true, method: "cli" });
    expect(res.deployments[0]!.id).toBe("d9");
  });

  it("carries non-JSON CLI tables as bounded logs", async () => {
    const res = await fetchDeployStatus("fly", {
      spawnImpl: okSpawn("NAME    OWNER   STATUS\nweb     me      running"),
    });
    expect(res).toMatchObject({ ok: true, method: "cli", available: true });
    expect(res.deployments).toEqual([]);
    expect(res.logs).toContain("web     me      running");
  });

  it("reports CLI nonzero exits honestly", async () => {
    const res = await fetchDeployStatus("railway", {
      spawnImpl: okSpawn("", "Not logged in", 1),
    });
    expect(res.ok).toBe(false);
    expect(res.method).toBe("cli");
    expect(res.error).toContain("exited with code 1");
    expect(res.error).toContain("Not logged in");
  });

  it("reports CLI timeouts honestly", async () => {
    const res = await fetchDeployStatus("fly", {
      spawnImpl: async () => ({ code: null, stdout: "", stderr: "", timedOut: true }),
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timed out/);
  });

  it("uses an injectable env for CLI spawn", async () => {
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    await fetchDeployStatus("fly", {
      env: { PATH: "/controlled" },
      spawnImpl: async (_cmd, _args, opts) => {
        seen.push(opts.env);
        return { code: 0, stdout: "apps", stderr: "", timedOut: false };
      },
    });
    expect(seen[0]).toEqual({ PATH: "/controlled" });
  });
});

describe("fetchDeployLogs", () => {
  it("vercel API mode: reads deployment events and joins payload text", async () => {
    const res = await fetchDeployLogs("vercel", {
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
      deployment: "d1",
      fetchImpl: async (url, init) => {
        expect(String(url)).toContain("/v3/deployments/d1/events");
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer vc-secret-token");
        return jsonRes({ events: [{ payload: { text: "Building…" } }, { payload: { text: "Deployed" } }] });
      },
    });
    expect(res).toMatchObject({ ok: true, configured: true, available: true, method: "api" });
    expect(res.logs).toBe("Building…\nDeployed");
  });

  it("vercel API mode without a deployment target is an honest error", async () => {
    const res = await fetchDeployLogs("vercel", {
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
    });
    expect(res.ok).toBe(false);
    expect(res.configured).toBe(true);
    expect(res.error).toMatch(/deployment target/);
  });

  it("falls back to the CLI when the provider has no logs API", async () => {
    const calls: { cmd: string; args: string[] }[] = [];
    const res = await fetchDeployLogs("cloudflare", {
      secretStore: fakeStore({ "deploy:cloudflare-token": "cf-token" }),
      spawnImpl: async (cmd, args) => {
        calls.push({ cmd, args });
        return { code: 0, stdout: "Deployment: abc123", stderr: "", timedOut: false };
      },
    });
    expect(calls[0]).toEqual({ cmd: "wrangler", args: ["deployments", "list"] });
    expect(res).toMatchObject({ ok: true, method: "cli" });
    expect(res.logs).toContain("abc123");
  });

  it("requires provider-specific CLI args (fly app, vercel deployment)", async () => {
    const fly = await fetchDeployLogs("fly", { spawnImpl: enoentSpawn("flyctl") });
    expect(fly.ok).toBe(false);
    expect(fly.error).toMatch(/app name/);

    const vercel = await fetchDeployLogs("vercel", { spawnImpl: enoentSpawn("vercel") });
    expect(vercel.ok).toBe(false);
    expect(vercel.error).toMatch(/deployment target/);
  });

  it("honestly reports missing CLI on the logs path too", async () => {
    const res = await fetchDeployLogs("fly", { app: "web", spawnImpl: enoentSpawn("flyctl") });
    expect(res).toMatchObject({ ok: false, configured: false, available: false, method: "none", error: "flyctl CLI not installed" });
  });
});
