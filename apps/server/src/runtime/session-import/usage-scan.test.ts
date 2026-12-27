import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageSummary } from "@noodlecup/domain";
import { computeUsageWindow, writeSyntheticOpencodeDb } from "@noodlecup/db";
import {
  LOCAL_USAGE_CACHE_TTL_MS,
  clearLocalUsageCache,
  mergeUsageSummaries,
  scanLocalUsage,
} from "./usage-scan.js";
import type { SessionImportRoots } from "./types.js";

function emptySummary(nowMs: number, range: "24h" | "7d" | "30d" = "7d"): UsageSummary {
  const win = computeUsageWindow(range, nowMs, 0);
  return {
    range,
    sinceMs: win.sinceMs,
    untilMs: win.untilMs,
    tzOffsetMin: 0,
    granularity: range === "24h" ? "hour" : "day",
    overall: {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      costUsd: null,
      eventCount: 0,
      threadCount: 0,
      providerCount: 0,
    },
    buckets: [],
    heatmap: { rows: [], cells: [] },
    byProvider: [],
    byModel: [],
    byThread: [],
  };
}

describe("usage-scan (read-only local usage aggregator)", () => {
  let home: string;
  let roots: SessionImportRoots;
  const now = Date.UTC(2026, 5, 10, 12, 0, 0);
  const SECRET_CANARY = "PRIVATE_MESSAGE_BODY_CANARY_9f8e7d";

  beforeEach(() => {
    clearLocalUsageCache();
    home = mkdtempSync(join(tmpdir(), "nc-usage-scan-"));

    // Pi fixture (2 sessions: one fresh, one already imported)
    const piDir = join(home, "pi-sessions", "--home-demo-proj--");
    mkdirSync(piDir, { recursive: true });
    writeFileSync(
      join(piDir, "2026-06-10T10-00-00-000Z_pi-fresh.jsonl"),
      [
        JSON.stringify({ type: "session", version: 3, id: "pi-fresh", timestamp: new Date(now - 2 * 3_600_000).toISOString(), cwd: "/home/demo/proj" }),
        JSON.stringify({ type: "message", id: "m1", timestamp: new Date(now - 2 * 3_600_000).toISOString(), message: { role: "user", content: [{ type: "text", text: SECRET_CANARY }], timestamp: new Date(now - 2 * 3_600_000).toISOString() } }),
        JSON.stringify({ type: "message", id: "m2", timestamp: new Date(now - 3_600_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: SECRET_CANARY }], model: "acme/pi-model", usage: { input: 100, output: 50, cacheRead: 78000, cacheWrite: 10, reasoning: 40, cost: { total: 0.05 } }, timestamp: new Date(now - 3_600_000).toISOString() } }),
      ].join("\n"),
    );
    writeFileSync(
      join(piDir, "2026-06-10T09-00-00-000Z_pi-imported.jsonl"),
      [
        JSON.stringify({ type: "session", version: 3, id: "pi-imported", timestamp: new Date(now - 3 * 3_600_000).toISOString(), cwd: "/home/demo/proj" }),
        JSON.stringify({ type: "message", id: "m1", timestamp: new Date(now - 3 * 3_600_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "already imported" }], model: "acme/pi-model", usage: { input: 500, output: 200, cost: { total: 0.25 } }, timestamp: new Date(now - 3 * 3_600_000).toISOString() } }),
      ].join("\n"),
    );

    // OpenCode synthetic DB (session-level totals fallback, incl. real
    // reasoning/cache columns verified against the on-disk OpenCode schema).
    const ocPath = join(home, "opencode.db");
    writeSyntheticOpencodeDb(ocPath, {
      sessionId: "oc-1",
      title: "Synthetic OC Task",
      directory: "/tmp/oc",
      model: "oc-model",
      userText: SECRET_CANARY,
      createdAt: now - 4 * 3_600_000,
      updatedAt: now - 3_600_000,
      inputTokens: 200,
      outputTokens: 100,
      costUsd: 0.02,
      reasoningTokens: 15,
      cacheReadTokens: 900,
      cacheWriteTokens: 5,
    });

    // Antigravity fixture (cost MUST stay honest null)
    const agyBrain = join(home, "agy-brain");
    const agyId = "11111111-2222-3333-4444-555555555555";
    mkdirSync(join(agyBrain, agyId, ".system_generated", "logs"), { recursive: true });
    writeFileSync(
      join(agyBrain, agyId, ".system_generated", "logs", "transcript.jsonl"),
      [
        JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: new Date(now - 2 * 3_600_000).toISOString(), content: SECRET_CANARY }),
        JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: new Date(now - 90 * 60_000).toISOString(), content: SECRET_CANARY, input_tokens: 40, output_tokens: 20, model: "gemini-test" }),
      ].join("\n"),
    );

    roots = {
      piSessionsDir: join(home, "pi-sessions"),
      opencodeDbPath: ocPath,
      antigravityBrainDirs: [agyBrain],
    };
  });

  afterEach(() => {
    clearLocalUsageCache();
    rmSync(home, { recursive: true, force: true });
  });

  it("scans Pi, OpenCode, and Antigravity without retaining message bodies", () => {
    const res = scanLocalUsage({ roots, nowMs: now });
    expect(res.info.error).toBeNull();
    expect(res.info.piSessions).toBe(2);
    expect(res.info.opencodeSessions).toBe(1);
    expect(res.info.antigravitySessions).toBe(1);
    // Zero message text anywhere in returned structure.
    expect(JSON.stringify(res)).not.toContain(SECRET_CANARY);

    const agy = res.sessions.find((s) => s.source === "antigravity");
    if (agy) {
      for (const e of agy.events) expect(e.costUsd).toBeNull();
    }
    const piFresh = res.sessions.find((s) => s.source === "pi" && s.externalId === "pi-fresh")!;
    expect(piFresh.events).toHaveLength(1);
    expect(piFresh.events[0]).toMatchObject({
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: 40,
      cacheReadTokens: 78000,
      cacheWriteTokens: 10,
      costUsd: 0.05,
    });
    // OpenCode session-level fallback carries real reasoning/cache totals.
    const oc = res.sessions.find((s) => s.source === "opencode")!;
    expect(oc.events[0]).toMatchObject({ reasoningTokens: 15, cacheReadTokens: 900, cacheWriteTokens: 5 });
  });

  it("aggregates real reasoning + cache read from Pi & OpenCode while Antigravity stays null", () => {
    const scan = scanLocalUsage({ roots, nowMs: now });
    const merged = mergeUsageSummaries(emptySummary(now, "7d"), scan.sessions, {
      source: "all",
      importedKeys: new Set(),
      localInfo: scan.info,
    });
    // Pi (40/78000/10) + OpenCode session-level (15/900/5); pi-imported and
    // Antigravity report nothing for these fields (null never becomes 0).
    expect(merged.overall.reasoningTokens).toBe(55);
    expect(merged.overall.cacheReadTokens).toBe(78900);
    expect(merged.overall.cacheWriteTokens).toBe(15);
    // Antigravity events keep honest nulls for reasoning/cache.
    const agy = scan.sessions.find((s) => s.source === "antigravity")!;
    for (const e of agy.events) {
      expect(e.reasoningTokens).toBeNull();
      expect(e.cacheReadTokens).toBeNull();
      expect(e.cacheWriteTokens).toBeNull();
    }
    // A window with no reporters at all keeps null (never fabricated 0).
    const empty = mergeUsageSummaries(
      emptySummary(now, "7d"),
      [{
        source: "antigravity" as const,
        externalId: "ag-only",
        title: "AG only",
        model: null,
        updatedAt: now - 3_600_000,
        events: [{ at: now - 3_600_000, inputTokens: 10, outputTokens: 5, costUsd: null, model: null }],
      }],
      { source: "all", importedKeys: new Set() },
    );
    expect(empty.overall.reasoningTokens).toBeNull();
    expect(empty.overall.cacheReadTokens).toBeNull();
  });

  it("merges local + Noodlecup with zero double-counting of imported threads", () => {
    const scan = scanLocalUsage({ roots, nowMs: now });
    const base = emptySummary(now, "7d");
    base.overall = {
      inputTokens: 500,
      outputTokens: 200,
      totalTokens: 700,
      costUsd: 0.25,
      eventCount: 1,
      threadCount: 1,
      providerCount: 1,
    };
    base.byProvider = [
      {
        profileId: "prof-1",
        profileName: "Pi App",
        harnessId: "pi",
        accountLabel: null,
        planLabel: null,
        inputTokens: 500,
        outputTokens: 200,
        totalTokens: 700,
        costUsd: 0.25,
        eventCount: 1,
        threadCount: 1,
      },
    ];
    base.byThread = [
      {
        threadId: "thr-imported",
        title: "Imported Pi",
        projectId: null,
        profileId: "prof-1",
        harnessId: "pi",
        model: "acme/pi-model",
        inputTokens: 500,
        outputTokens: 200,
        totalTokens: 700,
        costUsd: 0.25,
        eventCount: 1,
        lastEventAt: now - 3 * 3_600_000,
      },
    ];

    const importedKeys = new Set(["import:pi:pi-imported"]);
    const merged = mergeUsageSummaries(base, scan.sessions, {
      source: "all",
      importedKeys,
      localInfo: scan.info,
    });

    expect(merged.source).toBe("all");
    expect(merged.localScan?.dedupedImported).toBe(1);
    // `pi-imported` MUST NOT be double-counted (its 500/200/0.25 comes only from Noodlecup).
    const piLocalThread = merged.byThread.find((t) => t.threadId === "local:pi:pi-imported");
    expect(piLocalThread).toBeUndefined();
    const piFreshThread = merged.byThread.find((t) => t.threadId === "local:pi:pi-fresh");
    expect(piFreshThread?.origin).toBe("local");
    const appThread = merged.byThread.find((t) => t.threadId === "thr-imported");
    expect(appThread?.origin).toBe("noodlecup");
    expect(merged.heatmap.rows).toHaveLength(7);
  });

  it("supports source=local (unfiltered local sessions) and source=noodlecup (pure SQLite)", () => {
    const scan = scanLocalUsage({ roots, nowMs: now });
    const base = emptySummary(now, "7d");
    const importedKeys = new Set(["import:pi:pi-imported"]);

    const localOnly = mergeUsageSummaries(base, scan.sessions, {
      source: "local",
      importedKeys,
      localInfo: scan.info,
    });
    expect(localOnly.source).toBe("local");
    // In source=local, imported key is NOT hidden (no Noodlecup row to double-count against).
    expect(localOnly.localScan?.dedupedImported).toBe(0);
    expect(localOnly.byThread.some((t) => t.threadId === "local:pi:pi-imported")).toBe(true);
    expect(localOnly.byThread.every((t) => t.origin === "local")).toBe(true);

    const appOnly = mergeUsageSummaries(base, scan.sessions, {
      source: "noodlecup",
      importedKeys,
    });
    expect(appOnly.source).toBe("noodlecup");
    expect(appOnly.overall.eventCount).toBe(0);
    expect(appOnly.byThread).toHaveLength(0);

    // source=noodlecup passes SQLite-side reasoning/cache totals through untouched.
    base.overall.reasoningTokens = 7;
    base.overall.cacheReadTokens = 1234;
    const appOnly2 = mergeUsageSummaries(base, scan.sessions, { source: "noodlecup", importedKeys });
    expect(appOnly2.overall.reasoningTokens).toBe(7);
    expect(appOnly2.overall.cacheReadTokens).toBe(1234);
  });

  it("filters events to the requested window and respects honest null cost", () => {
    const oldAt = now - 20 * 24 * 3_600_000;
    const merged = mergeUsageSummaries(
      emptySummary(now, "7d"),
      [
        {
          source: "antigravity",
          externalId: "ag-old",
          title: "Old",
          model: "gemini-x",
          updatedAt: oldAt,
          events: [{ at: oldAt, inputTokens: 999, outputTokens: 1, costUsd: null, model: "gemini-x" }],
        },
        {
          source: "antigravity",
          externalId: "ag-new",
          title: "New",
          model: "gemini-x",
          updatedAt: now - 3_600_000,
          events: [{ at: now - 3_600_000, inputTokens: 40, outputTokens: 10, costUsd: null, model: "gemini-x" }],
        },
      ],
      { source: "all", importedKeys: new Set() },
    );
    expect(merged.overall.eventCount).toBe(1);
    expect(merged.overall.inputTokens).toBe(40);
    expect(merged.overall.outputTokens).toBe(10);
    expect(merged.overall.costUsd).toBeNull();
  });

  it("caches scan results for 60s TTL and bypasses cache when refresh=true", () => {
    const first = scanLocalUsage({ roots, nowMs: now });
    expect(first.info.piSessions).toBe(2);

    // Add a 3rd Pi session file after the first scan.
    const piDir = join(home, "pi-sessions", "--home-demo-proj--");
    writeFileSync(
      join(piDir, "2026-06-10T11-00-00-000Z_pi-third.jsonl"),
      JSON.stringify({ type: "session", version: 3, id: "pi-third", timestamp: new Date(now).toISOString(), cwd: "/home/demo/proj" }),
    );

    // Inside TTL window → cached result still returned.
    const cached = scanLocalUsage({ roots, nowMs: now + LOCAL_USAGE_CACHE_TTL_MS - 1_000 });
    expect(cached.info.piSessions).toBe(2);

    // refresh=true → bypasses cache immediately.
    const refreshed = scanLocalUsage({ roots, nowMs: now + 5_000, refresh: true });
    expect(refreshed.info.piSessions).toBe(3);

    // After TTL expires → rescans automatically.
    const expired = scanLocalUsage({ roots, nowMs: now + 5_000 + LOCAL_USAGE_CACHE_TTL_MS + 1 });
    expect(expired.info.piSessions).toBe(3);
  });
});
