import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalBenchmarkService,
  scanClaudeBenchmarkSamples,
  scanCodexBenchmarkSamples,
  scanPiBenchmarkSamples,
} from "./local-benchmark-service.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-local-bench-svc-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("local-benchmark-service (synthetic JSONL + TTL cache)", () => {
  it("subtracts cached_input_tokens for Codex (OpenAI subset accounting)", () => {
    const dir = makeTempDir();
    const sessionDir = join(dir, "2026", "12");
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(
      join(sessionDir, "rollout.jsonl"),
      [
        JSON.stringify({ type: "session_meta", payload: { model_provider: "openai" } }),
        JSON.stringify({ type: "turn_context", payload: { model: "gpt-5" } }),
        JSON.stringify({
          type: "event_msg",
          timestamp: "2026-12-01T10:00:00.000Z",
          payload: {
            type: "token_count",
            info: {
              last_token_usage: {
                input_tokens: 1000,
                cached_input_tokens: 600,
                output_tokens: 120,
                reasoning_output_tokens: 30,
              },
            },
          },
        }),
      ].join("\n"),
    );

    const res = scanCodexBenchmarkSamples(dir);
    expect(res.info.state).toBe("available");
    expect(res.samples).toHaveLength(1);
    expect(res.samples[0]!.inputTokens).toBe(400);
    expect(res.samples[0]!.cacheReadTokens).toBe(600);
    expect(res.samples[0]!.outputTokens).toBe(120);
    expect(res.samples[0]!.reasoningTokens).toBe(30);
    expect(res.samples[0]!.model).toBe("gpt-5");
  });

  it("deduplicates Claude Code entries by message.id and keeps Anthropic disjoint cache", () => {
    const dir = makeTempDir();
    const proj = join(dir, "proj-a");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "session.jsonl"),
      [
        // Streaming placeholder (should be replaced by final entry with same id)
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-01T10:00:00.000Z",
          message: {
            id: "msg_1",
            model: "claude-sonnet-4",
            content: [{ type: "text", text: "SECRET_PROSE_1" }],
            usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 500 },
          },
        }),
        // Final entry for msg_1
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-01T10:00:02.000Z",
          message: {
            id: "msg_1",
            model: "claude-sonnet-4",
            content: [{ type: "text", text: "SECRET_PROSE_FINAL" }],
            usage: { input_tokens: 100, output_tokens: 150, cache_read_input_tokens: 500, cache_creation_input_tokens: 50 },
          },
        }),
        // Zero placeholder (ignored)
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-01T10:00:03.000Z",
          message: {
            id: "msg_empty",
            model: "claude-sonnet-4",
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        }),
      ].join("\n"),
    );

    const res = scanClaudeBenchmarkSamples(dir);
    expect(res.samples).toHaveLength(1);
    const s = res.samples[0]!;
    // Disjoint Anthropic cache: input stays 100, NOT subtracted.
    expect(s.inputTokens).toBe(100);
    expect(s.outputTokens).toBe(150);
    expect(s.cacheReadTokens).toBe(500);
    expect(s.cacheWriteTokens).toBe(50);
    expect(JSON.stringify(res)).not.toContain("SECRET_PROSE");
  });

  it("extracts Pi usage and caches results for TTL until refresh is requested", () => {
    const base = makeTempDir();
    const piDir = join(base, "pi");
    const piProj = join(piDir, "encoded-cwd");
    mkdirSync(piProj, { recursive: true });
    const sessionFile = join(piProj, "2026_abc.jsonl");
    const line1 = JSON.stringify({ type: "session", id: "abc", cwd: "/tmp/proj" });
    const line2 = JSON.stringify({ type: "model_change", provider: "anthropic", modelId: "claude-sonnet-4" });
    const line3 = JSON.stringify({
      type: "message",
      timestamp: "2026-12-01T10:00:00.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "HIDDEN_PI_BODY" }],
        usage: { input: 200, output: 80, cacheRead: 100, cost: { total: 0.005 } },
      },
    });
    writeFileSync(sessionFile, [line1, line2, line3].join("\n"));

    const piRes = scanPiBenchmarkSamples(piDir);
    expect(piRes.samples).toHaveLength(1);
    expect(JSON.stringify(piRes)).not.toContain("HIDDEN_PI_BODY");

    let clock = 1_000_000;
    const svc = new LocalBenchmarkService({
      now: () => clock,
      cacheTtlMs: 60_000,
      roots: {
        bbAgentMetricsDbPath: join(base, "absent-bb-metrics.db"),
        bbDbPath: join(base, "absent-bb.db"),
        t3DbPath: join(base, "absent-t3.db"),
        opencodeDbPath: join(base, "absent-oc.db"),
        noodlecupDbPath: join(base, "absent-nc.db"),
        piSessionsDir: piDir,
        codexSessionsDir: join(base, "absent-codex"),
        claudeProjectsDir: join(base, "absent-claude"),
        antigravityBrainDirs: [join(base, "absent-agy")],
      },
    });

    const first = svc.getLocalBenchmarks({ tzOffsetMin: 0 });
    expect(first.totalSamples).toBe(1);
    expect(first.sources.filter((s) => s.state === "absent")).toHaveLength(8);

    // Append another assistant message while within TTL.
    const line4 = JSON.stringify({
      type: "message",
      timestamp: "2026-12-01T10:05:00.000Z",
      message: {
        role: "assistant",
        usage: { input: 300, output: 90, cost: { total: 0.006 } },
      },
    });
    writeFileSync(sessionFile, [line1, line2, line3, line4].join("\n"));

    clock += 10_000;
    expect(svc.getLocalBenchmarks({ tzOffsetMin: 0 }).totalSamples).toBe(1); // cached
    expect(svc.getLocalBenchmarks({ tzOffsetMin: 0, refresh: true }).totalSamples).toBe(2); // refreshed
  });
});
