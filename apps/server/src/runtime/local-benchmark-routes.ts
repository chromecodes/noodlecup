import type { FastifyInstance } from "fastify";
import { LOCAL_BENCHMARK_SOURCES, type LocalBenchmarkSourceId } from "@noodlecup/domain";
import type { LocalBenchmarkService } from "./local-benchmark-service.js";

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function parseSource(raw: string | undefined): LocalBenchmarkSourceId | null | "invalid" {
  if (!raw || raw === "all") return null;
  return (LOCAL_BENCHMARK_SOURCES as readonly string[]).includes(raw)
    ? (raw as LocalBenchmarkSourceId)
    : "invalid";
}

function parseFiniteInt(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/**
 * Local session benchmark routes (docs/local-session-benchmark-blueprint.md §3.4).
 * Strictly read-only endpoints backed by the 5-min TTL in-memory cache.
 */
export function registerLocalBenchmarkRoutes(
  app: FastifyInstance,
  service: LocalBenchmarkService,
): void {
  app.get("/api/benchmarks/local", async (req, reply) => {
    const q = req.query as {
      refresh?: string;
      tzOffsetMin?: string;
      source?: string;
      model?: string;
      sinceDays?: string;
    };
    const source = parseSource(q.source);
    if (source === "invalid") {
      return reply
        .code(400)
        .send(bad(400, `invalid source — expected one of ${LOCAL_BENCHMARK_SOURCES.join(", ")}`));
    }
    const tzOffsetMin = parseFiniteInt(q.tzOffsetMin);
    const sinceDays = parseFiniteInt(q.sinceDays);
    return service.getLocalBenchmarks({
      refresh: q.refresh === "1" || q.refresh === "true",
      ...(tzOffsetMin !== null ? { tzOffsetMin: Math.max(-840, Math.min(840, tzOffsetMin)) } : {}),
      sinceDays: sinceDays !== null && sinceDays > 0 ? Math.min(sinceDays, 3650) : null,
      source,
      model: q.model?.trim() ? q.model.trim() : null,
    });
  });

  app.get("/api/benchmarks/local/sources", async (req) => {
    const q = req.query as { refresh?: string };
    const sources = service.getSources(q.refresh === "1" || q.refresh === "true");
    return { sources };
  });
}
