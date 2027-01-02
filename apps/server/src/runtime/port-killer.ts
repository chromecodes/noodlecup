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

export interface ListListeningPortsOptions {
  /** Own server pid for the `isSelf` flag; defaults to `process.pid`. */
  selfPid?: number;
  /** Per-call command runner override (tests). */
  runCommand?: (cmd: string, args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Per-call /proc filesystem override (tests). */
  procFs?: ProcFsLike;
  /** Per-call /proc root override (tests). */
  procRoot?: string;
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

// ---- Listening ports discovery (listening-ports blueprint §2.1) ----

export interface ListeningPortRecord {
  port: number;
  /** e.g. "127.0.0.1", "0.0.0.0", "::1", "*" (brackets stripped). */
  bind: string;
  protocol: "tcp" | "tcp6";
  /** Honest: `null` when the owning PID could not be resolved — never fabricated. */
  pid: number | null;
  /** Binary/comm name only — never full command lines or env vars. */
  processName: string | null;
  /** True when pid === the Noodlecup server's own pid (kill is refused). */
  isSelf: boolean;
  serviceId: string | null;
  serviceName: string | null;
  /** "http://127.0.0.1:<port>" for loopback/wildcard binds; null otherwise. */
  url: string | null;
}

/** Loopback / wildcard binds that are reachable via `http://127.0.0.1:<port>`. */
const OPENABLE_BINDS = new Set(["127.0.0.1", "::1", "localhost", "0.0.0.0", "*", "::"]);

/** Openable http URL for loopback/wildcard binds; `null` for remote-only binds. */
export function listeningPortUrl(bind: string, port: number): string | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return OPENABLE_BINDS.has(bind) ? `http://127.0.0.1:${port}` : null;
}

/** Strip surrounding brackets from an `ss` address (`[::1]` → `::1`). */
function normalizeBind(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) return trimmed.slice(1, -1);
  return trimmed;
}

/** Deduplicate by `(port, bind, pid)` and sort ascending by port then bind. */
function dedupeSortPortRecords(records: ListeningPortRecord[]): ListeningPortRecord[] {
  const seen = new Set<string>();
  const out: ListeningPortRecord[] = [];
  for (const record of records) {
    const key = `${record.port}|${record.bind}|${record.pid ?? "null"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(record);
  }
  out.sort((a, b) => a.port - b.port || a.bind.localeCompare(b.bind));
  return out;
}

/**
 * Pure parser for `ss -ltnp` output into `ListeningPortRecord[]`.
 * Handles IPv4, IPv6 (`[::1]:port`), wildcard (`*:port`, `0.0.0.0:port`,
 * `[::]:port`), quoted process names via `users:(("name",pid=123,fd=…))`
 * (pid may be absent → honest `null`), dedupes by `(port, bind, pid)`,
 * and sorts by port.
 */
export function parseSsListenPorts(text: string, selfPid: number = process.pid): ListeningPortRecord[] {
  const records: ListeningPortRecord[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    const netid = fields[0];
    if (netid !== "tcp" && netid !== "tcp6") continue; // header + non-TCP rows
    // Local Address:Port is normally column 4 (Netid State Recv-Q Send-Q Local Peer …);
    // fall back to the first `addr:port`-shaped field for other column layouts.
    const addrPort = /^(.+:\d+|\*:\d+)$/;
    let local = "";
    for (const candidate of [fields[4], fields[3]]) {
      if (candidate && addrPort.test(candidate)) {
        local = candidate;
        break;
      }
    }
    if (!local) {
      for (let i = 2; i < fields.length; i++) {
        const candidate = fields[i];
        if (candidate && addrPort.test(candidate)) {
          local = candidate;
          break;
        }
      }
    }
    if (!local) continue;
    const m = /^(.+):(\d+)$/.exec(local);
    if (!m) continue;
    const bind = normalizeBind(m[1]!);
    const port = Number(m[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !bind) continue;
    // Process column: first `"name",pid=123` pair wins; pid may be missing.
    const processMatch = /"((?:[^"\\]|\\.)*)"(?:,pid=(\d+))?/.exec(line);
    const processName = processMatch
      ? processMatch[1]!.replace(/\\(["\\])/g, "$1") || null
      : null;
    const pidMatch = /,pid=(\d+)/.exec(line);
    const pid = pidMatch ? Number(pidMatch[1]) : null;
    const resolvedPid = pid !== null && Number.isInteger(pid) && pid > 0 ? pid : null;
    records.push({
      port,
      bind,
      protocol: netid,
      pid: resolvedPid,
      processName,
      isSelf: resolvedPid !== null && resolvedPid === selfPid,
      serviceId: null,
      serviceName: null,
      url: listeningPortUrl(bind, port),
    });
  }
  return dedupeSortPortRecords(records);
}

export interface ProcNetListenRow {
  inode: string;
  port: number;
  bind: string;
  protocol: "tcp" | "tcp6";
}

/** Format 4 little-endian bytes as dotted IPv4. */
function formatIpv4Hex(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < 8; i += 2) bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  // /proc/net/tcp stores host-byte-order words: reverse the byte pairs.
  return [bytes[3], bytes[2], bytes[1], bytes[0]].join(".");
}

/** Format 16 bytes (from /proc/net/tcp6 hex, little-endian 32-bit words) as IPv6 with `::` compression. */
function formatIpv6Hex(hex: string): string {
  const bytes: number[] = [];
  for (let word = 0; word < 32; word += 8) {
    const w = hex.slice(word, word + 8);
    for (let i = 6; i >= 0; i -= 2) bytes.push(Number.parseInt(w.slice(i, i + 2), 16));
  }
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(((bytes[i]! << 8) | bytes[i + 1]!).toString(16));
  }
  // Compress the longest run of zero groups into `::`.
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === "0") {
      if (curStart === -1) curStart = i;
      if (i - curStart + 1 > bestLen) {
        bestStart = curStart;
        bestLen = i - curStart + 1;
      }
    } else {
      curStart = -1;
    }
  }
  if (bestLen >= 2) {
    const head = groups.slice(0, bestStart).join(":");
    const tail = groups.slice(bestStart + bestLen).join(":");
    return `${head}::${tail}`;
  }
  return groups.join(":");
}

/**
 * Pure parser for `/proc/net/tcp` / `/proc/net/tcp6` LISTEN rows (`0A` state).
 * Local address is hex (`0100007F:10DD` = 127.0.0.1:4317); inode is field 9.
 */
export function parseProcNetListenRows(content: string, protocol: "tcp" | "tcp6"): ProcNetListenRow[] {
  const rows: ProcNetListenRow[] = [];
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
    const addrHex = local.slice(0, colon);
    const portHex = local.slice(colon + 1);
    if (!/^[0-9A-Fa-f]+$/.test(addrHex) || !/^[0-9A-Fa-f]+$/.test(portHex)) continue;
    const port = Number.parseInt(portHex, 16);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const upper = addrHex.toUpperCase();
    let bind: string;
    if (protocol === "tcp6") {
      if (upper.length !== 32) continue;
      bind = formatIpv6Hex(upper);
    } else {
      if (upper.length !== 8) continue;
      bind = formatIpv4Hex(upper);
    }
    rows.push({ inode, port, bind, protocol });
  }
  return rows;
}

/** Minimal injectable filesystem surface for the /proc fallback (tests). */
export interface ProcFsLike {
  readFile: (path: string) => Promise<string>;
  readdir: (path: string) => Promise<string[]>;
  readlink: (path: string) => Promise<string>;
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

  /**
   * Resolve owner PIDs + comm names for LISTEN socket inodes found in
   * `/proc/net/tcp{,6}`. Unreadable ownership stays honest `null`.
   */
  private async listenPortsFromProc(
    opts: ListListeningPortsOptions,
    selfPid: number,
  ): Promise<ListeningPortRecord[]> {
    const procFs: ProcFsLike = opts.procFs ?? {
      readFile: (p) => readFile(p, "utf8"),
      readdir: (p) => readdir(p),
      readlink: (p) => readlink(p),
    };
    const procRoot = opts.procRoot ?? this.procRoot;
    const rows: ProcNetListenRow[] = [];
    for (const [file, protocol] of [
      ["tcp", "tcp"],
      ["tcp6", "tcp6"],
    ] as const) {
      try {
        rows.push(...parseProcNetListenRows(await procFs.readFile(join(procRoot, "net", file)), protocol));
      } catch {
        /* file may not exist on this platform */
      }
    }
    if (rows.length === 0) return [];

    const inodeToPid = new Map<string, number>();
    let entries: string[] = [];
    try {
      entries = await procFs.readdir(procRoot);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      if (pid <= 0) continue;
      const fdDir = join(procRoot, entry, "fd");
      let fds: string[];
      try {
        fds = await procFs.readdir(fdDir);
      } catch {
        continue;
      }
      for (const fd of fds) {
        try {
          const inode = parseSocketInodeTarget(await procFs.readlink(join(fdDir, fd)));
          if (inode && !inodeToPid.has(inode)) inodeToPid.set(inode, pid);
        } catch {
          /* fd raced closed or permission denied */
        }
      }
    }

    const nameCache = new Map<number, string | null>();
    const records: ListeningPortRecord[] = [];
    for (const row of rows) {
      const pid = inodeToPid.get(row.inode) ?? null;
      let processName: string | null = null;
      if (pid !== null) {
        if (nameCache.has(pid)) {
          processName = nameCache.get(pid)!;
        } else {
          try {
            processName = (await procFs.readFile(join(procRoot, String(pid), "comm"))).trim() || null;
          } catch {
            processName = null;
          }
          nameCache.set(pid, processName);
        }
      }
      records.push({
        port: row.port,
        bind: row.bind,
        protocol: row.protocol,
        pid,
        processName,
        isSelf: pid !== null && pid === selfPid,
        serviceId: null,
        serviceName: null,
        url: listeningPortUrl(row.bind, row.port),
      });
    }
    return dedupeSortPortRecords(records);
  }

  /**
   * List live listening TCP ports (primary `ss -ltnp`, Linux `/proc/net/tcp{,6}`
   * fallback). Never exposes command lines or env vars — only comm names.
   */
  async listListeningPorts(opts: ListListeningPortsOptions = {}): Promise<ListeningPortRecord[]> {
    const selfPid = opts.selfPid ?? process.pid;
    const run = opts.runCommand ?? this.runCommand;
    let records: ListeningPortRecord[] = [];
    try {
      const ss = await run("ss", ["-ltnp"]);
      if (ss.code === 0 && ss.stdout.trim()) {
        records = parseSsListenPorts(ss.stdout, selfPid);
      }
    } catch {
      /* ss unavailable — fall through to /proc */
    }
    if (records.length === 0 && this.platform === "linux") {
      records = await this.listenPortsFromProc(opts, selfPid);
    }
    return dedupeSortPortRecords(records);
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
    // Never let Noodlecup kill its own server process (listening-ports blueprint §2.1).
    if (pids.includes(process.pid)) {
      throw new PortKillError(
        409,
        "self_port",
        `refusing to kill port ${port}: it is owned by the Noodlecup server itself (pid ${process.pid})`,
      );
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
