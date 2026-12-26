import { spawn } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

export const KILL_PORT_WAIT_MS = 2_000;
export const KILL_PORT_POLL_MS = 100;

export interface KillPortInput {
  port: number;
  confirm?: boolean;
}

export type KillPortParseResult =
  | { success: true; data: KillPortInput }
  | { success: false; error: { issues: Array<{ path: Array<string | number>; message: string }> } };

/** Minimal runtime validator for `{ port, confirm? }` (no extra dependency). */
export const KillPortInputSchema: { safeParse: (input: unknown) => KillPortParseResult } = {
  safeParse(input: unknown): KillPortParseResult {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return { success: false, error: { issues: [{ path: [], message: "expected object" }] } };
    }
    const obj = input as Record<string, unknown>;
    const port = obj.port;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        success: false,
        error: { issues: [{ path: ["port"], message: "port must be an integer between 1 and 65535" }] },
      };
    }
    if (obj.confirm !== undefined && typeof obj.confirm !== "boolean") {
      return {
        success: false,
        error: { issues: [{ path: ["confirm"], message: "confirm must be a boolean" }] },
      };
    }
    const data: KillPortInput = { port };
    if (typeof obj.confirm === "boolean") data.confirm = obj.confirm;
    return { success: true, data };
  },
};

export class PortKillError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PortKillError";
  }
}

export interface KilledProcessInfo {
  pid: number;
  signalSent: "SIGTERM" | "SIGKILL";
  exited: boolean;
}

export interface KillPortResult {
  ok: boolean;
  port: number;
  pids: number[];
  killed: KilledProcessInfo[];
  stillRunning: number[];
}

export interface PortKillerOptions {
  procRoot?: string;
  uid?: number | null;
  platform?: NodeJS.Platform;
  killWaitMs?: number;
  pollMs?: number;
  signal?: (pid: number, sig: NodeJS.Signals) => void;
  isAlive?: (pid: number) => boolean | Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  runCommand?: (
    cmd: string,
    args: string[],
  ) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Injectable ownership probe (tests). */
  getUid?: (pid: number) => Promise<number | null> | number | null;
  /** Injectable listening PID resolver (tests). */
  findPids?: (port: number) => Promise<number[]>;
}

/**
 * Parse `/proc/net/tcp` or `/proc/net/tcp6` for LISTEN sockets on `port` and
 * return their socket inode strings. State `0A` = TCP_LISTEN; local address
 * ends with `:<hex port>`; inode is field index 9.
 */
export function parseProcNetListenInodes(content: string, port: number): string[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  const portHex = port.toString(16).toUpperCase().padStart(4, "0");
  const inodes: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("sl")) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 10) continue;
    const local = fields[1];
    const state = fields[3]?.toUpperCase();
    const inode = fields[9];
    if (!local || state !== "0A" || !inode || !/^\d+$/.test(inode)) continue;
    const colon = local.lastIndexOf(":");
    if (colon < 0) continue;
    if (local.slice(colon + 1).toUpperCase() === portHex && !inodes.includes(inode)) {
      inodes.push(inode);
    }
  }
  return inodes;
}

/** Extract the numeric socket inode from a `/proc/<pid>/fd/*` symlink target. */
export function parseSocketInodeTarget(target: string): string | null {
  const m = /^socket:\[(\d+)\]$/.exec(target.trim());
  return m ? m[1]! : null;
}

/** Parse `Uid:` line from `/proc/<pid>/status` (real, effective, saved, fs). */
export function parseProcStatusUid(content: string): number | null {
  const m = /^Uid:\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/m.exec(content);
  if (!m) return null;
  const real = Number(m[1]);
  return Number.isInteger(real) ? real : null;
}

/** Parse PIDs from `ss -ltnp` output (lines like `users:(("node",pid=123,fd=20))`). */
export function parseSsOutput(text: string, port: number): number[] {
  const pids: number[] = [];
  const needle = `:${port}`;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    const local = fields[3] ?? "";
    if (!local.endsWith(needle) && !local.includes(`${needle} `)) {
      // `ss` local address column is usually index 3; ensure port boundary.
      if (!new RegExp(`:${port}(?:\\s|$)`).test(line)) continue;
    }
    for (const m of line.matchAll(/\bpid=(\d+)/g)) {
      const pid = Number(m[1]);
      if (Number.isInteger(pid) && pid > 0 && !pids.includes(pid)) pids.push(pid);
    }
  }
  return pids;
}

/** Parse `lsof -nP -iTCP:<port> -sTCP:LISTEN -t`. */
export function parseLsofPidOutput(text: string): number[] {
  const pids: number[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^\d+$/.test(line)) continue;
    const pid = Number(line);
    if (pid > 0 && !pids.includes(pid)) pids.push(pid);
  }
  return pids;
}

function defaultRunCommand(
  cmd: string,
  args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveDone) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* noop */ }
    }, 5_000);
    timer.unref?.();
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveDone({ code, stdout, stderr });
    };
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 200_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 100_000) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      stderr += err.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class PortKiller {
  private readonly procRoot: string;
  private readonly uid: number | null;
  private readonly platform: NodeJS.Platform;
  private readonly killWaitMs: number;
  private readonly pollMs: number;
  private readonly signalFn: (pid: number, sig: NodeJS.Signals) => void;
  private readonly isAliveFn: (pid: number) => boolean | Promise<boolean>;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly runCommand: NonNullable<PortKillerOptions["runCommand"]>;
  private readonly getUidFn: (pid: number) => Promise<number | null> | number | null;
  private readonly findPidsOverride: ((port: number) => Promise<number[]>) | undefined;

  constructor(opts: PortKillerOptions = {}) {
    this.procRoot = opts.procRoot ?? "/proc";
    this.uid = opts.uid !== undefined ? opts.uid : typeof process.getuid === "function" ? process.getuid() : null;
    this.platform = opts.platform ?? process.platform;
    this.killWaitMs = opts.killWaitMs ?? KILL_PORT_WAIT_MS;
    this.pollMs = opts.pollMs ?? KILL_PORT_POLL_MS;
    this.signalFn =
      opts.signal ??
      ((pid, sig) => {
        process.kill(pid, sig);
      });
    this.isAliveFn = opts.isAlive ?? defaultIsAlive;
    this.sleepFn = opts.sleep ?? delay;
    this.runCommand = opts.runCommand ?? defaultRunCommand;
    this.findPidsOverride = opts.findPids;
    this.getUidFn =
      opts.getUid ??
      (async (pid: number) => {
        const statusPath = join(this.procRoot, String(pid), "status");
        try {
          return parseProcStatusUid(await readFile(statusPath, "utf8"));
        } catch {
          if (this.platform === "linux") return null;
        }
        const res = await this.runCommand("ps", ["-o", "uid=", "-p", String(pid)]);
        if (res.code !== 0) return null;
        const raw = res.stdout.trim().split(/\s+/)[0];
        const parsed = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
        return Number.isInteger(parsed) ? parsed : null;
      });
  }

  private async pidsFromProc(port: number): Promise<number[]> {
    const inodes = new Set<string>();
    for (const file of ["tcp", "tcp6", "tcp4"]) {
      try {
        const text = await readFile(join(this.procRoot, "net", file), "utf8");
        for (const inode of parseProcNetListenInodes(text, port)) inodes.add(inode);
      } catch {
        /* file may not exist on this platform */
      }
    }
    if (inodes.size === 0) return [];
    let entries: string[];
    try {
      entries = await readdir(this.procRoot);
    } catch {
      return [];
    }
    const pids: number[] = [];
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      if (pid <= 1 && pid !== 1) continue;
      const fdDir = join(this.procRoot, entry, "fd");
      let fds: string[];
      try {
        fds = await readdir(fdDir);
      } catch {
        continue;
      }
      let matched = false;
      for (const fd of fds) {
        try {
          const target = await readlink(join(fdDir, fd));
          const inode = parseSocketInodeTarget(target);
          if (inode && inodes.has(inode)) {
            matched = true;
            break;
          }
        } catch {
          /* fd raced closed or permission denied */
        }
      }
      if (matched && !pids.includes(pid)) pids.push(pid);
    }
    return pids.sort((a, b) => a - b);
  }

  /** Find PIDs currently listening on `port` using /proc then ss/lsof fallback. */
  async findListeningPids(port: number): Promise<number[]> {
    if (this.findPidsOverride) return await this.findPidsOverride(port);
    const fromProc = await this.pidsFromProc(port);
    if (fromProc.length > 0) return fromProc;

    if (this.platform === "linux") {
      const ss = await this.runCommand("ss", ["-ltnp"]);
      if (ss.code === 0) {
        const pids = parseSsOutput(ss.stdout, port);
        if (pids.length > 0) return pids;
      }
    }
    const lsof = await this.runCommand("lsof", [
      "-nP",
      `-iTCP:${port}`,
      "-sTCP:LISTEN",
      "-t",
    ]);
    if (lsof.code === 0) return parseLsofPidOutput(lsof.stdout);
    return [];
  }

  private async processAlive(pid: number): Promise<boolean> {
    try {
      return Boolean(await this.isAliveFn(pid));
    } catch {
      return false;
    }
  }

  private async ensureOwned(pid: number): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 1) {
      throw new PortKillError(403, "refused_pid", `refusing to kill protected pid ${pid}`);
    }
    if (pid === process.pid || pid === process.ppid) {
      throw new PortKillError(403, "refused_pid", "refusing to kill the server or its parent process");
    }
    if (this.uid === null) {
      throw new PortKillError(
        403,
        "ownership_unverifiable",
        "cannot verify process ownership on this platform",
      );
    }
    const ownerUid = await this.getUidFn(pid);
    if (ownerUid === null) {
      throw new PortKillError(404, "process_not_found", `listening process ${pid} is no longer running`);
    }
    if (ownerUid !== this.uid) {
      throw new PortKillError(
        403,
        "not_owner",
        `refusing to kill pid ${pid}: owned by uid ${ownerUid}, not current user`,
      );
    }
  }

  /** Confirm-gated port killer: SIGTERM → wait → SIGKILL for owned listeners. */
  async killPort(input: { port: number; confirm?: boolean }): Promise<KillPortResult> {
    const parsed = KillPortInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new PortKillError(400, "invalid_port", "port must be an integer between 1 and 65535");
    }
    if (parsed.data.confirm !== true) {
      throw new PortKillError(400, "confirm_required", "explicit confirm: true is required to kill a port");
    }
    const port = parsed.data.port;
    const pids = await this.findListeningPids(port);
    if (pids.length === 0) {
      throw new PortKillError(404, "port_not_listening", `no listening process found on port ${port}`);
    }
    for (const pid of pids) await this.ensureOwned(pid);

    const killed: KilledProcessInfo[] = [];
    const stillRunning: number[] = [];
    for (const pid of pids) {
      let signalSent: "SIGTERM" | "SIGKILL" = "SIGTERM";
      try {
        this.signalFn(pid, "SIGTERM");
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ESRCH") {
          killed.push({ pid, signalSent, exited: true });
          continue;
        }
        throw new PortKillError(403, "signal_failed", `failed to signal pid ${pid}: ${e instanceof Error ? e.message : String(e)}`);
      }
      let exited = false;
      const deadline = Date.now() + this.killWaitMs;
      while (Date.now() <= deadline) {
        if (!(await this.processAlive(pid))) {
          exited = true;
          break;
        }
        await this.sleepFn(this.pollMs);
      }
      if (!exited) {
        signalSent = "SIGKILL";
        try {
          this.signalFn(pid, "SIGKILL");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") {
            throw new PortKillError(
              403,
              "signal_failed",
              `failed to SIGKILL pid ${pid}: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        }
        const killDeadline = Date.now() + 500;
        while (Date.now() <= killDeadline) {
          if (!(await this.processAlive(pid))) {
            exited = true;
            break;
          }
          await this.sleepFn(this.pollMs);
        }
      }
      killed.push({ pid, signalSent, exited });
      if (!exited) stillRunning.push(pid);
    }
    return {
      ok: stillRunning.length === 0,
      port,
      pids,
      killed,
      stillRunning,
    };
  }
}
