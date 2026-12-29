import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir as osTmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import {
  HealthMonitorService,
  healthSchedulerPaused,
} from "./health-monitor.js";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setup() {
  const d = mkdtempSync(join(osTmpdir(), "nc-health-"));
  dirs.push(d);
  const db = openDb(":memory:");
  const repos = createRepositories(db);
  return { db, repos, d };
}

describe("healthSchedulerPaused", () => {
  it("is paused in vitest runs and never starts a timer", () => {
    expect(healthSchedulerPaused()).toBe(true);
    const { db, repos } = setup();
    try {
      const svc = new HealthMonitorService({ repos });
      svc.start();
      expect(svc.isRunning()).toBe(false);
      svc.stop();
      expect(svc.isRunning()).toBe(false);
    } finally {
      db.close();
    }
  });
});

describe("HealthMonitorService", () => {
  it("records an honest ok check (status, latency, cleared error)", async () => {
    const { db, repos } = setup();
    try {
      const monitor = repos.healthMonitors.create({
        actorId: "test",
        name: "local",
        url: "http://127.0.0.1:43117/health",
      });
      expect(monitor.lastOk).toBeNull();
      expect(monitor.lastCheckedAt).toBeNull();
      const svc = new HealthMonitorService({
        repos,
        checkOnce: async () => ({ ok: true, status: 200, latencyMs: 12, error: null }),
      });
      const updated = await svc.checkNow(monitor.id);
      expect(updated.lastOk).toBe(true);
      expect(updated.lastStatus).toBe(200);
      expect(updated.lastLatencyMs).toBe(12);
      expect(updated.lastError).toBeNull();
      expect(updated.lastCheckedAt).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("records honest failures with lastError for SSRF-rejected non-loopback URLs", async () => {
    const { db, repos } = setup();
    try {
      const monitor = repos.healthMonitors.create({
        actorId: "test",
        name: "external",
        url: "https://example.com/health",
      });
      const svc = new HealthMonitorService({ repos });
      const updated = await svc.checkNow(monitor.id);
      expect(updated.lastOk).toBe(false);
      expect(updated.lastStatus).toBeNull();
      expect(updated.lastError).toContain("loopback");
      expect(updated.lastCheckedAt).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("records expected-status mismatches as honest failures", async () => {
    const { db, repos } = setup();
    try {
      const monitor = repos.healthMonitors.create({
        actorId: "test",
        name: "mismatch",
        url: "http://127.0.0.1:43118/",
        expectedStatus: 204,
      });
      const svc = new HealthMonitorService({
        repos,
        checkOnce: async () => ({ ok: false, status: 200, latencyMs: 5, error: "expected status 204, got 200" }),
      });
      const updated = await svc.checkNow(monitor.id);
      expect(updated.lastOk).toBe(false);
      expect(updated.lastStatus).toBe(200);
      expect(updated.lastError).toContain("expected status 204");
    } finally {
      db.close();
    }
  });

  it("tick() checks only due monitors and broadcasts updates", async () => {
    const { db, repos } = setup();
    try {
      const due = repos.healthMonitors.create({ actorId: "test", name: "due", url: "http://127.0.0.1/x" });
      const notDue = repos.healthMonitors.create({ actorId: "test", name: "recent", url: "http://127.0.0.1/y" });
      repos.healthMonitors.recordCheckResult(notDue.id, {
        lastStatus: 200,
        lastLatencyMs: 1,
        lastOk: true,
        lastError: null,
        lastCheckedAt: Date.now(),
      });
      const updates: string[] = [];
      const svc = new HealthMonitorService({
        repos,
        onUpdate: (m) => updates.push(m.id),
        checkOnce: async (m) => ({ ok: true, status: 200, latencyMs: 3, error: null }),
        now: () => 1_000_000,
      });
      const checked = await svc.tick();
      expect(checked).toBe(1);
      expect(updates).toEqual([due.id]);
      expect(repos.healthMonitors.get(due.id)?.lastOk).toBe(true);
    } finally {
      db.close();
    }
  });

  it("stops cleanly: no new ticks after stop()", async () => {
    const { db, repos } = setup();
    try {
      const svc = new HealthMonitorService({ repos, tickIntervalMs: 5 });
      // Simulate a non-test env for the timer only; stop() must clear it.
      const realEnv = process.env.NODE_ENV;
      const realVitest = process.env.VITEST;
      delete process.env.VITEST;
      process.env.NODE_ENV = "development";
      try {
        svc.start();
        expect(svc.isRunning()).toBe(true);
        svc.stop();
        expect(svc.isRunning()).toBe(false);
        svc.start(); // stopped is sticky until a new service is created
        expect(svc.isRunning()).toBe(false);
      } finally {
        if (realEnv !== undefined) process.env.NODE_ENV = realEnv;
        if (realVitest !== undefined) process.env.VITEST = realVitest;
      }
    } finally {
      db.close();
    }
  });

  it("throws honestly for an unknown monitor id in checkNow", async () => {
    const { db, repos } = setup();
    try {
      const svc = new HealthMonitorService({ repos });
      await expect(svc.checkNow("missing")).rejects.toThrow(/not found/i);
    } finally {
      db.close();
    }
  });
});
