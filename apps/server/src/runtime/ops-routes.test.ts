import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { registerOpsRoutes, type OpsRoutesContext } from "./ops-routes.js";
import type { DeploySmokeBrowserRunner } from "./deploy-smoke-browser.js";
import type { SecretStore } from "../secrets/store.js";

function fakeStore(tokens: Record<string, string | null> = {}): SecretStore {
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

function fakeRunner(overrides: Partial<Record<"httpStatus", number | null>> = {}): DeploySmokeBrowserRunner {
  return {
    async open(url) {
      return { tabId: "t1", url, httpStatus: overrides.httpStatus ?? 200 };
    },
    async consoleLogs() {
      return [{ level: "error", text: "Uncaught ReferenceError: missing" }];
    },
    async networkErrors() {
      return [{ url: "http://127.0.0.1:9/api", method: "POST", status: 502, error: "bad gateway" }];
    },
    async perfMetrics() {
      return { supported: true, ttfbMs: 8, domContentLoadedMs: 40, loadMs: 80, lcpMs: 150, cls: 0 };
    },
    async closeTab() {},
  };
}

async function buildApp(ctx: OpsRoutesContext) {
  const app = Fastify();
  registerOpsRoutes(app, ctx);
  await app.ready();
  return app;
}

const emptyCtx: OpsRoutesContext = { secretStore: fakeStore({}) };

describe("ops routes — observability/sentry", () => {
  it("returns an honest configured:false payload without any HTTP call", async () => {
    const app = await buildApp({
      secretStore: fakeStore({}),
      fetchImpl: async () => {
        throw new Error("must not fetch");
      },
    });
    const res = await app.inject({ method: "GET", url: "/api/ops/observability/sentry?org=acme" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: false, configured: false, issues: [] });
    await app.close();
  });

  it("serves mapped issues on the happy path", async () => {
    const app = await buildApp({
      secretStore: fakeStore({ "observability:sentry-api-token": "sent-secret-token" }),
      fetchImpl: async (url, init) => {
        expect(String(url)).toContain("/api/0/projects/acme/web/issues/");
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer sent-secret-token");
        return jsonRes([{ id: "i1", shortId: "WEB-1", title: "Boom", level: "error", status: "unresolved" }]);
      },
    });
    const res = await app.inject({ method: "GET", url: "/api/ops/observability/sentry?org=acme&project=web&limit=5" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.issues[0]).toMatchObject({ id: "i1", shortId: "WEB-1", title: "Boom" });
    expect(body.issues[0].count).toBeNull();
    await app.close();
  });

  it("redacts the token from API error payloads", async () => {
    const app = await buildApp({
      secretStore: fakeStore({ "observability:sentry-api-token": "sent-secret-token" }),
      fetchImpl: async () => jsonRes({ detail: "bad token sent-secret-token" }, 403),
    });
    const res = await app.inject({ method: "GET", url: "/api/ops/observability/sentry?org=acme" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).not.toContain("sent-secret-token");
    await app.close();
  });

  it("400s on invalid query (missing org, bad limit)", async () => {
    const app = await buildApp(emptyCtx);
    const missing = await app.inject({ method: "GET", url: "/api/ops/observability/sentry" });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toMatch(/org/);
    const badLimit = await app.inject({ method: "GET", url: "/api/ops/observability/sentry?org=a&limit=999" });
    expect(badLimit.statusCode).toBe(400);
    await app.close();
  });
});

describe("ops routes — observability/otel", () => {
  it("summarizes posted spans honestly", async () => {
    const app = await buildApp(emptyCtx);
    const res = await app.inject({
      method: "POST",
      url: "/api/ops/observability/otel",
      payload: { spans: [{ name: "a", durationMs: 100 }, { name: "b", durationMs: 20, status: "error" }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, source: "input", spanCount: 2, errorCount: 1, p50Ms: 20, p95Ms: 100 });
    await app.close();
  });

  it("400s remote endpoints unless allowRemote, and bad payloads", async () => {
    const app = await buildApp(emptyCtx);
    const remote = await app.inject({
      method: "POST",
      url: "/api/ops/observability/otel",
      payload: { endpoint: "https://tempo.example.com/api" },
    });
    expect(remote.statusCode).toBe(400);
    expect(remote.json().error).toMatch(/loopback/i);

    const empty = await app.inject({ method: "POST", url: "/api/ops/observability/otel", payload: {} });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toMatch(/Provide spans, spansJson, or endpoint/);
    await app.close();

    const permissive = await buildApp({ ...emptyCtx, allowRemote: true });
    const allowed = await permissive.inject({
      method: "POST",
      url: "/api/ops/observability/otel",
      payload: { endpoint: "https://tempo.example.com/api" },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().ok).toBe(false); // fetch unconfigured → honest engine error, not a 500
    await permissive.close();
  });
});

describe("ops routes — deploys/status", () => {
  it("400s a missing or unknown provider", async () => {
    const app = await buildApp(emptyCtx);
    const missing = await app.inject({ method: "GET", url: "/api/ops/deploys/status" });
    expect(missing.statusCode).toBe(400);
    const unknown = await app.inject({ method: "GET", url: "/api/ops/deploys/status?provider=heroku" });
    expect(unknown.statusCode).toBe(400);
    await app.close();
  });

  it("serves API-mode status via mocked fetch", async () => {
    const app = await buildApp({
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
      fetchImpl: async (url, init) => {
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer vc-secret-token");
        return jsonRes({ deployments: [{ uid: "d1", name: "site", readyState: "READY" }] });
      },
    });
    const res = await app.inject({ method: "GET", url: "/api/ops/deploys/status?provider=vercel&limit=2" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, method: "api", provider: "vercel" });
    await app.close();
  });

  it("serves honest CLI ENOENT as a 200 ok:false", async () => {
    const app = await buildApp({
      secretStore: fakeStore({}),
      spawnImpl: async (cmd) => {
        expect(cmd).toBe("wrangler");
        return { code: -1, stdout: "", stderr: "spawn wrangler ENOENT", timedOut: false };
      },
    });
    const res = await app.inject({ method: "GET", url: "/api/ops/deploys/status?provider=cloudflare" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: false, configured: false, available: false, method: "none", error: "wrangler CLI not installed" });
    await app.close();
  });
});

describe("ops routes — deploys/logs", () => {
  it("serves Vercel API logs on the happy path", async () => {
    const app = await buildApp({
      secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
      fetchImpl: async () => jsonRes({ events: [{ payload: { text: "line one" } }] }),
    });
    const res = await app.inject({ method: "GET", url: "/api/ops/deploys/logs?provider=vercel&deployment=d1" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, method: "api" });
    expect(res.json().logs).toBe("line one");
    await app.close();
  });

  it("serves an honest ok:false when vercel logs have no deployment target", async () => {
    const app = await buildApp({ secretStore: fakeStore({ "deploy:vercel-token": "vc-long-secret-token-0001" }) });
    const res = await app.inject({ method: "GET", url: "/api/ops/deploys/logs?provider=vercel" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: false, configured: true, method: "api" });
    expect(res.json().error).toMatch(/deployment target/);
    await app.close();
  });
});

describe("ops routes — deploys/smoke", () => {
  it("400s SSRF-rejected targets before consulting the browser", async () => {
    let opened = 0;
    const app = await buildApp({
      browserRunner: {
        ...(fakeRunner() as DeploySmokeBrowserRunner),
        async open() {
          opened += 1;
          return { tabId: "t" };
        },
      },
    });
    const res = await app.inject({ method: "POST", url: "/api/ops/deploys/smoke", payload: { url: "https://example.com" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/loopback/i);
    expect(opened).toBe(0);
    await app.close();
  });

  it("returns an honest browser-unavailable report as 200 ok:false", async () => {
    const app = await buildApp(emptyCtx);
    const res = await app.inject({ method: "POST", url: "/api/ops/deploys/smoke", payload: { url: "http://127.0.0.1:4173/" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: false, browserAvailable: false, httpStatus: null, vitals: null });
    expect(res.json().error).toMatch(/browser session not available/);
    await app.close();
  });

  it("serves the full browser report (errors, vitals, status) from the runner seam", async () => {
    const app = await buildApp({
      browserRunner: fakeRunner({ httpStatus: 200 }),
      fetchImpl: async () => {
        throw new Error("must not fetch when the runner provides the status");
      },
    });
    const res = await app.inject({ method: "POST", url: "/api/ops/deploys/smoke", payload: { url: "http://127.0.0.1:4173/" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.browserAvailable).toBe(true);
    expect(body.httpStatus).toBe(200);
    expect(body.consoleErrorCount).toBe(1);
    expect(body.networkErrorCount).toBe(1);
    expect(body.vitals).toEqual({ ttfbMs: 8, dclMs: 40, loadMs: 80, lcpMs: 150, cls: 0 });
    await app.close();
  });
});
