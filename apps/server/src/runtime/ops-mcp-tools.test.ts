import { describe, expect, it } from "vitest";
import {
  OPS_MCP_TOOLS,
  createOpsMcpHandler,
  type OpsMcpDeps,
} from "./ops-mcp-tools.js";
import { runDeploySmokeBrowser } from "./deploy-smoke-browser.js";
import { fetchSentryIssues } from "./observability-tools.js";
import { fetchDeployStatus } from "./deploy-connectors.js";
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

describe("OPS_MCP_TOOLS definitions", () => {
  const expected = [
    "observability_sentry_issues",
    "observability_otel_summary",
    "deploy_status",
    "deploy_logs",
    "deploy_smoke_browser",
  ];

  it("exports exactly the 5 ops tools with JSON-Schema input blocks", () => {
    expect(OPS_MCP_TOOLS.map((t) => t.name)).toEqual(expected);
    for (const tool of OPS_MCP_TOOLS) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it("derives enums and bounds from the zod source of truth", () => {
    const status = OPS_MCP_TOOLS.find((t) => t.name === "deploy_status")!;
    expect(status.inputSchema.properties).toHaveProperty("provider");
    const provider = (status.inputSchema.properties as Record<string, any>).provider;
    expect(provider.enum).toEqual(["vercel", "cloudflare", "fly", "railway"]);

    const sentry = OPS_MCP_TOOLS.find((t) => t.name === "observability_sentry_issues")!;
    const limit = (sentry.inputSchema.properties as Record<string, any>).limit;
    expect(limit.minimum).toBe(1);
    expect(limit.maximum).toBe(50);
  });
});

describe("createOpsMcpHandler", () => {
  const deps: OpsMcpDeps = {
    secretStore: fakeStore({ "deploy:vercel-token": "vc-secret-token" }),
    fetchImpl: async (url, init) => {
      if (String(url).includes("api.vercel.com")) {
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer vc-secret-token");
        return new Response(JSON.stringify({ deployments: [{ uid: "d1", name: "site", readyState: "READY" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${String(url)}`);
    },
    spawnImpl: async () => ({ code: -1, stdout: "", stderr: "spawn wrangler ENOENT", timedOut: false }),
    browserRunner: null,
  };

  it("dispatches deploy_status with the injected deps", async () => {
    const handler = createOpsMcpHandler(deps);
    const res = (await handler.call("deploy_status", { provider: "vercel", limit: 2 })) as Awaited<ReturnType<typeof fetchDeployStatus>>;
    expect(res).toMatchObject({ ok: true, method: "api", provider: "vercel" });
    expect(res.deployments[0]!.id).toBe("d1");
  });

  it("dispatches deploy_logs to the CLI seam and reports missing CLIs honestly", async () => {
    const handler = createOpsMcpHandler(deps);
    const res = (await handler.call("deploy_logs", { provider: "cloudflare" })) as any;
    expect(res.ok).toBe(false);
    expect(res.method).toBe("none");
    expect(res.error).toBe("wrangler CLI not installed");
  });

  it("routes smoke through the runner seam and enforces the deps-level remote policy", async () => {
    const handler = createOpsMcpHandler(deps);
    const res = (await handler.call("deploy_smoke_browser", { url: "https://example.com" })) as Awaited<ReturnType<typeof runDeploySmokeBrowser>>;
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/loopback/i);

    const permissive = createOpsMcpHandler({ ...deps, allowRemote: true, browserRunner: null, fetchImpl: async () => { throw new Error("no fetch"); } });
    const res2 = (await permissive.call("deploy_smoke_browser", { url: "https://example.com" })) as any;
    expect(res2.browserAvailable).toBe(false);
    expect(res2.error).toMatch(/browser session not available/);
  });

  it("throws pretty validation errors for invalid args and unknown tools", async () => {
    const handler = createOpsMcpHandler(deps);
    await expect(handler.call("deploy_status", { provider: "heroku" })).rejects.toThrow(/Invalid option/);
    await expect(handler.call("observability_sentry_issues", {})).rejects.toThrow(/org/);
    await expect(handler.call("observability_sentry_issues", { org: "a", limit: 999 })).rejects.toThrow(/limit/);
    await expect(handler.call("observability_otel_summary", {})).rejects.toThrow(/Provide spans, spansJson, or endpoint/);
    await expect(handler.call("nonexistent", {})).rejects.toThrow(/Unknown ops tool/);
    await expect(handler.call("deploy_status", { provider: "fly", extra: true })).rejects.toThrow(/Unrecognized key/);
  });

  it("dispatches sentry and otel through the shared seams", async () => {
    const handler = createOpsMcpHandler({
      secretStore: fakeStore({ "observability:sentry-api-token": "sent-secret-token" }),
      fetchImpl: async (url, init) => {
        if (String(url).includes("/api/0/organizations/acme/issues/")) {
          expect((init?.headers as Record<string, string>).authorization).toBe("Bearer sent-secret-token");
          return new Response(JSON.stringify([{ id: "1", title: "Boom", level: "error" }]), { status: 200 });
        }
        throw new Error(`unexpected fetch ${String(url)}`);
      },
    });
    const res = (await handler.call("observability_sentry_issues", { org: "acme" })) as any;
    expect(res.ok).toBe(true);
    expect(res.issues[0]!.title).toBe("Boom");

    const otel = (await handler.call("observability_otel_summary", {
      spans: [{ name: "a", durationMs: 10 }],
    })) as any;
    expect(otel).toMatchObject({ ok: true, spanCount: 1, p50Ms: 10 });
  });
});
