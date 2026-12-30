import { describe, expect, it } from "vitest";
import type { SecretStore } from "../secrets/store.js";
import { BENCHMARK_AA_KEY_REF, BenchmarkService, type BenchmarkFetchImpl } from "./benchmark-service.js";

const AA_PAYLOAD = {
  tier: "free",
  data: [
    {
      id: "aa-1",
      name: "Model AA",
      slug: "model-aa",
      model_creator: { name: "OpenAI" },
      evaluations: { artificial_analysis_intelligence_index: 50, artificial_analysis_coding_index: 40 },
      pricing: { price_1m_input_tokens: 2, price_1m_output_tokens: 6 },
      performance_v3: { mean_output_tokens_per_second: 100, median_time_to_first_token_seconds: 0.5 },
    },
  ],
};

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

const SECRET = "sk-live-abcdef123456";

function memorySecretStore(initial: Record<string, string> = {}): SecretStore & { store: Map<string, string> } {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(ref) {
      return store.get(ref) ?? null;
    },
    async set(ref, value) {
      store.set(ref, value);
    },
    async delete(ref) {
      store.delete(ref);
    },
    backend: () => "encrypted-file",
  };
}

type Call = { url: string; headers: Record<string, string> };

function fetchDouble(responses: Array<{ match: RegExp; respond: () => Response | Error }>): { impl: BenchmarkFetchImpl; calls: Call[] } {
  const calls: Call[] = [];
  const impl = async (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    calls.push({ url, headers: { ...(init?.headers ?? {}) } });
    const hit = responses.find((r) => r.match.test(url));
    if (!hit) throw new Error(`unexpected fetch ${url}`);
    const result = hit.respond();
    if (result instanceof Error) throw result;
    return result;
  };
  return { impl, calls };
}

function jsonResponse(payload: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" }, ...init });
}

function makeService(opts: {
  secretStore?: SecretStore;
  fetchImpl?: ConstructorParameters<typeof BenchmarkService>[0]["fetchImpl"];
  now?: () => number;
  ttlMs?: number;
} = {}): BenchmarkService {
  return new BenchmarkService({
    secretStore: opts.secretStore ?? memorySecretStore(),
    fetchImpl: opts.fetchImpl,
    now: opts.now,
    ttlMs: opts.ttlMs,
  });
}

describe("BenchmarkService", () => {
  it("degrades honestly without an AA key: openrouter healthy, AA reports keyConfigured false", async () => {
    const { impl, calls } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => jsonResponse(OPENROUTER_PAYLOAD) },
    ]);
    const service = makeService({ fetchImpl: impl });
    const res = await service.getBenchmarks();
    const aa = res.sources.find((s) => s.source === "artificial_analysis")!;
    const or = res.sources.find((s) => s.source === "openrouter")!;
    expect(aa.ok).toBe(false);
    expect(aa.keyConfigured).toBe(false);
    expect(aa.error).toMatch(/no Artificial Analysis API key configured/i);
    expect(aa.modelCount).toBe(0);
    expect(or.ok).toBe(true);
    expect(or.modelCount).toBe(1);
    expect(res.models.map((m) => m.source)).toEqual(["openrouter"]);
    // Only the zero-key source was actually fetched.
    expect(calls.every((c) => c.url.includes("openrouter.ai"))).toBe(true);
  });

  it("caches with TTL, refetches after expiry, and honors refresh", async () => {
    let clock = 1_000_000;
    const { impl, calls } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => jsonResponse(OPENROUTER_PAYLOAD) },
    ]);
    const service = makeService({ fetchImpl: impl, now: () => clock, ttlMs: 15 * 60_000 });
    await service.getBenchmarks();
    await service.getBenchmarks();
    expect(calls).toHaveLength(1); // cached within TTL
    clock += 15 * 60_000 + 1;
    await service.getBenchmarks();
    expect(calls).toHaveLength(2); // TTL expired
    await service.getBenchmarks({ refresh: true });
    expect(calls).toHaveLength(3); // forced refresh
    await service.invalidateCache();
    await service.getBenchmarks();
    expect(calls).toHaveLength(4); // manual invalidation
  });

  it("honors the source filter", async () => {
    const { impl, calls } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => jsonResponse(OPENROUTER_PAYLOAD) },
      { match: /artificialanalysis\.ai/, respond: () => jsonResponse(AA_PAYLOAD) },
    ]);
    const secretStore = memorySecretStore({ [BENCHMARK_AA_KEY_REF]: SECRET });
    const service = makeService({ fetchImpl: impl, secretStore });
    const res = await service.getBenchmarks({ source: "artificial_analysis" });
    expect(calls.every((c) => c.url.includes("artificialanalysis.ai"))).toBe(true);
    expect(res.models.map((m) => m.source)).toEqual(["artificial_analysis"]);
    const or = res.sources.find((s) => s.source === "openrouter")!;
    expect(or.fetchedAt).toBeNull(); // untouched source reports honestly
  });

  it("stores the AA key in SecretStore, sends it as x-api-key, and never echoes it", async () => {
    const secretStore = memorySecretStore();
    const { impl, calls } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => jsonResponse(OPENROUTER_PAYLOAD) },
      {
        match: /artificialanalysis\.ai/,
        respond: () => {
          const e = new Error(`HTTP 401 for key ${SECRET}`);
          return e;
        },
      },
    ]);
    const service = makeService({ fetchImpl: impl, secretStore });
    await service.setArtificialAnalysisKey(`  ${SECRET}  `);
    expect(secretStore.store.get(BENCHMARK_AA_KEY_REF)).toBe(SECRET); // trimmed
    const res = await service.getBenchmarks();
    expect(res.sources.find((s) => s.source === "artificial_analysis")!.keyConfigured).toBe(true);
    const aaCall = calls.find((c) => c.url.includes("artificialanalysis.ai"))!;
    expect(aaCall.headers["x-api-key"]).toBe(SECRET);
    const aa = res.sources.find((s) => s.source === "artificial_analysis")!;
    expect(aa.ok).toBe(false);
    expect(aa.error).not.toContain(SECRET); // redacted — never echoes the key
    expect(aa.error).toContain("[redacted]");
    expect(JSON.stringify(res)).not.toContain(SECRET);
    await service.clearArtificialAnalysisKey();
    expect(secretStore.store.has(BENCHMARK_AA_KEY_REF)).toBe(false);
    const after = await service.getBenchmarks();
    expect(after.sources.find((s) => s.source === "artificial_analysis")!.keyConfigured).toBe(false);
  });

  it("rejects an empty key", async () => {
    const service = makeService();
    await expect(service.setArtificialAnalysisKey("   ")).rejects.toThrow(/empty/i);
  });

  it("keeps a healthy source when the other one fails (partial failure)", async () => {
    const { impl } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => new Response("boom", { status: 500 }) },
      { match: /artificialanalysis\.ai/, respond: () => jsonResponse(AA_PAYLOAD) },
    ]);
    const secretStore = memorySecretStore({ [BENCHMARK_AA_KEY_REF]: SECRET });
    const service = makeService({ fetchImpl: impl, secretStore });
    const res = await service.getBenchmarks();
    const aa = res.sources.find((s) => s.source === "artificial_analysis")!;
    const or = res.sources.find((s) => s.source === "openrouter")!;
    expect(aa.ok).toBe(true);
    expect(aa.modelCount).toBe(1);
    expect(res.models.some((m) => m.id === "aa-1")).toBe(true);
    expect(or.ok).toBe(false);
    expect(or.error).toMatch(/HTTP 500/);
  });

  it("guards response size", async () => {
    const { impl } = fetchDouble([
      {
        match: /openrouter\.ai/,
        respond: () =>
          new Response("{}", {
            status: 200,
            headers: { "content-type": "application/json", "content-length": String(64 * 1024 * 1024) },
          }),
      },
    ]);
    const service = makeService({ fetchImpl: impl });
    const res = await service.getBenchmarks();
    const or = res.sources.find((s) => s.source === "openrouter")!;
    expect(or.ok).toBe(false);
    expect(or.error).toMatch(/byte limit/);
  });

  it("guards timeouts and invalid JSON with redacted, honest errors", async () => {
    const timeoutError = new Error("The operation was aborted due to timeout");
    timeoutError.name = "TimeoutError";
    const { impl } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => timeoutError },
    ]);
    const service = makeService({ fetchImpl: impl });
    const res = await service.getBenchmarks();
    const or = res.sources.find((s) => s.source === "openrouter")!;
    expect(or.ok).toBe(false);
    expect(or.error).toBe("request timed out after 10000ms");

    const { impl: jsonImpl } = fetchDouble([
      { match: /openrouter\.ai/, respond: () => new Response("not json", { status: 200 }) },
    ]);
    const res2 = await makeService({ fetchImpl: jsonImpl }).getBenchmarks({ refresh: true });
    const or2 = res2.sources.find((s) => s.source === "openrouter")!;
    expect(or2.ok).toBe(false);
    expect(or2.error).toMatch(/invalid JSON from openrouter\.ai/);
  });
});
