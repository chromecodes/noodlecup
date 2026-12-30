import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  readBbAgentMetricsSamples,
  readBbThreadSamples,
  readNoodlecupBenchmarkSamples,
  readOpencodeBenchmarkSamples,
  readT3BenchmarkSamples,
} from "./local-benchmark-reader.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-local-bench-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("local-benchmark-reader (strictly read-only synthetic DBs)", () => {
  it("returns absent when DB files do not exist", () => {
    const missing = join(makeTempDir(), "does-not-exist.db");
    expect(readBbAgentMetricsSamples(missing).state).toBe("absent");
    expect(readBbThreadSamples(missing).state).toBe("absent");
    expect(readT3BenchmarkSamples(missing).state).toBe("absent");
    expect(readOpencodeBenchmarkSamples(missing).state).toBe("absent");
    expect(readNoodlecupBenchmarkSamples(missing).state).toBe("absent");
  });

  it("extracts bb_agent_metrics without leaking prompt or thread_title prose", () => {
    const dbPath = join(makeTempDir(), "agent-metrics.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE turns (
        turn_id TEXT, thread_id TEXT, thread_title TEXT, start_ms INTEGER, end_ms INTEGER,
        duration_ms INTEGER, tool_ms INTEGER, think_ms INTEGER, write_ms INTEGER, model_ms INTEGER,
        model TEXT, prompt TEXT, calls INTEGER, failures INTEGER
      );
    `);
    db.prepare(`INSERT INTO turns VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      "t1", "th1", "SECRET_TITLE_DO_NOT_LEAK", 1_700_000_000_000, 1_700_000_005_000,
      5000, 1000, 800, 200, 3000, "anthropic/claude-sonnet-4", "SECRET_PROMPT_DO_NOT_LEAK", 4, 1,
    );
    db.close();

    const res = readBbAgentMetricsSamples(dbPath);
    expect(res.state).toBe("available");
    expect(res.samples).toHaveLength(1);
    const s = res.samples[0]!;
    expect(s.durationMs).toBe(5000);
    expect(s.modelMs).toBe(3000);
    expect(s.thinkMs).toBe(800);
    expect(s.toolMs).toBe(1000);
    expect(s.callCount).toBe(4);
    expect(s.failureCount).toBe(1);
    expect(s.status).toBe("error");
    const json = JSON.stringify(res);
    expect(json).not.toContain("SECRET_TITLE_DO_NOT_LEAK");
    expect(json).not.toContain("SECRET_PROMPT_DO_NOT_LEAK");
  });

  it("extracts bb thread statuses and failure kinds without leaking titles", () => {
    const dbPath = join(makeTempDir(), "bb.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE threads (
        id TEXT, provider_id TEXT, model_override TEXT, title TEXT, status TEXT,
        status_changed_at INTEGER, failure_kind TEXT, deleted_at INTEGER, created_at INTEGER, updated_at INTEGER
      );
    `);
    db.prepare(`INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      "th1", "codex", "gpt-5", "TOP_SECRET_TITLE", "error", 1_700_000_000_000, "rate_limit_429", null, 1_700_000_000_000, 1_700_000_000_000,
    );
    db.prepare(`INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      "th2", "claude", "claude-sonnet-4", "OK_TITLE", "idle", 1_700_000_010_000, null, null, 1_700_000_010_000, 1_700_000_010_000,
    );
    db.close();

    const res = readBbThreadSamples(dbPath);
    expect(res.state).toBe("available");
    expect(res.samples).toHaveLength(2);
    expect(res.samples[0]!.status).toBe("ok");
    expect(res.samples[1]!.status).toBe("rate_limited");
    expect(JSON.stringify(res)).not.toContain("TOP_SECRET_TITLE");
  });

  it("extracts t3 orchestration_v2_projection_provider_turns with usage & error classification", () => {
    const dbPath = join(makeTempDir(), "statev2.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE orchestration_v2_projection_runs (
        run_id TEXT, provider TEXT, provider_instance_id TEXT, provider_thread_id TEXT,
        status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_turns (
        provider_turn_id TEXT, provider_thread_id TEXT, status TEXT,
        started_at TEXT, completed_at TEXT, payload_json TEXT
      );
    `);
    db.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?,?)`).run(
      "r1", "codex", "codex_1", "pt1", "completed", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:05.000Z",
      JSON.stringify({ modelSelection: { modelId: "gpt-5" } }),
    );
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns VALUES (?,?,?,?,?,?)`).run(
      "t1", "pt1", "failed", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:04.000Z",
      JSON.stringify({
        error: { message: "429 Too Many Requests SECRET_DETAIL" },
        turnTokenUsage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 200 },
      }),
    );
    db.close();

    const res = readT3BenchmarkSamples(dbPath);
    expect(res.state).toBe("available");
    expect(res.samples).toHaveLength(1);
    const s = res.samples[0]!;
    expect(s.provider).toBe("codex");
    expect(s.model).toBe("gpt-5");
    expect(s.durationMs).toBe(4000);
    // OpenAI subset subtraction via normalizeUsagePayload!
    expect(s.inputTokens).toBe(600);
    expect(s.cacheReadTokens).toBe(400);
    expect(s.outputTokens).toBe(200);
    expect(s.status).toBe("rate_limited");
    expect(JSON.stringify(res)).not.toContain("SECRET_DETAIL");
  });

  it("extracts opencode v2 real TTFT, duration, tokens, and cost without message text", () => {
    const dbPath = join(makeTempDir(), "opencode.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, model TEXT);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
    `);
    db.prepare(`INSERT INTO session_v2 VALUES (?,?)`).run("s1", "anthropic/claude-sonnet-4");
    db.prepare(`INSERT INTO session_message VALUES (?,?,?,?,?)`).run(
      "m1", "s1", "assistant", 1_700_000_000_000,
      JSON.stringify({
        time: { created: 1_700_000_000_000, firstToken: 1_700_000_001_200, completed: 1_700_000_005_000 },
        model: { id: "claude-sonnet-4", providerID: "anthropic" },
        content: [{ type: "text", text: "SECRET_ASSISTANT_BODY" }],
        cost: 0.025,
        tokens: { input: 500, output: 150, reasoning: 50, cache: { read: 200, write: 100 } },
        finish: "stop",
      }),
    );
    db.close();

    const res = readOpencodeBenchmarkSamples(dbPath);
    expect(res.state).toBe("available");
    expect(res.samples).toHaveLength(1);
    const s = res.samples[0]!;
    expect(s.ttftMs).toBe(1200);
    expect(s.durationMs).toBe(5000);
    expect(s.inputTokens).toBe(500);
    expect(s.outputTokens).toBe(150);
    expect(s.reasoningTokens).toBe(50);
    expect(s.cacheReadTokens).toBe(200);
    expect(s.cacheWriteTokens).toBe(100);
    expect(s.costUsd).toBe(0.025);
    expect(JSON.stringify(res)).not.toContain("SECRET_ASSISTANT_BODY");
  });

  it("extracts noodlecup usage and error events read-only", () => {
    const dbPath = join(makeTempDir(), "noodlecup.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE profiles (id TEXT PRIMARY KEY, harness_id TEXT);
      CREATE TABLE threads (id TEXT PRIMARY KEY, profile_id TEXT, model TEXT);
      CREATE TABLE thread_events (id TEXT PRIMARY KEY, thread_id TEXT, type TEXT, payload_json TEXT, created_at INTEGER);
    `);
    db.prepare(`INSERT INTO profiles VALUES (?,?)`).run("p1", "claude");
    db.prepare(`INSERT INTO threads VALUES (?,?,?)`).run("th1", "p1", "claude-sonnet-4");
    db.prepare(`INSERT INTO thread_events VALUES (?,?,?,?,?)`).run(
      "e1", "th1", "usage", JSON.stringify({ inputTokens: 800, outputTokens: 200, costUsd: 0.01 }), 1_700_000_000_000,
    );
    db.prepare(`INSERT INTO thread_events VALUES (?,?,?,?,?)`).run(
      "e2", "th1", "error", JSON.stringify({ message: "Request timed out SECRET_ERR" }), 1_700_000_010_000,
    );
    db.close();

    const res = readNoodlecupBenchmarkSamples(dbPath);
    expect(res.state).toBe("available");
    expect(res.samples).toHaveLength(2);
    expect(res.samples[0]!.status).toBe("timeout");
    expect(res.samples[1]!.inputTokens).toBe(800);
    expect(JSON.stringify(res)).not.toContain("SECRET_ERR");
  });
});
