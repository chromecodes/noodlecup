import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { createRepositories, openDb } from "@noodlecup/db";
import { createSecretStore } from "../secrets/store.js";
import { buildApp } from "../app.js";

const OPENROUTER_PAYLOAD = {
  data: [
    {
      id: "openai/gpt-4o",
      name: "OpenAI: GPT-4o",
      context_length: 128_000,
      pricing: { prompt: "0.0000025", completion: "0.00001" },
    },
  ],
};

const AA_PAYLOAD = {
  tier: "free",
  data: [
    {
      id: "aa-1",
      name: "Model AA",
      slug: "model-aa",
      model_creator: { name: "Anthropic" },
      evaluations: { artificial_analysis_intelligence_index: 55, artificial_analysis_agentic_index: 60 },
      pricing: { price_1m_input_tokens: 4, price_1m_output_tokens: 20 },
      performance_v3: { mean_output_tokens_per_second: 120 },
    },
  ],
};

interface FetchCall {
  url: string;
  headers: Record<string, string>;
}

const TEST_KEY = "aa-test-key-do-not-echo-42";

async function withApp(
  fn: (ctx: {
    j: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
    calls: () => FetchCall[];
    close: () => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-bench-"));
  const db = openDb(join(dir, "app.db"));
  const repos = createRepositories(db);
  const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
  const built = await buildApp({
    repos,
    secretStore,
    noodlecupHome: dir,
    allowMock: true,
    sessionIdleMs: 0,
  });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = built.app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;

  const realFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  const fakeFetch = async (url: string | URL, init?: { headers?: Record<string, string> }) => {
    calls.push({ url: String(url), headers: { ...(init?.headers ?? {}) } });
    if (String(url).includes("openrouter.ai")) {
      return new Response(JSON.stringify(OPENROUTER_PAYLOAD), { status: 200 });
    }
    if (String(url).includes("artificialanalysis.ai")) {
      return new Response(JSON.stringify(AA_PAYLOAD), { status: 200 });
    }
    return new Response("unexpected", { status: 404 });
  };
  vi.stubGlobal("fetch", fakeFetch);

  const j = async (method: string, path: string, body?: unknown) => {
    const res = await realFetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-json */
    }
    return { status: res.status, json, text };
  };

  try {
    await fn({
      j,
      calls: () => calls,
      close: async () => {
        await built.close().catch(() => {});
        try {
          db.close();
        } catch {
          /* already closed */
        }
        rmSync(dir, { recursive: true, force: true });
      },
    });
  } finally {
    vi.unstubAllGlobals();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("benchmark routes", () => {
  it("serves the live leaderboard with honest per-source statuses (zero-key openrouter healthy)", async () => {
    await withApp(async ({ j, calls, close }) => {
      try {
        const res = await j("GET", "/api/benchmarks/models");
        expect(res.status).toBe(200);
        expect(res.json.models).toHaveLength(1);
        expect(res.json.models[0].id).toBe("openai/gpt-4o");
        expect(res.json.models[0].inputPricePer1m).toBeCloseTo(2.5, 6);
        const sources = res.json.sources as Array<{ source: string; ok: boolean; keyConfigured: boolean }>;
        expect(sources).toHaveLength(2);
        expect(sources.find((s) => s.source === "openrouter")!.ok).toBe(true);
        const aa = sources.find((s) => s.source === "artificial_analysis")!;
        expect(aa.ok).toBe(false);
        expect(aa.keyConfigured).toBe(false);
        expect(calls().every((c) => !c.url.includes("artificialanalysis.ai"))).toBe(true); // no key → no AA fetch
        // The route response carries keyConfigured booleans only — never a key value.
        expect(res.text).not.toMatch(/apikey|api_key/i);
        expect(JSON.stringify(res.json)).not.toContain(TEST_KEY);
      } finally {
        await close();
      }
    });
  });

  it("validates the source query", async () => {
    await withApp(async ({ j, close }) => {
      try {
        const res = await j("GET", "/api/benchmarks/models?source=bogus");
        expect(res.status).toBe(400);
        const ok = await j("GET", "/api/benchmarks/models?source=openrouter&refresh=1");
        expect(ok.status).toBe(200);
        expect(ok.json.models.map((m: { source: string }) => m.source)).toEqual(["openrouter"]);
      } finally {
        await close();
      }
    });
  });

  it("stores and deletes the AA key via SecretStore without ever echoing it", async () => {
    await withApp(async ({ j, calls, close }) => {
      try {
        const set = await j("POST", "/api/benchmarks/artificial-analysis-key", { apiKey: TEST_KEY });
        expect(set.status).toBe(200);
        expect(set.json).toEqual({ ok: true, keyConfigured: true });
        expect(set.text).not.toContain(TEST_KEY);

        const status = await j("GET", "/api/benchmarks/status");
        expect(status.status).toBe(200);
        const aa = status.json.sources.find((s: { source: string }) => s.source === "artificial_analysis");
        expect(aa.keyConfigured).toBe(true);
        expect(status.text).not.toContain(TEST_KEY);

        const board = await j("GET", "/api/benchmarks/models?refresh=1");
        const aaStatus = board.json.sources.find((s: { source: string }) => s.source === "artificial_analysis");
        expect(aaStatus.ok).toBe(true);
        expect(aaStatus.modelCount).toBe(1);
        const aaCall = calls().find((c) => c.url.includes("artificialanalysis.ai"));
        expect(aaCall?.headers["x-api-key"]).toBe(TEST_KEY);
        expect(board.text).not.toContain(TEST_KEY);

        const invalid = await j("POST", "/api/benchmarks/artificial-analysis-key", { apiKey: "   " });
        expect(invalid.status).toBe(400);
        const missing = await j("POST", "/api/benchmarks/artificial-analysis-key", {});
        expect(missing.status).toBe(400);

        const del = await j("DELETE", "/api/benchmarks/artificial-analysis-key");
        expect(del.status).toBe(200);
        expect(del.json).toEqual({ ok: true, keyConfigured: false });
        const after = await j("GET", "/api/benchmarks/status");
        expect(after.json.sources.find((s: { source: string }) => s.source === "artificial_analysis").keyConfigured).toBe(false);
      } finally {
        await close();
      }
    });
  });
});
