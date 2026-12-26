import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { ServiceInstanceRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";

export const DEFAULT_SERVICE_LOG_LINES = 500;
export const DEFAULT_STOP_TIMEOUT_MS = 3_000;
export const DEFAULT_RESTART_DELAY_MS = 1_000;
const MAX_RAPID_RESTARTS = 5;

export interface ServiceLogs {
  serviceId: string;
  lines: string[];
  total: number;
}

export interface ServiceManagerOptions {
  repos: Repositories;
  maxLogLines?: number;
  stopTimeoutMs?: number;
  restartDelayMs?: number;
  /** Extra env merged over process.env for spawned services (tests). */
  env?: NodeJS.ProcessEnv;
}

interface ServiceRuntime {
  child: ChildProcess | null;
  logs: string[];
  totalLines: number;
  stopping: boolean;
  restartTimer: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  rapidRestarts: number;
  outDecoder: StringDecoder;
  errDecoder: StringDecoder;
  outPending: string;
  errPending: string;
  exited: Promise<void>;
  resolveExited: () => void;
  hasExited: boolean;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Spawns managed local services with `spawn(cmd, args, { cwd })` (never a
 * shell), tracks PID/status/exit code in SQLite, keeps a bounded line ring
 * buffer, and stops processes with SIGTERM → timeout → SIGKILL.
 */
export class ServiceManager {
  private readonly repos: Repositories;
  private readonly maxLogLines: number;
  private readonly stopTimeoutMs: number;
  private readonly restartDelayMs: number;
  private readonly extraEnv: NodeJS.ProcessEnv | undefined;
  private readonly runtimes = new Map<string, ServiceRuntime>();

  constructor(opts: ServiceManagerOptions) {
    this.repos = opts.repos;
    this.maxLogLines = Math.max(1, Math.floor(opts.maxLogLines ?? DEFAULT_SERVICE_LOG_LINES));
    this.stopTimeoutMs = Math.max(50, Math.floor(opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS));
    this.restartDelayMs = Math.max(0, Math.floor(opts.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS));
    this.extraEnv = opts.env;
  }

  list(): ServiceInstanceRecord[] {
    return this.repos.serviceInstances.list();
  }

  get(id: string): ServiceInstanceRecord | null {
    return this.repos.serviceInstances.get(id);
  }

  /** Unix ms when the current child generation started, or null when not running. */
  startedAt(id: string): number | null {
    const rt = this.runtimes.get(id);
    return rt && rt.child && !rt.hasExited && rt.startedAt > 0 ? rt.startedAt : null;
  }

  private runtimeFor(id: string): ServiceRuntime {
    let rt = this.runtimes.get(id);
    if (!rt) {
      let resolveExited!: () => void;
      const exited = new Promise<void>((resolve) => { resolveExited = resolve; });
      rt = {
        child: null,
        logs: [],
        totalLines: 0,
        stopping: false,
        restartTimer: null,
        startedAt: 0,
        rapidRestarts: 0,
        outDecoder: new StringDecoder("utf8"),
        errDecoder: new StringDecoder("utf8"),
        outPending: "",
        errPending: "",
        exited,
        resolveExited,
        hasExited: true,
      };
      this.runtimes.set(id, rt);
    }
    return rt;
  }

  private appendLine(rt: ServiceRuntime, line: string): void {
    const normalized = line.replace(/\r$/, "");
    rt.logs.push(normalized);
    rt.totalLines += 1;
    if (rt.logs.length > this.maxLogLines) {
      rt.logs.splice(0, rt.logs.length - this.maxLogLines);
    }
  }

  private consumeChunk(rt: ServiceRuntime, stream: "stdout" | "stderr", chunk: Buffer): void {
    const decoder = stream === "stdout" ? rt.outDecoder : rt.errDecoder;
    let pending = (stream === "stdout" ? rt.outPending : rt.errPending) + decoder.write(chunk);
    let idx: number;
    while ((idx = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, idx);
      pending = pending.slice(idx + 1);
      this.appendLine(rt, stream === "stderr" ? `[stderr] ${line}` : line);
    }
    if (stream === "stdout") rt.outPending = pending;
    else rt.errPending = pending;
  }

  private flushDecoders(rt: ServiceRuntime): void {
    const outTail = rt.outPending + rt.outDecoder.end();
    if (outTail.length > 0) {
      for (const line of outTail.split("\n")) this.appendLine(rt, line);
      rt.outPending = "";
    }
    const errTail = rt.errPending + rt.errDecoder.end();
    if (errTail.length > 0) {
      for (const line of errTail.split("\n")) this.appendLine(rt, `[stderr] ${line}`);
      rt.errPending = "";
    }
  }

  /** Start a service; null when the record does not exist. */
  start(id: string): ServiceInstanceRecord | null {
    const record = this.repos.serviceInstances.get(id);
    if (!record) return null;
    const rt = this.runtimeFor(id);
    rt.stopping = false;
    if (rt.restartTimer) {
      clearTimeout(rt.restartTimer);
      rt.restartTimer = null;
    }
    if (rt.child && !rt.hasExited) return this.repos.serviceInstances.get(id) ?? record;

    // Fresh exit latch for each process generation.
    let resolveExited!: () => void;
    rt.exited = new Promise<void>((resolve) => { resolveExited = resolve; });
    rt.resolveExited = resolveExited;
    rt.hasExited = false;
    rt.outDecoder = new StringDecoder("utf8");
    rt.errDecoder = new StringDecoder("utf8");
    rt.outPending = "";
    rt.errPending = "";
    rt.startedAt = Date.now();

    const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : undefined;
    let child: ChildProcess;
    try {
      child = spawn(record.command, record.args, {
        ...(cwd ? { cwd } : {}),
        env: { ...process.env, ...(this.extraEnv ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendLine(rt, `[spawn error] ${msg}`);
      rt.hasExited = true;
      rt.resolveExited();
      return this.repos.serviceInstances.patch(id, { status: "errored", pid: null, lastExitCode: null });
    }

    rt.child = child;
    const running = this.repos.serviceInstances.patch(id, {
      status: "running",
      pid: typeof child.pid === "number" ? child.pid : null,
      lastExitCode: null,
    });

    child.stdout?.on("data", (chunk: Buffer) => this.consumeChunk(rt, "stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => this.consumeChunk(rt, "stderr", chunk));

    let finished = false;
    const finish = (code: number | null, errMessage?: string) => {
      if (finished) return;
      finished = true;
      if (rt.child !== child) return;
      this.flushDecoders(rt);
      rt.child = null;
      rt.hasExited = true;
      rt.resolveExited();
      if (errMessage) this.appendLine(rt, `[spawn error] ${errMessage}`);
      const rec = this.repos.serviceInstances.get(id);
      if (!rec) return;
      const wasStopping = rt.stopping;
      if (wasStopping) {
        this.repos.serviceInstances.patch(id, { status: "stopped", pid: null, lastExitCode: code });
        return;
      }
      if (errMessage) {
        this.repos.serviceInstances.patch(id, { status: "errored", pid: null, lastExitCode: null });
        return;
      }
      const status = code === 0 ? "stopped" : "errored";
      this.repos.serviceInstances.patch(id, { status, pid: null, lastExitCode: code });
      if (rec.autoRestart) {
        const ranMs = Date.now() - rt.startedAt;
        if (ranMs < 1000) rt.rapidRestarts += 1;
        else rt.rapidRestarts = 0;
        if (rt.rapidRestarts < MAX_RAPID_RESTARTS) {
          rt.restartTimer = setTimeout(() => {
            rt.restartTimer = null;
            const fresh = this.repos.serviceInstances.get(id);
            if (!fresh || !fresh.autoRestart || rt.stopping) return;
            this.start(id);
          }, this.restartDelayMs);
          rt.restartTimer.unref?.();
        }
      }
    };

    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));
    return running;
  }

  private async waitForExit(rt: ServiceRuntime, timeoutMs: number): Promise<boolean> {
    if (rt.hasExited) return true;
    await Promise.race([rt.exited, delay(timeoutMs)]);
    return rt.hasExited;
  }

  /** Stop cleanly: SIGTERM, wait `stopTimeoutMs`, then SIGKILL. */
  async stop(id: string): Promise<ServiceInstanceRecord | null> {
    const record = this.repos.serviceInstances.get(id);
    if (!record) return null;
    const rt = this.runtimeFor(id);
    rt.stopping = true;
    if (rt.restartTimer) {
      clearTimeout(rt.restartTimer);
      rt.restartTimer = null;
    }
    const child = rt.child;
    if (!child || rt.hasExited) {
      rt.child = null;
      return this.repos.serviceInstances.patch(id, { status: "stopped", pid: null }) ?? this.repos.serviceInstances.get(id);
    }
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
    let exited = await this.waitForExit(rt, this.stopTimeoutMs);
    if (!exited) {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      exited = await this.waitForExit(rt, 1000);
    }
    if (!exited) {
      // Last-resort honest state if the OS never reaped the process.
      return this.repos.serviceInstances.patch(id, { status: "stopped", pid: null }) ?? this.repos.serviceInstances.get(id);
    }
    return this.repos.serviceInstances.get(id);
  }

  async restart(id: string): Promise<ServiceInstanceRecord | null> {
    const record = this.repos.serviceInstances.get(id);
    if (!record) return null;
    await this.stop(id);
    return this.start(id);
  }

  logs(id: string, lines = 100): ServiceLogs | null {
    const record = this.repos.serviceInstances.get(id);
    if (!record) return null;
    const rt = this.runtimes.get(id);
    const n = Math.min(this.maxLogLines, Math.max(1, Math.floor(Number.isFinite(lines) ? lines : 100)));
    const all = rt?.logs ?? [];
    return {
      serviceId: id,
      lines: all.slice(-n),
      total: rt?.totalLines ?? 0,
    };
  }

  /** Stop (if running), drop runtime logs, and delete the record. */
  async remove(id: string): Promise<boolean> {
    const record = this.repos.serviceInstances.get(id);
    if (!record) return false;
    await this.stop(id);
    const rt = this.runtimes.get(id);
    if (rt?.restartTimer) clearTimeout(rt.restartTimer);
    this.runtimes.delete(id);
    return this.repos.serviceInstances.delete(id);
  }

  /** Stop every managed service and clear timers (server shutdown). */
  async closeAll(): Promise<void> {
    const ids = new Set<string>([...this.runtimes.keys(), ...this.repos.serviceInstances.list().map((s) => s.id)]);
    await Promise.all([...ids].map(async (id) => {
      const rt = this.runtimes.get(id);
      if (rt?.restartTimer) {
        clearTimeout(rt.restartTimer);
        rt.restartTimer = null;
      }
      if (rt?.child && !rt.hasExited) await this.stop(id);
    }));
  }
}
