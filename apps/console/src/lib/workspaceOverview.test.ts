import { describe, expect, it } from "vitest";
import type { ListeningPortRecord } from "../api.js";
import type { ScheduledTaskRecord, ServiceInstanceRecord } from "./connectionsTypes.js";
import type { ProcessListResult, ProcessRecord } from "./phaseT9Types.js";
import type { SubagentSummary } from "./subagents.js";
import {
  EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT,
  computeCacheHitPct,
  formatRelativeTimeShort,
  summarizeWorkspaceOverview,
  totalProcessCpuPct,
} from "./workspaceOverview.js";

function makeService(overrides: Partial<ServiceInstanceRecord> = {}): ServiceInstanceRecord {
  return {
    id: "svc-1",
    actorId: "actor-1",
    projectId: null,
    name: "API",
    command: "node",
    args: ["server.js"],
    cwd: null,
    port: 4317,
    autoRestart: false,
    status: "stopped",
    pid: null,
    lastExitCode: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeProcess(overrides: Partial<ProcessRecord> = {}): ProcessRecord {
  return {
    id: "proc-1",
    kind: "terminal",
    label: "shell",
    backend: "pty",
    pid: 123,
    childCount: null,
    rssBytes: null,
    cpuPct: null,
    startedAt: 1000,
    attachCommand: null,
    status: "running",
    ...overrides,
  };
}

function makeSchedule(overrides: Partial<ScheduledTaskRecord> = {}): ScheduledTaskRecord {
  return {
    id: "task-1",
    actorId: "actor-1",
    projectId: null,
    threadId: null,
    name: "Nightly backup",
    prompt: "Run backup",
    cronExpression: "0 2 * * *",
    runAt: null,
    enabled: true,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    nextRunAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makePort(overrides: Partial<ListeningPortRecord> = {}): ListeningPortRecord {
  return {
    port: 4317,
    bind: "127.0.0.1",
    protocol: "tcp",
    pid: 123,
    processName: "node",
    isSelf: false,
    serviceId: null,
    serviceName: null,
    url: "http://127.0.0.1:4317",
    ...overrides,
  };
}

function makeSubagent(overrides: Partial<SubagentSummary> = {}): SubagentSummary {
  return {
    id: "sub-1",
    parentThreadId: "thr-1",
    title: "Worker",
    status: "idle",
    model: null,
    profileId: "prof-1",
    harnessId: "codex",
    updatedAt: 1000,
    eventCount: 2,
    forkSourceJson: null,
    depth: 1,
    ...overrides,
  };
}

describe("summarizeWorkspaceOverview", () => {
  it("keeps all section counts null when snapshot is empty (no fabricated zeros)", () => {
    const summary = summarizeWorkspaceOverview(EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT);
    expect(summary).toEqual({
      servicesRunning: null,
      servicesTotal: null,
      servicesErrored: null,
      processesCount: null,
      processesRssBytes: null,
      tasksEnabled: null,
      tasksTotal: null,
      tasksErrored: null,
      subagentsRunning: null,
      subagentsErrored: null,
      subagentsTotal: null,
      portsCount: null,
      activeBadgeCount: 0,
      errorCount: 0,
      hasError: false,
    });
  });

  it("summarizes empty arrays honestly as 0", () => {
    const summary = summarizeWorkspaceOverview({
      services: [],
      processes: { summary: null, processes: [] },
      schedules: [],
      subagents: [],
      threadStats: null,
      relay: null,
      ports: [],
    });
    expect(summary.servicesRunning).toBe(0);
    expect(summary.servicesTotal).toBe(0);
    expect(summary.processesCount).toBe(0);
    expect(summary.processesRssBytes).toBeNull();
    expect(summary.tasksEnabled).toBe(0);
    expect(summary.tasksTotal).toBe(0);
    expect(summary.subagentsRunning).toBe(0);
    expect(summary.subagentsTotal).toBe(0);
    expect(summary.portsCount).toBe(0);
    expect(summary.hasError).toBe(false);
  });

  it("counts unique listening ports (IPv4+IPv6 dual-bind counts once) and null when unavailable", () => {
    const dualBind = summarizeWorkspaceOverview({
      ...EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT,
      ports: [
        makePort({ port: 4317, bind: "127.0.0.1", protocol: "tcp" }),
        makePort({ port: 4317, bind: "::", protocol: "tcp6" }),
        makePort({ port: 5173, bind: "127.0.0.1", protocol: "tcp" }),
      ],
    });
    expect(dualBind.portsCount).toBe(2);

    const unavailable = summarizeWorkspaceOverview(EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT);
    expect(unavailable.portsCount).toBeNull();
  });

  it("counts running and errored services, tasks, subagents, and relay error", () => {
    const processes: ProcessListResult = {
      summary: {
        activeCount: 3,
        totalRssBytes: null,
        hostTotalMemBytes: 16_000_000_000,
        hostFreeMemBytes: 8_000_000_000,
        tmuxAvailable: true,
      },
      processes: [
        makeProcess({ id: "p1", rssBytes: 100 }),
        makeProcess({ id: "p2", rssBytes: 250 }),
        makeProcess({ id: "p3", rssBytes: null }),
      ],
    };

    const summary = summarizeWorkspaceOverview({
      services: [
        makeService({ id: "s1", status: "running" }),
        makeService({ id: "s2", status: "errored" }),
        makeService({ id: "s3", status: "stopped" }),
      ],
      processes,
      schedules: [
        makeSchedule({ id: "t1", enabled: true, lastStatus: "ok" }),
        makeSchedule({ id: "t2", enabled: false, lastStatus: "error" }),
      ],
      subagents: [
        makeSubagent({ id: "a1", status: "working" }),
        makeSubagent({ id: "a2", status: "failed" }),
        makeSubagent({ id: "a3", status: "idle" }),
      ],
      threadStats: null,
      relay: {
        enabled: true,
        relayUrl: "wss://relay.example",
        defaultRelayUrl: "wss://relay.example",
        isCustomRelay: false,
        roomId: "room-1",
        epoch: 1,
        state: "error",
        pairedDeviceCount: 1,
        activeSessionCount: 0,
        sas: null,
        lastError: "boom",
      },
      ports: null,
    });

    expect(summary.servicesRunning).toBe(1);
    expect(summary.servicesTotal).toBe(3);
    expect(summary.servicesErrored).toBe(1);
    expect(summary.processesCount).toBe(3);
    expect(summary.processesRssBytes).toBe(350);
    expect(summary.tasksEnabled).toBe(1);
    expect(summary.tasksTotal).toBe(2);
    expect(summary.tasksErrored).toBe(1);
    expect(summary.subagentsRunning).toBe(1);
    expect(summary.subagentsErrored).toBe(1);
    expect(summary.subagentsTotal).toBe(3);
    expect(summary.activeBadgeCount).toBe(2);
    expect(summary.errorCount).toBe(4);
    expect(summary.hasError).toBe(true);
  });

  it("prefers summary.totalRssBytes when provided", () => {
    const summary = summarizeWorkspaceOverview({
      ...EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT,
      processes: {
        summary: {
          activeCount: 2,
          totalRssBytes: 4096,
          hostTotalMemBytes: 8192,
          hostFreeMemBytes: 4096,
          tmuxAvailable: false,
        },
        processes: [makeProcess({ rssBytes: 100 })],
      },
    });
    expect(summary.processesRssBytes).toBe(4096);
    expect(summary.processesCount).toBe(2);
  });
});

describe("computeCacheHitPct", () => {
  it("computes rounded integer percentage when valid", () => {
    expect(computeCacheHitPct({ inputTokens: 1000, cacheReadTokens: 754 })).toBe(75);
    expect(computeCacheHitPct({ inputTokens: 1000, cacheReadTokens: 0 })).toBe(0);
    expect(computeCacheHitPct({ inputTokens: 100, cacheReadTokens: 400 })).toBe(100);
  });

  it("returns null for null stats, zero/negative input, or missing cacheReadTokens", () => {
    expect(computeCacheHitPct(null)).toBeNull();
    expect(computeCacheHitPct(undefined)).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 0, cacheReadTokens: 50 })).toBeNull();
    expect(computeCacheHitPct({ inputTokens: null, cacheReadTokens: 50 })).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 100, cacheReadTokens: null })).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 100, cacheReadTokens: undefined })).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 100, cacheReadTokens: -5 })).toBeNull();
  });
});

describe("formatRelativeTimeShort", () => {
  const now = 1_700_000_000_000;

  it("formats past, future, and immediate timestamps", () => {
    expect(formatRelativeTimeShort(now, now)).toBe("now");
    expect(formatRelativeTimeShort(now - 3_000, now)).toBe("now");
    expect(formatRelativeTimeShort(now - 30_000, now)).toBe("30s ago");
    expect(formatRelativeTimeShort(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeTimeShort(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(formatRelativeTimeShort(now - 2 * 86_400_000, now)).toBe("2d ago");
    expect(formatRelativeTimeShort(now + 45_000, now)).toBe("in 45s");
    expect(formatRelativeTimeShort(now + 12 * 60_000, now)).toBe("in 12m");
    expect(formatRelativeTimeShort(now + 2 * 3_600_000, now)).toBe("in 2h");
    expect(formatRelativeTimeShort(now + 4 * 86_400_000, now)).toBe("in 4d");
  });

  it("returns em dash for missing or non-finite timestamps", () => {
    expect(formatRelativeTimeShort(null, now)).toBe("—");
    expect(formatRelativeTimeShort(undefined, now)).toBe("—");
    expect(formatRelativeTimeShort(Number.NaN, now)).toBe("—");
  });
});

describe("totalProcessCpuPct", () => {
  it("returns null when unavailable or no process reports CPU", () => {
    expect(totalProcessCpuPct(null)).toBeNull();
    expect(totalProcessCpuPct({ summary: null, processes: [makeProcess({ cpuPct: null })] })).toBeNull();
  });

  it("sums reported finite non-negative CPU percentages", () => {
    expect(
      totalProcessCpuPct({
        summary: null,
        processes: [
          makeProcess({ id: "1", cpuPct: 12.4 }),
          makeProcess({ id: "2", cpuPct: 3.1 }),
          makeProcess({ id: "3", cpuPct: null }),
        ],
      }),
    ).toBeCloseTo(15.5, 5);
  });
});
