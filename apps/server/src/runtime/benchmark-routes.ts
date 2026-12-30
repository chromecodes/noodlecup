import type { FastifyInstance } from "fastify";
import {
  BenchmarkKeyInputSchema,
  BENCHMARK_SOURCE_QUERY_VALUES,
  type BenchmarkSourceQueryValue,
} from "@noodlecup/domain";
import type { BenchmarkService } from "./benchmark-service.js";

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function parseSourceQuery(raw: string | undefined): BenchmarkSourceQueryValue | null {
  if (raw === undefined || raw === "") return "all";
  return (BENCHMARK_SOURCE_QUERY_VALUES as readonly string[]).includes(raw) ? (raw as BenchmarkSourceQueryValue) : null;
}

/**
 * Benchmarks routes (docs/benchmark-module-blueprint.md §3.3). Registered
 * once from `app.ts` with the shared `BenchmarkService`. The optional
 * Artificial Analysis key is stored in / deleted from the SecretStore and
 * never echoed — every response carries `keyConfigured: boolean` only.
 */
export function registerBenchmarkRoutes(app: FastifyInstance, service: BenchmarkService): void {
  app.get("/api/benchmarks/models", async (req, reply) => {
    const q = req.query as { refresh?: string; source?: string };
    const source = parseSourceQuery(q.source);
    if (source === null) {
      return reply.code(400).send(bad(400, `invalid source — expected one of ${BENCHMARK_SOURCE_QUERY_VALUES.join(", ")}`));
    }
    return service.getBenchmarks({ refresh: q.refresh === "1" || q.refresh === "true", source });
  });

  app.get("/api/benchmarks/status", async () => {
    const sources = await service.getStatus();
    return { sources };
  });

  app.post("/api/benchmarks/artificial-analysis-key", async (req, reply) => {
    const parsed = BenchmarkKeyInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(bad(400, parsed.error.issues[0]?.message ?? "invalid body"));
    }
    await service.setArtificialAnalysisKey(parsed.data.apiKey);
    return { ok: true, keyConfigured: true };
  });

  app.delete("/api/benchmarks/artificial-analysis-key", async () => {
    await service.clearArtificialAnalysisKey();
    return { ok: true, keyConfigured: false };
  });
}
