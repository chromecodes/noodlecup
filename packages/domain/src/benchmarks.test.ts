import { describe, expect, it } from "vitest";
import {
  benchmarkModelMatchesRef,
  computeBenchmarkRecommendations,
  findBenchmarkProfileMatch,
  normalizeBenchmarkModelKey,
  parseArtificialAnalysisModels,
  parseOpenRouterModels,
  type BenchmarkModelRecord,
} from "./benchmarks.js";

const T = 1_700_000_000_000;

/** Real-shaped Artificial Analysis v2 free-tier record (documented field layout). */
function aaPayload() {
  return {
    tier: "free",
    intelligence_index_version: 4.1,
    pagination: { page: 1, page_size: 200, total_pages: 2 },
    data: [
      {
        id: "36f73aaf-d38a-4b56-a2b3-d04d17186910",
        name: "gpt-oss-20B (high)",
        slug: "gpt-oss-20b",
        release_date: "2025-08-05",
        model_creator: { id: "e67e56e3", name: "OpenAI" },
        evaluations: {
          artificial_analysis_intelligence_index: 24.5,
          artificial_analysis_coding_index: 18.5,
          artificial_analysis_agentic_index: 45,
        },
        pricing: { price_1m_input_tokens: 1.1, price_1m_output_tokens: 2.2 },
        performance_v3: { mean_output_tokens_per_second: 119.71, median_time_to_first_token_seconds: 0.42 },
      },
      {
        id: "uuid-2",
        name: "Claude Opus 5.5 (max)",
        slug: "claude-opus-5.5-max",
        release_date: "2026-05-01",
        model_creator: { name: "Anthropic" },
        evaluations: {
          artificial_analysis_intelligence_index: 55,
          artificial_analysis_coding_index: null,
          artificial_analysis_agentic_index: 60,
        },
        pricing: { price_1m_input_tokens: 4, price_1m_output_tokens: 20 },
        performance_v3: { mean_output_tokens_per_second: 153.831, median_time_to_first_token_seconds: 14.939 },
      },
      // Legacy flat layout without performance data — metrics stay null.
      {
        id: "uuid-3",
        name: "Legacy Model",
        slug: "legacy-model",
        model_creator: "Mistral",
        artificial_analysis_intelligence_index: 10,
      },
      "not-an-object",
      { noName: true },
    ],
  };
}

describe("parseArtificialAnalysisModels", () => {
  it("parses the v2 envelope with evaluations/pricing/performance_v3 sub-objects", () => {
    const models = parseArtificialAnalysisModels(aaPayload(), T);
    expect(models).toHaveLength(3);
    const first = models[0]!;
    expect(first.source).toBe("artificial_analysis");
    expect(first.id).toBe("36f73aaf-d38a-4b56-a2b3-d04d17186910");
    expect(first.slug).toBe("gpt-oss-20b");
    expect(first.creator).toBe("OpenAI");
    expect(first.intelligenceIndex).toBe(24.5);
    expect(first.codingIndex).toBe(18.5);
    expect(first.agenticIndex).toBe(45);
    expect(first.outputTokensPerSec).toBeCloseTo(119.71);
    expect(first.ttftSeconds).toBeCloseTo(0.42);
    expect(first.inputPricePer1m).toBeCloseTo(1.1);
    expect(first.outputPricePer1m).toBeCloseTo(2.2);
    expect(first.releaseDate).toBe("2025-08-05");
    expect(first.fetchedAt).toBe(T);
  });

  it("keeps absent metrics null (nulls stay null)", () => {
    const models = parseArtificialAnalysisModels(aaPayload(), T);
    const opus = models[1]!;
    expect(opus.codingIndex).toBeNull();
    const legacy = models[2]!;
    expect(legacy.intelligenceIndex).toBe(10); // legacy flat layout
    expect(legacy.outputTokensPerSec).toBeNull();
    expect(legacy.ttftSeconds).toBeNull();
    expect(legacy.inputPricePer1m).toBeNull();
    expect(legacy.contextWindow).toBeNull();
    expect(legacy.releaseDate).toBeNull();
  });

  it("is safe against malformed payloads", () => {
    expect(parseArtificialAnalysisModels(null, T)).toEqual([]);
    expect(parseArtificialAnalysisModels(undefined, T)).toEqual([]);
    expect(parseArtificialAnalysisModels("nope", T)).toEqual([]);
    expect(parseArtificialAnalysisModels({ data: "not-an-array" }, T)).toEqual([]);
    expect(parseArtificialAnalysisModels({ data: [1, null, [nested()]] }, T)).toHaveLength(0);
  });

  it("ignores non-finite numbers (NaN/Infinity → null)", () => {
    const models = parseArtificialAnalysisModels(
      { data: [{ id: "x", name: "X", evaluations: { artificial_analysis_intelligence_index: Number.NaN } }] },
      T,
    );
    expect(models[0]!.intelligenceIndex).toBeNull();
  });
});

function nested(): unknown {
  return { weird: true };
}

/** Real-shaped OpenRouter /api/v1/models record (per-token string pricing). */
function openRouterPayload() {
  return {
    data: [
      {
        id: "openai/gpt-4o",
        name: "OpenAI: GPT-4o",
        created: 1_715_352_320,
        context_length: 128_000,
        architecture: { modality: "text->text", tokenizer: "tiktoken" },
        pricing: { prompt: "0.0000025", completion: "0.00001", request: "0", image: "0.003613" },
        top_provider: { context_length: 128_000, max_completion_tokens: 16384 },
      },
      {
        id: "meta-llama/llama-3.3-70b-instruct:free",
        name: "Meta: Llama 3.3 70B Instruct (free)",
        context_length: 131_072,
        pricing: { prompt: "0", completion: "0" },
      },
      {
        id: "vendor/negative",
        name: "Negative Price",
        pricing: { prompt: "-0.5", completion: "definitely-not-a-number" },
        context_length: -10,
      },
      { name: "no id" },
    ],
  };
}

describe("parseOpenRouterModels", () => {
  it("converts per-token string prices to per-1M USD honestly", () => {
    const models = parseOpenRouterModels(openRouterPayload(), T);
    expect(models).toHaveLength(3);
    const gpt4o = models[0]!;
    expect(gpt4o.source).toBe("openrouter");
    expect(gpt4o.id).toBe("openai/gpt-4o");
    expect(gpt4o.creator).toBe("openai");
    expect(gpt4o.inputPricePer1m).toBeCloseTo(2.5, 6);
    expect(gpt4o.outputPricePer1m).toBeCloseTo(10, 6);
    expect(gpt4o.contextWindow).toBe(128_000);
    expect(gpt4o.intelligenceIndex).toBeNull(); // OpenRouter publishes no scores
    expect(gpt4o.outputTokensPerSec).toBeNull();
    expect(gpt4o.releaseDate).toBeNull();
  });

  it("keeps zero prices (free tier) and ignores negative/NaN prices", () => {
    const models = parseOpenRouterModels(openRouterPayload(), T);
    const free = models[1]!;
    expect(free.inputPricePer1m).toBe(0);
    expect(free.outputPricePer1m).toBe(0);
    const negative = models[2]!;
    expect(negative.inputPricePer1m).toBeNull();
    expect(negative.outputPricePer1m).toBeNull();
    expect(negative.contextWindow).toBeNull();
  });

  it("is safe against malformed payloads", () => {
    expect(parseOpenRouterModels(null, T)).toEqual([]);
    expect(parseOpenRouterModels({}, T)).toEqual([]);
    expect(parseOpenRouterModels({ data: [42, null] }, T)).toEqual([]);
  });
});

const sampleRecords: BenchmarkModelRecord[] = [
  {
    id: "uuid-a",
    name: "Model A",
    slug: "model-a",
    creator: "OpenAI",
    source: "artificial_analysis",
    intelligenceIndex: 55,
    codingIndex: 60,
    agenticIndex: 50,
    outputTokensPerSec: 120,
    ttftSeconds: 0.9,
    inputPricePer1m: 4,
    outputPricePer1m: 20,
    contextWindow: null,
    releaseDate: null,
    fetchedAt: T,
  },
  {
    id: "uuid-b",
    name: "Model B",
    slug: "model-b",
    creator: "DeepSeek",
    source: "artificial_analysis",
    intelligenceIndex: 40,
    codingIndex: 62,
    agenticIndex: 45,
    outputTokensPerSec: 180,
    ttftSeconds: 0.4,
    inputPricePer1m: 0.5,
    outputPricePer1m: 1.5,
    contextWindow: null,
    releaseDate: null,
    fetchedAt: T,
  },
  {
    id: "openai/gpt-4o",
    name: "OpenAI: GPT-4o",
    slug: "openai/gpt-4o",
    creator: "openai",
    source: "openrouter",
    intelligenceIndex: null,
    codingIndex: null,
    agenticIndex: null,
    outputTokensPerSec: null,
    ttftSeconds: null,
    inputPricePer1m: 2.5,
    outputPricePer1m: 10,
    contextWindow: 128_000,
    releaseDate: null,
    fetchedAt: T,
  },
];

describe("computeBenchmarkRecommendations", () => {
  it("ranks each task kind strictly from real non-null metrics", () => {
    const { recommendations, unavailableKinds } = computeBenchmarkRecommendations(sampleRecords);
    const byKind = new Map(recommendations.map((r) => [r.taskKind, r]));
    expect(byKind.get("coding")?.modelId).toBe("uuid-b"); // coding 62 > 60
    expect(byKind.get("reasoning")?.modelId).toBe("uuid-a"); // intelligence 55
    expect(byKind.get("fast")?.modelId).toBe("uuid-b"); // 180 tok/s
    expect(byKind.get("budget")?.modelId).toBe("uuid-b"); // $1.5/1M lowest
    expect(byKind.get("long_context")?.modelId).toBe("openai/gpt-4o"); // only context reporter
    // Every kind that has at least one reporter is available here.
    expect(unavailableKinds).toHaveLength(0);
  });

  it("reports honest unavailableKinds when no source reports a metric", () => {
    const openRouterOnly = sampleRecords.filter((r) => r.source === "openrouter");
    const { recommendations, unavailableKinds } = computeBenchmarkRecommendations(openRouterOnly);
    const kinds = new Set(unavailableKinds.map((u) => u.taskKind));
    expect(kinds).toEqual(new Set(["coding", "reasoning", "fast"]));
    expect(unavailableKinds.find((u) => u.taskKind === "coding")?.reason).toMatch(/Artificial Analysis/i);
    expect(recommendations.map((r) => r.taskKind).sort()).toEqual(["budget", "long_context"]);
  });

  it("matches user profiles via normalized model id/slug and returns null otherwise", () => {
    const profiles = [
      { id: "p1", name: "Work GPT", defaultModel: "gpt-4o" },
      { id: "p2", name: "Deep", defaultModel: "vendor/missing-model" },
    ];
    const { recommendations } = computeBenchmarkRecommendations(sampleRecords, profiles);
    const longContext = recommendations.find((r) => r.taskKind === "long_context")!;
    expect(longContext.matchedProfileId).toBe("p1");
    expect(longContext.matchedProfileName).toBe("Work GPT");
    const coding = recommendations.find((r) => r.taskKind === "coding")!;
    expect(coding.matchedProfileId).toBeNull();
    expect(coding.matchedProfileName).toBeNull();
  });

  it("handles empty inputs without throwing", () => {
    const { recommendations, unavailableKinds } = computeBenchmarkRecommendations([]);
    expect(recommendations).toHaveLength(0);
    expect(unavailableKinds).toHaveLength(5);
  });
});

describe("model key matching", () => {
  it("normalizes keys", () => {
    expect(normalizeBenchmarkModelKey(" GPT-4o ")).toBe("gpt-4o");
    expect(normalizeBenchmarkModelKey("GPT-4O")).toBe("gpt-4o");
    expect(normalizeBenchmarkModelKey("openai/gpt-4o")).toBe("openai/gpt-4o");
  });

  it("matches bare refs against vendor-prefixed record ids and vice versa", () => {
    const record = sampleRecords[2]!; // openai/gpt-4o
    expect(benchmarkModelMatchesRef(record, "gpt-4o")).toBe(true);
    expect(benchmarkModelMatchesRef(record, "openai/gpt-4o")).toBe(true);
    expect(benchmarkModelMatchesRef(record, "claude-3")).toBe(false);
    expect(findBenchmarkProfileMatch(record, [{ id: "p", name: "P", defaultModel: "GPT-4O" }])?.id).toBe("p");
  });
});
