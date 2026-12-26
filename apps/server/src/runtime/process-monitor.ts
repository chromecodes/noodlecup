import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { freemem, platform as osPlatform, totalmem } from "node:os";
import type { ServiceManager } from "./service-manager.js";
import {
  detectTmuxAvailable,
  TMUX_SOCKET,
  tmuxSessionName,
  type TerminalManager,
} from "./terminal-manager.js";

export type ProcessKind = "service" | "terminal" | "tmux";
export type ProcessBackend = "service" | "pty" | "tmux";

export class ProcessMonitorError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProcessMonitorError";
  }
}

export interface ProcSample {
  pid: number;
  ppid: number;
  rssBytes: number | null;
  /** Per-process CPU percent when available (never fabricated). */
  cpuPct: number | null;
  startedAtMs: number | null;
}

export interface ProcSnapshot {
  available: boolean;
  processes: ProcSample[];
  hostTotalMemBytes: number | null;
  hostFreeMemBytes: number | null;
}

export interface PidTreeSummary {
  found: boolean;
  pid: number;
  childCount: number | null;
  rssBytes: number | null;
  cpuPct: number | null;
  startedAt: number | null;
}

/**
 * Recursive child-process aggregate for `rootPid`: sums every descendant's
 * RSS bytes and CPU %, counts children, and inherits the root's start time.
 * Returns null fields honestly when the snapshot is unavailable or the root
 * PID is missing (never fabricates zeros).
 */
export function summarizePidTree(snapshot: ProcSnapshot, rootPid: number): PidTreeSummary {
  const unavailable: PidTreeSummary = {
    found: false,
    pid: rootPid,
    childCount: null,
    rssBytes: null,
    cpuPct: null,
    startedAt: null,
  };
  if (!snapshot.available) return unavailable;
  const byPid = new Map<number, ProcSample>();
  for (const sample of snapshot.processes) byPid.set(sample.pid, sample);
  const root = byPid.get(rootPid);
  if (!root) return unavailable;

  const childrenByPid = new Map<number, number[]>();
  for (const sample of snapshot.processes) {
    if (sample.pid === sample.ppid) continue;
    const list = childrenByPid.get(sample.ppid);
    if (list) list.push(sample.pid);
    else childrenByPid.set(sample.ppid, [sample.pid]);
  }
  const members: ProcSample[] = [];
  const seen = new Set<number>();
  const queue: number[] = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const sample = byPid.get(pid);
    if (!sample) continue;
    members.push(sample);
    const kids = childrenByPid.get(pid);
    if (kids) for (const kid of kids) if (!seen.has(kid)) queue.push(kid);
  }

  let rssSum = 0;
  let rssKnown = false;
  let cpuSum = 0;
  let cpuKnown = false;
  for (const member of members) {
    if (typeof member.rssBytes === "number" && Number.isFinite(member.rssBytes)) {
      rssSum += Math.max(0, member.rssBytes);
      rssKnown = true;
    }
    if (typeof member.cpuPct === "number" && Number.isFinite(member.cpuPct)) {
      cpuSum += Math.max(0, member.cpuPct);
      cpuKnown = true;
    }
  }
  return {
    found: true,
    pid: rootPid,
    childCount: Math.max(0, members.length - 1),
    rssBytes: rssKnown ? Math.round(rssSum) : null,
    cpuPct: cpuKnown ? Math.round(cpuSum * 100) / 100 : null,
    startedAt: root.startedAtMs ?? null,
  };
}

export interface ParsedProcStat {
  ppid: number;
  utime: number;
  stime: number;
  starttime: number;
  rssPages: number;
}

/** Parse `/proc/<pid>/stat` compensating for spaces/parens in comm. */
export function parseProcStat(raw: string): ParsedProcStat | null {
  const close = raw.lastIndexOf(")");
  if (close < 0) return null;
  const rest = raw.slice(close + 1).trim().split(/\s+/);
  if (rest.length < 22) return null;
  const ppid = Number(rest[1]);
  const utime = Number(rest[11]);
  const stime = Number(rest[12]);
  const starttime = Number(rest[19]);
  const rssPages = Number(rest[21]);
  if (
    !Number.isFinite(ppid) ||
    !Number.isFinite(utime) ||
    !Number.isFinite(stime) ||
    !Number.isFinite(starttime) ||
    !Number.isFinite(rssPages)
  ) {
    return null;
  }
  return { ppid, utime, stime, starttime, rssPages };
}

export interface ParsedMeminfo {
  totalBytes: number | null;
  freeBytes: number | null;
}

/** Parse `/proc/meminfo` MemTotal + MemAvailable (falling back to MemFree). */
export function parseProcMeminfo(raw: string): ParsedMeminfo {
  let totalKb: number | null = null;
  let availableKb: number | null = null;
  let freeKb: number | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(\w+):\s+(\d+)(?:\s+kB)?/i.exec(line.trim());
    if (!match) continue;
    const key = match[1]!;
    const value = Number(match[2]);
    if (!Number.isFinite(value)) continue;
    if (key === "MemTotal") totalKb = value;
    else if (key === "MemAvailable") availableKb = value;
    else if (key === "MemFree") freeKb = value;
  }
  return {
    totalBytes: totalKb !== null ? totalKb * 1024 : null,
    freeBytes: availableKb !== null ? availableKb * 1024 : freeKb !== null ? freeKb * 1024 : null,
  };
}

function parseProcBtime(raw: string): number | null {
  const match = /^btime\s+(\d+)/m.exec(raw);
  if (!match) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

const CLK_TCK = 100;
const PAGE_SIZE = 4096;
const MAX_PROC_ENTRIES = 4_096;

function unavailableSnapshot(error?: string): ProcSnapshot {
  void error;
  return {
    available: false,
    processes: [],
    hostTotalMemBytes: null,
    hostFreeMemBytes: null,
  };
}

function readHostMeminfo(): ParsedMeminfo {
  try {
    return parseProcMeminfo(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    return { totalBytes: null, freeBytes: null };
  }
}

function readLinuxProcSnapshot(nowMs: number): ProcSnapshot {
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return readPsSnapshot(nowMs);
  }
  let btimeMs: number | null = null;
  try {
    btimeMs = parseProcBtime(readFileSync("/proc/stat", "utf8"));
  } catch {
    btimeMs = null;
  }
  const mem = readHostMeminfo();
  const processes: ProcSample[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    if (processes.length >= MAX_PROC_ENTRIES) break;
    const pid = Number(name);
    let parsed: ParsedProcStat | null;
    try {
      parsed = parseProcStat(readFileSync(`/proc/${name}/stat`, "utf8"));
    } catch {
      continue;
    }
    if (!parsed) continue;
    const startedAtMs =
      btimeMs !== null ? btimeMs + Math.round((parsed.starttime / CLK_TCK) * 1000) : null;
    let cpuPct: number | null = null;
    if (startedAtMs !== null && nowMs > startedAtMs) {
      const elapsedMs = nowMs - startedAtMs;
      const cpuMs = ((parsed.utime + parsed.stime) / CLK_TCK) * 1000;
      cpuPct = Math.round((cpuMs / elapsedMs) * 100 * 100) / 100;
    }
    const rssBytes = parsed.rssPages > 0 ? parsed.rssPages * PAGE_SIZE : 0;
    processes.push({
      pid,
      ppid: Math.max(0, Math.round(parsed.ppid)),
      rssBytes,
      cpuPct,
      startedAtMs,
    });
  }
  const host = mem.totalBytes === null && mem.freeBytes === null
    ? { totalBytes: totalmem(), freeBytes: freemem() }
    : mem;
  return {
    available: true,
    processes,
    hostTotalMemBytes: host.totalBytes,
    hostFreeMemBytes: host.freeBytes,
  };
}

function readPsSnapshot(nowMs: number): ProcSnapshot {
  const host = { totalBytes: totalmem(), freeBytes: freemem() };
  let stdout = "";
  try {
    const res = spawnSync("ps", ["-eo", "pid=,ppid=,rss=,pcpu=,etimes="], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.status !== 0 || typeof res.stdout !== "string") {
      return {
        available: false,
        processes: [],
        hostTotalMemBytes: null,
        hostFreeMemBytes: null,
      };
    }
    stdout = res.stdout;
  } catch {
    return {
      available: false,
      processes: [],
      hostTotalMemBytes: null,
      hostFreeMemBytes: null,
    };
  }
  const processes: ProcSample[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const pid = Number(cols[0]);
    const ppid = Number(cols[1]);
    const rssKb = Number(cols[2]);
    const pcpu = Number(cols[3]);
    const etimes = Number(cols[4]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    processes.push({
      pid,
      ppid,
      rssBytes: Number.isFinite(rssKb) ? Math.max(0, rssKb) * 1024 : null,
      cpuPct: Number.isFinite(pcpu) ? Math.round(pcpu * 100) / 100 : null,
      startedAtMs: Number.isFinite(etimes) ? nowMs - Math.max(0, etimes) * 1000 : null,
    });
    if (processes.length >= MAX_PROC_ENTRIES) break;
  }
  return {
    available: processes.length > 0,
    processes,
    hostTotalMemBytes: host.totalBytes,
    hostFreeMemBytes: host.freeBytes,
  };
}

/** Collect an honest process snapshot via Linux `/proc` with `ps` fallback. */
export function collectProcSnapshot(
  nowMs: number = Date.now(),
  platform: NodeJS.Platform = osPlatform(),
): ProcSnapshot {
  if (platform === "linux") {
    try {
      return readLinuxProcSnapshot(nowMs);
    } catch {
      return readPsSnapshot(nowMs);
    }
  }
  return readPsSnapshot(nowMs);
}

export interface TmuxRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

function defaultRunTmux(args: string[]): TmuxRunResult {
  try {
    const res = spawnSync("tmux", ["-L", TMUX_SOCKET, ...args], {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, TERM: "xterm-256color" },
    });
    return {
      ok: res.status === 0,
      code: res.status,
      stdout: typeof res.stdout === "string" ? res.stdout : "",
      stderr: typeof res.stderr === "string" ? res.stderr : (res.error?.message ?? ""),
    };
  } catch (err) {
    return {
      ok: false,
      code: null,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface ProcessMonitorOptions {
  serviceManager?: ServiceManager;
  terminalManager?: TerminalManager;
  readProc?: () => ProcSnapshot;
  runTmux?: (args: string[]) => TmuxRunResult;
  tmuxAvailable?: boolean;
  platform?: NodeJS.Platform;
  now?: () => number;
}

export interface ProcessInfo {
  id: string;
  kind: ProcessKind;
  label: string;
  backend: ProcessBackend;
  pid: number | null;
  childCount: number | null;
  rssBytes: number | null;
  cpuPct: number | null;
  startedAt: number | null;
  uptimeMs: number | null;
  attachCommand: string | null;
  status: string;
}

export interface ProcessSummary {
  activeCount: number;
  totalRssBytes: number | null;
  hostTotalMemBytes: number | null;
  hostFreeMemBytes: number | null;
  tmuxAvailable: boolean;
}

export interface ProcessListResult {
  processes: ProcessInfo[];
  summary: ProcessSummary;
}

export interface ProcessOutput {
  id: string;
  kind: ProcessKind;
  backend: ProcessBackend;
  lines: string[];
  lineCount: number;
  total: number;
  text: string;
  truncated: boolean;
}

export interface ProcessKillResult {
  ok: boolean;
  id: string;
  kind: ProcessKind;
  backend: ProcessBackend;
  stopped: boolean;
  status?: string;
}

export type ParsedProcessId = {
  source: ProcessKind;
  target: string;
};

/** Parse `service:<id>`, `terminal:<id>`, or `tmux:<session>` process ids. */
export function parseProcessId(raw: string): ParsedProcessId | null {
  const value = String(raw ?? "").trim();
  const idx = value.indexOf(":");
  if (idx <= 0 || idx === value.length - 1) return null;
  const source = value.slice(0, idx);
  const target = value.slice(idx + 1).trim();
  if (!target || target.length > 200 || /[\u0000-\u001f\u007f]/.test(target)) return null;
  if (source === "service" || source === "terminal" || source === "tmux") {
    return { source, target };
  }
  return null;
}

function splitOutputLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r/g, "").replace(/\n+$/, "");
  return normalized.length === 0 ? [] : normalized.split("\n");
}

function clampLines(raw: unknown, fallback = 200): number {
  const value = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : fallback;
  return Math.min(2_000, Math.max(1, value));
}

/**
 * Unified background process monitor across managed services, live terminal
 * sessions, and persistent Noodlecup `tmux` sessions. Memory/CPU numbers come
 * from recursive PID trees (`/proc` or `ps`); unavailable values stay `null`.
 */
export class ProcessMonitor {
  private readonly serviceManager: ServiceManager | undefined;
  private readonly terminalManager: TerminalManager | undefined;
  private readonly readProc: () => ProcSnapshot;
  private readonly runTmux: (args: string[]) => TmuxRunResult;
  private readonly now: () => number;
  readonly tmuxAvailable: boolean;

  constructor(opts: ProcessMonitorOptions = {}) {
    this.serviceManager = opts.serviceManager;
    this.terminalManager = opts.terminalManager;
    this.now = opts.now ?? (() => Date.now());
    this.readProc = opts.readProc ?? (() => collectProcSnapshot(this.now(), opts.platform));
    this.runTmux = opts.runTmux ?? defaultRunTmux;
    this.tmuxAvailable =
      opts.tmuxAvailable ??
      opts.terminalManager?.tmuxAvailable ??
      (opts.runTmux ? true : detectTmuxAvailable());
  }

  private snapshot(): ProcSnapshot {
    try {
      return this.readProc();
    } catch {
      return unavailableSnapshot();
    }
  }

  private treeFor(
    snapshot: ProcSnapshot,
    pid: number | null,
    fallbackStartedAt: number | null,
  ): {
    childCount: number | null;
    rssBytes: number | null;
    cpuPct: number | null;
    startedAt: number | null;
  } {
    if (pid === null) {
      return {
        childCount: null,
        rssBytes: null,
        cpuPct: null,
        startedAt: fallbackStartedAt,
      };
    }
    const tree = summarizePidTree(snapshot, pid);
    return {
      childCount: tree.childCount,
      rssBytes: tree.rssBytes,
      cpuPct: tree.cpuPct,
      startedAt: tree.startedAt ?? fallbackStartedAt,
    };
  }

  private discoveredTmuxSessions(knownNames: Set<string>): Array<{
    name: string;
    createdAtMs: number | null;
    attached: boolean;
  }> {
    if (!this.tmuxAvailable) return [];
    const listed = this.runTmux([
      "list-sessions",
      "-F",
      "#{session_name}\t#{session_created}\t#{session_attached}",
    ]);
    if (!listed.ok || !listed.stdout.trim()) return [];
    const out: Array<{
      name: string;
      createdAtMs: number | null;
      attached: boolean;
    }> = [];
    for (const line of listed.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [nameRaw, createdRaw, attachedRaw] = line.split("\t");
      const name = (nameRaw ?? "").trim();
      if (!/^nc-(term|service)-[A-Za-z0-9_.-]+$/.test(name)) continue;
      if (knownNames.has(name)) continue;
      const created = Number(createdRaw);
      out.push({
        name,
        createdAtMs: Number.isFinite(created) ? created * 1000 : null,
        attached: attachedRaw === "1",
      });
      if (out.length >= 200) break;
    }
    return out;
  }

  private buildTmuxInfo(
    session: { name: string; createdAtMs: number | null; attached: boolean },
    snapshot: ProcSnapshot,
    nowMs: number,
  ): ProcessInfo {
    const panes = this.runTmux(["list-panes", "-t", session.name, "-F", "#{pane_pid}"]);
    let pid: number | null = null;
    if (panes.ok) {
      for (const line of panes.stdout.split(/\r?\n/)) {
        const value = line.trim();
        if (/^\d+$/.test(value)) {
          pid = Number(value);
          break;
        }
      }
    }
    const tree = this.treeFor(snapshot, pid, session.createdAtMs);
    const startedAt = tree.startedAt ?? session.createdAtMs;
    const kind: ProcessKind = session.name.startsWith("nc-service-") ? "service" : "terminal";
    return {
      id: `tmux:${session.name}`,
      kind,
      label: session.name,
      backend: "tmux",
      pid,
      childCount: tree.childCount,
      rssBytes: tree.rssBytes,
      cpuPct: tree.cpuPct,
      startedAt,
      uptimeMs: startedAt !== null ? Math.max(0, nowMs - startedAt) : null,
      attachCommand: `tmux -L ${TMUX_SOCKET} attach -t ${session.name}`,
      status: session.attached ? "running (attached)" : "running",
    };
  }

  list(): ProcessListResult {
    const nowMs = this.now();
    const snapshot = this.snapshot();
    const processes: ProcessInfo[] = [];

    for (const service of this.serviceManager?.list() ?? []) {
      if (service.status !== "running" && service.pid === null) continue;
      const fallbackStarted = this.serviceManager?.startedAt?.(service.id) ?? null;
      const tree = this.treeFor(snapshot, service.pid, fallbackStarted);
      const startedAt = tree.startedAt;
      processes.push({
        id: `service:${service.id}`,
        kind: "service",
        label: service.name,
        backend: "service",
        pid: service.pid,
        childCount: tree.childCount,
        rssBytes: tree.rssBytes,
        cpuPct: tree.cpuPct,
        startedAt,
        uptimeMs: startedAt !== null ? Math.max(0, nowMs - startedAt) : null,
        attachCommand: null,
        status: service.status,
      });
    }

    const knownTmuxNames = new Set<string>();
    for (const terminal of this.terminalManager?.list() ?? []) {
      const tmuxName = tmuxSessionName("term", terminal.id);
      knownTmuxNames.add(tmuxName);
      if (!terminal.alive) continue;
      const backend: ProcessBackend = this.terminalManager?.backendFor(terminal.id) ?? "pty";
      const tree = this.treeFor(snapshot, terminal.pid, terminal.createdAt);
      const startedAt = tree.startedAt ?? terminal.createdAt;
      processes.push({
        id: `terminal:${terminal.id}`,
        kind: "terminal",
        label: terminal.threadId ? `Terminal · ${terminal.threadId}` : `Terminal ${terminal.id}`,
        backend,
        pid: terminal.pid,
        childCount: tree.childCount,
        rssBytes: tree.rssBytes,
        cpuPct: tree.cpuPct,
        startedAt,
        uptimeMs: Math.max(0, nowMs - startedAt),
        attachCommand:
          backend === "tmux" ? `tmux -L ${TMUX_SOCKET} attach -t ${tmuxName}` : null,
        status: "running",
      });
    }

    for (const session of this.discoveredTmuxSessions(knownTmuxNames)) {
      processes.push(this.buildTmuxInfo(session, snapshot, nowMs));
    }

    let rssSum = 0;
    let rssKnown = false;
    for (const proc of processes) {
      if (typeof proc.rssBytes === "number" && Number.isFinite(proc.rssBytes)) {
        rssSum += proc.rssBytes;
        rssKnown = true;
      }
    }
    return {
      processes,
      summary: {
        activeCount: processes.length,
        totalRssBytes: rssKnown ? Math.round(rssSum) : null,
        hostTotalMemBytes: snapshot.hostTotalMemBytes,
        hostFreeMemBytes: snapshot.hostFreeMemBytes,
        tmuxAvailable: this.tmuxAvailable,
      },
    };
  }

  readOutput(rawId: string, rawLines?: unknown): ProcessOutput | null {
    const parsed = parseProcessId(rawId);
    if (!parsed) return null;
    const lines = clampLines(rawLines);

    if (parsed.source === "service") {
      if (!this.serviceManager) return null;
      const logs = this.serviceManager.logs(parsed.target, lines);
      if (!logs) return null;
      const all = logs.lines.slice(-lines);
      const text = all.join("\n");
      return {
        id: rawId,
        kind: "service",
        backend: "service",
        lines: all,
        lineCount: all.length,
        total: logs.total,
        text,
        truncated: logs.total > all.length,
      };
    }

    if (parsed.source === "terminal") {
      if (!this.terminalManager) return null;
      const record = this.terminalManager.record(parsed.target);
      if (!record) return null;
      const backend: ProcessBackend = this.terminalManager.backendFor(parsed.target);
      const scrollback = this.terminalManager.scrollback(parsed.target);
      const allLines = splitOutputLines(scrollback);
      const sliced = allLines.slice(-lines);
      return {
        id: rawId,
        kind: "terminal",
        backend,
        lines: sliced,
        lineCount: sliced.length,
        total: allLines.length,
        text: sliced.join("\n"),
        truncated: allLines.length > sliced.length,
      };
    }

    if (!this.tmuxAvailable) return null;
    const name = parsed.target;
    if (!/^nc-(term|service)-[A-Za-z0-9_.-]+$/.test(name)) return null;
    const res = this.runTmux(["capture-pane", "-p", "-t", name, "-S", `-${lines}`]);
    if (!res.ok) return null;
    const allLines = splitOutputLines(res.stdout);
    const sliced = allLines.slice(-lines);
    return {
      id: rawId,
      kind: "tmux",
      backend: "tmux",
      lines: sliced,
      lineCount: sliced.length,
      total: allLines.length,
      text: sliced.join("\n"),
      truncated: allLines.length > sliced.length,
    };
  }

  async kill(rawId: string, opts: { confirm?: boolean } = {}): Promise<ProcessKillResult | null> {
    if (opts.confirm !== true) {
      throw new ProcessMonitorError(400, "confirm_required", "process kill requires explicit confirm: true");
    }
    const parsed = parseProcessId(rawId);
    if (!parsed) return null;

    if (parsed.source === "service") {
      if (!this.serviceManager) return null;
      const existing = this.serviceManager.get(parsed.target);
      if (!existing) return null;
      const stopped = await this.serviceManager.stop(parsed.target);
      if (!stopped) return null;
      return {
        ok: true,
        id: rawId,
        kind: "service",
        backend: "service",
        stopped: true,
        status: stopped.status,
      };
    }

    if (parsed.source === "terminal") {
      if (!this.terminalManager) return null;
      const record = this.terminalManager.record(parsed.target);
      if (!record) return null;
      const wasLive = this.terminalManager.has(parsed.target);
      const killed = wasLive ? this.terminalManager.kill(parsed.target) : false;
      const after = this.terminalManager.record(parsed.target);
      return {
        ok: wasLive ? killed : true,
        id: rawId,
        kind: "terminal",
        backend: this.terminalManager.backendFor(parsed.target),
        stopped: wasLive ? killed : false,
        status: after?.alive ? "running" : "stopped",
      };
    }

    if (!this.tmuxAvailable) {
      throw new ProcessMonitorError(503, "tmux_unavailable", "tmux is not available");
    }
    const name = parsed.target;
    if (!/^nc-(term|service)-[A-Za-z0-9_.-]+$/.test(name)) {
      throw new ProcessMonitorError(400, "invalid_process_id", "invalid tmux session name");
    }
    const res = this.runTmux(["kill-session", "-t", name]);
    if (!res.ok) {
      if (/can't find session|no server running|no such file/i.test(res.stderr)) return null;
      throw new ProcessMonitorError(502, "tmux_kill_failed", res.stderr.trim().slice(0, 300) || "tmux kill-session failed");
    }
    return {
      ok: true,
      id: rawId,
      kind: "tmux",
      backend: "tmux",
      stopped: true,
      status: "killed",
    };
  }
}
