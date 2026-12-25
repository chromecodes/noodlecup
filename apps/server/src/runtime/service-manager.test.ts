import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type SqliteDb } from "@noodlecup/db";
import { ServiceManager } from "./service-manager.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await sleep(10);
  }
}
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let dir: string;
let db: SqliteDb;
let manager: ServiceManager;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nc-svc-"));
  db = openDb(join(dir, "app.db"));
  manager = new ServiceManager({
    repos: createRepositories(db),
    stopTimeoutMs: 500,
    restartDelayMs: 15,
  });
});

afterEach(async () => {
  await manager.closeAll();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ServiceManager", () => {
  it("starts, captures stdout/stderr ring-buffer logs, restarts, stops, and removes", async () => {
    const repos = createRepositories(db);
    const record = repos.serviceInstances.create({
      name: "logger",
      command: process.execPath,
      args: ["-e", "console.log('hello-out'); console.error('hello-err'); setInterval(()=>{}, 1000);"],
      cwd: dir,
    });

    const started = manager.start(record.id);
    expect(started?.status).toBe("running");
    expect(typeof started?.pid).toBe("number");
    const firstPid = started!.pid!;

    await waitFor(() => {
      const logs = manager.logs(record.id, 100);
      return !!logs && logs.lines.some((l) => l.includes("hello-out")) && logs.lines.some((l) => l.includes("[stderr] hello-err"));
    });
    const logs = manager.logs(record.id, 100)!;
    expect(logs.serviceId).toBe(record.id);
    expect(logs.lines.length).toBeGreaterThanOrEqual(2);
    expect(logs.total).toBeGreaterThanOrEqual(2);
    expect(manager.logs(record.id, 1)!.lines).toHaveLength(1);
    expect(manager.logs(record.id, 1)!.lines[0]).toBe(logs.lines.at(-1));

    const restarted = await manager.restart(record.id);
    expect(restarted?.status).toBe("running");
    expect(typeof restarted?.pid).toBe("number");
    expect(isAlive(restarted!.pid!)).toBe(true);
    expect(isAlive(firstPid)).toBe(false);

    const secondPid = restarted!.pid!;
    const stopped = await manager.stop(record.id);
    expect(stopped?.status).toBe("stopped");
    expect(stopped?.pid).toBeNull();
    await waitFor(() => !isAlive(secondPid));

    expect(await manager.remove(record.id)).toBe(true);
    expect(repos.serviceInstances.get(record.id)).toBeNull();
    expect(manager.logs(record.id)).toBeNull();
    expect(await manager.remove(record.id)).toBe(false);
    expect(manager.start(record.id)).toBeNull();
    expect(await manager.stop(record.id)).toBeNull();
    expect(await manager.restart(record.id)).toBeNull();
  });

  it("records honest exit status/exit code and spawn errors without auto-restart", async () => {
    const repos = createRepositories(db);
    const ok = repos.serviceInstances.create({
      name: "ok",
      command: process.execPath,
      args: ["-e", "console.log('done')"],
    });
    manager.start(ok.id);
    await waitFor(() => repos.serviceInstances.get(ok.id)?.status !== "running");
    const finished = repos.serviceInstances.get(ok.id)!;
    expect(finished.status).toBe("stopped");
    expect(finished.lastExitCode).toBe(0);
    expect(finished.pid).toBeNull();
    expect(manager.logs(ok.id)?.lines).toContain("done");

    const bad = repos.serviceInstances.create({
      name: "bad",
      command: process.execPath,
      args: ["-e", "process.exit(3)"],
    });
    manager.start(bad.id);
    await waitFor(() => repos.serviceInstances.get(bad.id)?.status !== "running");
    const failed = repos.serviceInstances.get(bad.id)!;
    expect(failed.status).toBe("errored");
    expect(failed.lastExitCode).toBe(3);

    const missing = repos.serviceInstances.create({
      name: "missing",
      command: "definitely-not-a-real-binary-xyz",
    });
    manager.start(missing.id);
    await waitFor(() => repos.serviceInstances.get(missing.id)?.status === "errored");
    expect(manager.logs(missing.id)?.lines.some((l) => l.includes("[spawn error]"))).toBe(true);
    expect(repos.serviceInstances.get(missing.id)?.pid).toBeNull();
  });

  it("auto-restarts guarded, and manual stop prevents further restarts", async () => {
    const repos = createRepositories(db);
    const record = repos.serviceInstances.create({
      name: "flaky",
      command: process.execPath,
      args: ["-e", "console.log('boot')"],
      autoRestart: true,
    });
    manager.start(record.id);
    await waitFor(() => (manager.logs(record.id)?.total ?? 0) >= 2);
    await manager.stop(record.id);
    const stopped = repos.serviceInstances.get(record.id)!;
    expect(stopped.status).toBe("stopped");
    const totalAtStop = manager.logs(record.id)?.total ?? 0;
    await sleep(80);
    expect(manager.logs(record.id)?.total).toBe(totalAtStop);
    expect(repos.serviceInstances.get(record.id)?.status).toBe("stopped");

    // Rapid failing restart loop is capped (guard) instead of spinning forever.
    const crash = repos.serviceInstances.create({
      name: "crash-loop",
      command: process.execPath,
      args: ["-e", "console.log('tick'); process.exit(1)"],
      autoRestart: true,
    });
    manager.start(crash.id);
    await waitFor(() => repos.serviceInstances.get(crash.id)?.status === "errored" && (manager.logs(crash.id)?.total ?? 0) >= 5);
    const capped = manager.logs(crash.id)?.total ?? 0;
    await sleep(80);
    expect(manager.logs(crash.id)?.total).toBe(capped);
    expect(repos.serviceInstances.get(crash.id)?.status).toBe("errored");
  });

  it("escalates SIGTERM to SIGKILL for a stubborn process", async () => {
    const fast = new ServiceManager({
      repos: createRepositories(db),
      stopTimeoutMs: 120,
    });
    const repos = createRepositories(db);
    const record = repos.serviceInstances.create({
      name: "stubborn",
      command: process.execPath,
      args: ["-e", "process.on('SIGTERM', () => {}); console.log('up'); setInterval(()=>{}, 1000);"],
    });
    const started = fast.start(record.id)!;
    const pid = started.pid!;
    await waitFor(() => (fast.logs(record.id)?.lines ?? []).includes("up"));
    const stopped = await fast.stop(record.id);
    expect(stopped?.status).toBe("stopped");
    expect(stopped?.pid).toBeNull();
    await waitFor(() => !isAlive(pid));
  });
});
