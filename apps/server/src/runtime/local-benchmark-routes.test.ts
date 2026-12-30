import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { LocalBenchmarkResponse, LocalBenchmarkSourceInfo } from "@noodlecup/domain";
import { registerLocalBenchmarkRoutes } from "./local-benchmark-routes.js";
import type { LocalBenchmarkService } from "./local-benchmark-service.js";

function makeService() {
  const sampleResponse: LocalBenchmarkResponse = {
    generatedAt: 1_700_000_000_000,
    tzOffsetMin: 240,
    sinceDays: 30,
    totalSamples: 0,
    sources: [],
    models: [],
    modelRollups: [],
    heatmap: [],
    advice: [],
  };
  const sources: LocalBenchmarkSourceInfo[] = [
    {
      source: "pi",
      label: "Pi",
      path: "/tmp/pi",
      state: "absent",
      sizeBytes: null,
      sampleCount: 0,
      firstSeenAt: null,
      lastSeenAt: null,
      error: null,
    },
  ];
  const getLocalBenchmarks = vi.fn(() => sampleResponse);
  const getSources = vi.fn(() => sources);
  return {
    svc: { getLocalBenchmarks, getSources } as unknown as LocalBenchmarkService,
    getLocalBenchmarks,
    getSources,
  };
}

describe("local-benchmark-routes", () => {
  it("passes query params to service and rejects invalid sources with 400", async () => {
    const app = Fastify();
    const { svc, getLocalBenchmarks, getSources } = makeService();
    registerLocalBenchmarkRoutes(app, svc);

    const okRes = await app.inject({
      method: "GET",
      url: "/api/benchmarks/local?refresh=1&tzOffsetMin=240&source=opencode&model=claude&sinceDays=30",
    });
    expect(okRes.statusCode).toBe(200);
    expect(getLocalBenchmarks).toHaveBeenCalledWith({
      refresh: true,
      tzOffsetMin: 240,
      source: "opencode",
      model: "claude",
      sinceDays: 30,
    });

    const badRes = await app.inject({ method: "GET", url: "/api/benchmarks/local?source=bogus" });
    expect(badRes.statusCode).toBe(400);

    const srcRes = await app.inject({ method: "GET", url: "/api/benchmarks/local/sources?refresh=true" });
    expect(srcRes.statusCode).toBe(200);
    expect(getSources).toHaveBeenCalledWith(true);

    await app.close();
  });
});
