import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type SqliteDb } from "@noodlecup/db";
import {
  computeNextRunAt,
  matchesCron,
  parseCron,
  parseCronField,
  Scheduler,
} from "./scheduler.js";

describe("cron helpers", () => {
  it("parses wildcards, lists, ranges, and steps", () => {
    expect(parseCronField("*", 0, 59)).toEqual({
      values: Array.from({ length: 60 }, (_, i) => i),
      wildcard: true,
    });
    expect(parseCronField("*/15", 0, 59).values).toEqual([0, 15, 30, 45]);
    expect(parseCronField("*/15", 0, 59).wildcard).toBe(false);
    expect(parseCronField("1,5,10-12", 0, 59).values).toEqual([1, 5, 10, 11, 12]);
    expect(parseCronField("10-20/5", 0, 59).values).toEqual([10, 15, 20]);
    expect(parseCronField("5/10", 0, 59).values).toEqual([5, 15, 25, 35, 45, 55]);
  });

  it("maps day-of-week 7 to 0 and rejects malformed or out-of-range fields", () => {
    expect(parseCronField("7", 0, 6, { allowSevenAsZero: true }).values).toEqual([0]);
    expect(parseCronField("5-7", 0, 6, { allowSevenAsZero: true }).values).toEqual([0, 5, 6]);
    expect(() => parseCronField("60", 0, 59)).toThrow();
    expect(() => parseCronField("", 0, 59)).toThrow();
    expect(() => parseCronField("*/0", 0, 59)).toThrow();
    expect(() => parseCronField("10-5", 0, 59)).toThrow();
    expect(() => parseCronField("1,2/3/4", 0, 59)).toThrow();
    expect(() => parseCron("1 2 3 4")).toThrow(/5 fields/);
    expect(() => parseCron("1 2 3 4 5 6")).toThrow(/5 fields/);
  });

  it("matches local-time fields including day-of-month/day-of-week OR semantics", () => {
    // 2026-06-15 is a Monday (day 1).
    const monday = new Date(2026, 5, 15, 9, 30, 0);
    expect(matchesCron("30 9 * * *", monday)).toBe(true);
    expect(matchesCron("31 9 * * *", monday)).toBe(false);
    expect(matchesCron("30 9 * * 1", monday)).toBe(true);
    expect(matchesCron("30 9 * * MON".replace("MON", "0"))).toBe(false);
    // DOM restricted to 16 OR DOW restricted to Monday: both restricted => OR.
    expect(matchesCron("30 9 16 * 1", monday)).toBe(true);
    expect(matchesCron("30 9 15 * 2", monday)).toBe(true);
    expect(matchesCron("30 9 16 * 2", monday)).toBe(false);
    // Only DOW restricted (DOM wildcard): DOW must match.
    expect(matchesCron("30 9 * * 2", monday)).toBe(false);
    // Only DOM restricted (DOW wildcard): DOM must match.
    expect(matchesCron("30 9 15 * *", monday)).toBe(true);
    expect(matchesCron("30 9 16 * *", monday)).toBe(false);
    expect(matchesCron("30 9 * * 1", new Date(2026, 5, 14, 9, 30, 0))).toBe(false);
  });

  it("computes the next strictly-future local run timestamp", () => {
    const base = new Date(2026, 5, 15, 9, 30, 45, 500).getTime();
    expect(computeNextRunAt("31 9 * * *", base)).toBe(new Date(2026, 5, 15, 9, 31, 0, 0).getTime());
    expect(computeNextRunAt("30 9 * * *", base)).toBe(new Date(2026, 5, 16, 9, 30, 0, 0).getTime());
    expect(computeNextRunAt("*/15 * * * *", base)).toBe(
      new Date(2026, 5, 15, 9, 45, 0, 0).getTime(),
    );
    // Month rollover.
    expect(computeNextRunAt("0 0 1 1 *", base)).toBe(new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
    // Specific weekday (Monday) at 08:00.
    expect(computeNextRunAt("0 8 * * 1", base)).toBe(new Date(2026, 5, 22, 8, 0, 0, 0).getTime());
    // Impossible date within the 5-year horizon.
    expect(computeNextRunAt("0 0 31 2 *", base)).toBeNull();
  });
});

const dirs: string[] = [];
function makeRepos(): { db: SqliteDb; repos: ReturnType<typeof createRepositories> } {
  const dir = mkdtempSync(join(tmpdir(), "nc-sched-"));
  dirs.push(dir);
  const db = openDb(join(dir, "app.db"));
  return { db, repos: createRepositories(db) };
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("Scheduler", () => {
  it("creates tasks with computed nextRunAt, validates cron, and handles patch/toggle/remove", () => {
    const { db, repos } = makeRepos();
    try {
      const now = new Date(2026, 5, 15, 9, 30, 45, 500).getTime();
      const scheduler = new Scheduler({ repos, now: () => now });

      const cronTask = scheduler.create({
        name: "hourly",
        prompt: "check in",
        cronExpression: "30 * * * *",
      });
      expect(cronTask.cronExpression).toBe("30 * * * *");
      expect(cronTask.runAt).toBeNull();
      expect(cronTask.enabled).toBe(true);
      expect(cronTask.nextRunAt).toBe(new Date(2026, 5, 15, 10, 30, 0, 0).getTime());

      const oneShot = scheduler.create({
        name: "once",
        prompt: "later",
        runAt: now + 60_000,
        enabled: false,
      });
      expect(oneShot.runAt).toBe(now + 60_000);
      expect(oneShot.nextRunAt).toBeNull();

      expect(() =>
        scheduler.create({ name: "invalid", prompt: "x", cronExpression: "not a cron" }),
      ).toThrow();
      expect(() =>
        scheduler.create({ name: "both", prompt: "x", cronExpression: "* * * * *", runAt: now }),
      ).toThrow();

      const enabled = scheduler.patch(oneShot.id, { enabled: true })!;
      expect(enabled.enabled).toBe(true);
      expect(enabled.nextRunAt).toBe(now + 60_000);

      const patched = scheduler.patch(cronTask.id, { cronExpression: "*/10 * * * *", enabled: false })!;
      expect(patched.nextRunAt).toBeNull();
      const reenabled = scheduler.patch(cronTask.id, { enabled: true })!;
      expect(reenabled.nextRunAt).toBe(new Date(2026, 5, 15, 9, 40, 0, 0).getTime());

      expect(() =>
        scheduler.patch(cronTask.id, { runAt: now + 1000, cronExpression: null }),
      ).not.toThrow();
      expect(scheduler.get(cronTask.id)!.cronExpression).toBeNull();

      expect(scheduler.patch("missing", { enabled: true })).toBeNull();
      expect(scheduler.list()).toHaveLength(2);
      expect(scheduler.remove(oneShot.id)).toBe(true);
      expect(scheduler.remove(oneShot.id)).toBe(false);
    } finally {
      db.close();
    }
  });

  it("tick fires due enabled tasks, advances cron, disables one-time tasks, and broadcasts", async () => {
    const { db, repos } = makeRepos();
    try {
      let now = new Date(2026, 5, 15, 9, 30, 5, 0).getTime();
      const events: unknown[] = [];
      const sendMessage = vi.fn(async () => undefined);
      const scheduler = new Scheduler({
        repos,
        now: () => now,
        broadcast: (payload) => events.push(payload),
        sessionManager: { sendMessage },
      });

      const dueCron = scheduler.create({
        name: "due-cron",
        prompt: "cron prompt",
        threadId: "thread-1",
        cronExpression: "30 9 * * *",
      });
      // nextRunAt will be tomorrow 09:30, so move it backward to become due now.
      repos.scheduledTasks.patch(dueCron.id, {
        nextRunAt: new Date(2026, 5, 15, 9, 30, 0, 0).getTime(),
      });
      const dueOneShot = scheduler.create({
        name: "due-once",
        prompt: "one shot prompt",
        runAt: now - 1000,
      });
      const future = scheduler.create({
        name: "future",
        prompt: "not yet",
        runAt: now + 3_600_000,
      });
      const disabled = scheduler.create({
        name: "disabled",
        prompt: "off",
        runAt: now - 1000,
        enabled: false,
      });

      await scheduler.tick(now);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith("thread-1", "cron prompt");
      expect(events).toContainEqual({
        type: "schedule_triggered",
        taskId: dueCron.id,
        name: "due-cron",
        threadId: "thread-1",
        prompt: "cron prompt",
        at: now,
      });

      const ranCron = scheduler.get(dueCron.id)!;
      expect(ranCron.lastRunAt).toBe(now);
      expect(ranCron.lastStatus).toBe("ok");
      expect(ranCron.lastError).toBeNull();
      expect(ranCron.enabled).toBe(true);
      expect(ranCron.nextRunAt).toBe(new Date(2026, 5, 16, 9, 30, 0, 0).getTime());

      const ranOnce = scheduler.get(dueOneShot.id)!;
      expect(ranOnce.lastRunAt).toBe(now);
      expect(ranOnce.lastStatus).toBe("ok");
      expect(ranOnce.enabled).toBe(false);
      expect(ranOnce.nextRunAt).toBeNull();

      expect(scheduler.get(future.id)!.lastRunAt).toBeNull();
      expect(scheduler.get(disabled.id)!.lastRunAt).toBeNull();
      expect(events).toHaveLength(2);

      // Second tick at the same instant is a no-op (nothing due anymore).
      await scheduler.tick(now);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(2);

      // Re-enable one-shot and run via tick again to verify re-trigger works.
      repos.scheduledTasks.patch(dueOneShot.id, { enabled: true, nextRunAt: now - 10 });
      now += 1000;
      await scheduler.tick(now);
      expect(scheduler.get(dueOneShot.id)!.lastRunAt).toBe(now);
      expect(scheduler.get(dueOneShot.id)!.enabled).toBe(false);
    } finally {
      db.close();
    }
  });

  it("records send failures honestly and still reschedules cron tasks", async () => {
    const { db, repos } = makeRepos();
    try {
      const now = new Date(2026, 5, 15, 9, 30, 5, 0).getTime();
      const sendMessage = vi.fn(async () => {
        throw new Error("thread busy");
      });
      const scheduler = new Scheduler({
        repos,
        now: () => now,
        sessionManager: { sendMessage },
      });
      const task = scheduler.create({
        name: "failing",
        prompt: "run me",
        threadId: "thread-2",
        cronExpression: "30 9 * * *",
      });
      const ran = await scheduler.runNow(task.id);
      expect(ran!.lastStatus).toBe("error");
      expect(ran!.lastError).toContain("thread busy");
      expect(ran!.lastRunAt).toBe(now);
      expect(ran!.nextRunAt).toBe(new Date(2026, 5, 16, 9, 30, 0, 0).getTime());
      expect(ran!.enabled).toBe(true);
      expect(await scheduler.runNow("nope")).toBeNull();
    } finally {
      db.close();
    }
  });

  it("runNow triggers immediately without moving a one-time task into the future", async () => {
    const { db, repos } = makeRepos();
    try {
      const now = 1_800_000_000_000;
      const scheduler = new Scheduler({ repos, now: () => now });
      const task = scheduler.create({
        name: "future",
        prompt: "now",
        runAt: now + 60_000,
      });
      const ran = await scheduler.runNow(task.id);
      expect(ran!.lastRunAt).toBe(now);
      expect(ran!.enabled).toBe(false);
      expect(ran!.nextRunAt).toBeNull();
    } finally {
      db.close();
    }
  });

  it("keeps the timer loop disabled by default in test env unless started explicitly", async () => {
    const { db, repos } = makeRepos();
    try {
      const scheduler = new Scheduler({ repos, tickIntervalMs: 5 });
      expect(scheduler.isRunning()).toBe(false);
      scheduler.start();
      expect(scheduler.isRunning()).toBe(true);
      scheduler.start();
      expect(scheduler.isRunning()).toBe(true);
      scheduler.stop();
      expect(scheduler.isRunning()).toBe(false);
      scheduler.close();
      expect(scheduler.isRunning()).toBe(false);

      const auto = new Scheduler({ repos, autoStart: true, tickIntervalMs: 1_000 });
      expect(auto.isRunning()).toBe(true);
      auto.close();
      expect(auto.isRunning()).toBe(false);
    } finally {
      db.close();
    }
  });
});
