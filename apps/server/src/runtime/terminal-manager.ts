import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { platform as osPlatform, tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import type { TerminalSessionRecord } from "@noodlecup/domain";

export type TerminalStream = "stdout" | "stderr";
export type TerminalBackend = "pty" | "tmux";

/** Dedicated tmux socket so Noodlecup never touches the user's sessions. */
export const TMUX_SOCKET = "noodlecup";

/** Deterministic, traversal-safe tmux session name: `nc-<kind>-<sanitized id>`. */
export function tmuxSessionName(kind: "term" | "service", id: string): string {
  const safe =
    String(id)
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "session";
  return `nc-${kind}-${safe}`;
}

/** Honest availability probe: tmux is never available on Windows. */
export function detectTmuxAvailable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = osPlatform(),
): boolean {
  if (platform === "win32") return false;
  try {
    const res = spawnSync("which", ["tmux"], {
      env,
      stdio: "ignore",
      windowsHide: true,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

export interface TerminalManagerOptions {
  /** Preferred backend; falls back to `pty` honestly when tmux is unavailable. */
  backend?: TerminalBackend;
  /** Override tmux detection (tests). */
  tmuxAvailable?: boolean;
  /** Environment used for tmux child commands (tests). */
  env?: NodeJS.ProcessEnv;
  /** Platform override for availability checks (tests). */
  platform?: NodeJS.Platform;
}

export type TerminalOutputListener = (termId: string, data: string, stream: TerminalStream) => void;
export type TerminalExitListener = (termId: string, code: number | null) => void;

/** Per-session scrollback cap (128 KB) so chatty sessions never grow unbounded. */
export const TERMINAL_SCROLLBACK_BYTES = 128 * 1024;

/** Bounds for terminal dimensions (shared with the `/ws` message handler). */
export const TERMINAL_MIN_COLS = 2;
export const TERMINAL_MAX_COLS = 500;
export const TERMINAL_MIN_ROWS = 1;
export const TERMINAL_MAX_ROWS = 200;

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

/** pty-bridge.py stdout frames: 4-byte BE body length, 1-byte type, payload. */
const FRAME_OUTPUT = 1;
const FRAME_EXIT = 2;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

interface TerminalSession {
  child: ChildProcessWithoutNullStreams | null;
  scrollback: string;
  exited: boolean;
  decoder: StringDecoder;
  frameBuffer: Buffer;
  record: TerminalSessionRecord;
  backend: TerminalBackend;
  tmuxName: string | null;
}

export interface TerminalOpenOptions {
  shell?: string | null;
  cols?: number;
  rows?: number;
  projectId?: string | null;
  threadId?: string | null;
  /** Optional server-only command to exec directly (forces `backend: "pty"`). */
  command?: string;
  args?: string[];
  /** Explicit env override for command-mode spawns (`ELECTRON_RUN_AS_NODE` is always stripped). */
  env?: NodeJS.ProcessEnv;
}

/** Maximum finished sessions whose metadata + scrollback are retained. */
export const MAX_FINISHED_TERMINALS = 200;

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * Default shell for a session: `$SHELL` when it exists, otherwise `sh` on
 * POSIX / `powershell` on Windows. The path is passed as argv[1] to the PTY
 * bridge (never through a shell), so arbitrary `$SHELL` content can't be
 * injected.
 */
export function resolveShell(explicit?: string | null): string {
  const candidate = explicit ?? process.env.SHELL;
  if (candidate && existsSync(candidate)) return candidate;
  return osPlatform() === "win32" ? "powershell" : "/bin/sh";
}

/**
 * Locate `pty-bridge.py` from both the TypeScript source tree (`src/runtime/`)
 * and the compiled output tree (`dist/runtime/`). tsc does not copy the Python
 * file, so dist resolves back to `../../src/runtime/pty-bridge.py`.
 */
export function preferUnpackedAsarPath(path: string): string {
  const unpacked = path.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  return unpacked !== path && existsSync(unpacked) ? unpacked : path;
}

export function resolvePtyBridgePath(): string {
  const local = fileURLToPath(new URL("./pty-bridge.py", import.meta.url));
  // Packaged Electron apps live inside app.asar; OS spawn needs the unpacked
  // copy (electron-builder asarUnpack maps it beside app.asar).
  const unpacked = preferUnpackedAsarPath(local);
  if (unpacked !== local) return unpacked;
  if (existsSync(local)) return local;
  const source = fileURLToPath(new URL("../../src/runtime/pty-bridge.py", import.meta.url));
  if (existsSync(source)) return source;
  return local;
}

/**
 * Real PTY terminal sessions backed by a tiny single-process Python stdlib
 * bridge (`pty-bridge.py`): interactive shell prompts, ANSI/truecolor, raw
 * keystrokes (Ctrl+C, arrows, Tab), and live resize via `TIOCSWINSZ`.
 * Output is appended to a bounded 128 KB scrollback ring buffer per session;
 * listeners receive every chunk live. `closeAll()` tears down every shell.
 */
export class TerminalManager {
  private sessions = new Map<string, TerminalSession>();
  private records = new Map<string, TerminalSessionRecord>();
  private archivedScrollback = new Map<string, string>();
  private outputListeners = new Set<TerminalOutputListener>();
  private exitListeners = new Set<TerminalExitListener>();
  private readonly backends = new Map<string, TerminalBackend>();
  private readonly extraEnv: NodeJS.ProcessEnv | undefined;
  /** Effective backend for newly opened terminals (`pty` after honest fallback). */
  readonly backend: TerminalBackend;
  /** Honest tmux binary availability report. */
  readonly tmuxAvailable: boolean;
  /** Preferred backend requested by the caller. */
  readonly preferredBackend: TerminalBackend;

  constructor(opts: TerminalManagerOptions = {}) {
    this.extraEnv = opts.env;
    this.preferredBackend = opts.backend === "tmux" ? "tmux" : "pty";
    this.tmuxAvailable =
      opts.tmuxAvailable ??
      detectTmuxAvailable(opts.env ?? process.env, opts.platform ?? osPlatform());
    this.backend = this.preferredBackend === "tmux" && this.tmuxAvailable ? "tmux" : "pty";
  }

  private tmuxEnv(): NodeJS.ProcessEnv {
    return { ...(this.extraEnv ?? process.env), TERM: "xterm-256color" };
  }

  private runTmux(args: string[]): { ok: boolean; code: number | null; stdout: string; stderr: string } {
    try {
      const res = spawnSync("tmux", ["-L", TMUX_SOCKET, ...args], {
        env: this.tmuxEnv(),
        encoding: "utf8",
        windowsHide: true,
      });
      return {
        ok: res.status === 0,
        code: res.status,
        stdout: typeof res.stdout === "string" ? res.stdout : "",
        stderr: typeof res.stderr === "string" ? res.stderr : "",
      };
    } catch (e) {
      return { ok: false, code: null, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Backend used by a specific session (falls back to configured backend). */
  backendFor(termId: string): TerminalBackend {
    return this.backends.get(termId) ?? this.backend;
  }

  onOutput(listener: TerminalOutputListener): () => void {
    this.outputListeners.add(listener);
    return () => { this.outputListeners.delete(listener); };
  }

  onExit(listener: TerminalExitListener): () => void {
    this.exitListeners.add(listener);
    return () => { this.exitListeners.delete(listener); };
  }

  /** Current scrollback for a session (`""` when unknown); capped at 128 KB. */
  scrollback(termId: string): string {
    const session = this.sessions.get(termId);
    if (session?.backend === "tmux" && session.tmuxName) {
      const res = this.runTmux([
        "capture-pane",
        "-p",
        "-t",
        session.tmuxName,
        "-S",
        "-2000",
      ]);
      if (res.ok && res.stdout.length > 0) {
        session.scrollback = appendCapped("", res.stdout, TERMINAL_SCROLLBACK_BYTES);
        return session.scrollback;
      }
      if (!res.ok && /can't find session|no server running/i.test(res.stderr)) {
        this.finish(termId, session, null);
      }
    }
    return session?.scrollback ?? this.archivedScrollback.get(termId) ?? "";
  }

  has(termId: string): boolean {
    return this.sessions.has(termId);
  }

  /** Metadata for a live or finished terminal (null when unknown). */
  record(termId: string): TerminalSessionRecord | null {
    const record = this.records.get(termId);
    return record ? { ...record } : null;
  }

  /** All live + retained finished terminal metadata in creation order. */
  list(): TerminalSessionRecord[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  private pruneFinished(): void {
    let finished = 0;
    for (const record of this.records.values()) if (!record.alive) finished += 1;
    if (finished <= MAX_FINISHED_TERMINALS) return;
    for (const [id, record] of this.records) {
      if (finished <= MAX_FINISHED_TERMINALS) break;
      if (!record.alive && !this.sessions.has(id)) {
        this.records.delete(id);
        this.archivedScrollback.delete(id);
        finished -= 1;
      }
    }
  }

  /**
   * Spawn a shell for `termId`. Returns false when the id is already live.
   * `cwd` must exist; a missing cwd degrades to the OS temp dir.
   */
  open(termId: string, cwd: string, opts: TerminalOpenOptions = {}): boolean {
    if (this.sessions.has(termId)) return false;
    const workingDir = cwd && existsSync(cwd) ? cwd : tmpdir();
    const cols = clampInt(opts.cols, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, DEFAULT_COLS);
    const rows = clampInt(opts.rows, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, DEFAULT_ROWS);
    const isCommandMode = typeof opts.command === "string" && opts.command.length > 0;
    let bridgeArgs: string[];
    let spawnEnv: NodeJS.ProcessEnv;
    if (isCommandMode) {
      // Command-mode PTY sessions always run directly through pty-bridge.py (never tmux)
      // with ELECTRON_RUN_AS_NODE stripped so child CLIs behave like standalone binaries.
      bridgeArgs = [
        resolvePtyBridgePath(),
        "--exec",
        String(cols),
        String(rows),
        opts.command!,
        ...(opts.args ?? []),
      ];
      spawnEnv = { ...(opts.env ?? process.env) };
      delete spawnEnv.ELECTRON_RUN_AS_NODE;
      spawnEnv.TERM = "xterm-256color";
      spawnEnv.COLUMNS = String(cols);
      spawnEnv.LINES = String(rows);
    } else {
      const shell = resolveShell(opts.shell);
      if (this.backend === "tmux") {
        const opened = this.openTmux(termId, workingDir, shell, cols, rows, opts);
        if (opened) return true;
        // Honest fallback to the portable PTY bridge when tmux fails to start.
      }
      bridgeArgs = [resolvePtyBridgePath(), shell, String(cols), String(rows)];
      spawnEnv = {
        ...process.env,
        TERM: "xterm-256color",
        COLUMNS: String(cols),
        LINES: String(rows),
      };
    }
    const child = spawn(osPlatform() === "win32" ? "python" : "python3", bridgeArgs, {
      cwd: workingDir,
      env: spawnEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const createdAt = Date.now();
    const record: TerminalSessionRecord = {
      id: termId,
      termId,
      projectId: opts.projectId ?? null,
      threadId: opts.threadId ?? null,
      cols,
      rows,
      pid: typeof child.pid === "number" ? child.pid : null,
      alive: true,
      exitCode: null,
      createdAt,
    };
    const session: TerminalSession = {
      child,
      scrollback: "",
      exited: false,
      decoder: new StringDecoder("utf8"),
      frameBuffer: Buffer.alloc(0),
      record,
      backend: "pty",
      tmuxName: null,
    };
    this.backends.set(termId, "pty");
    this.sessions.set(termId, session);
    this.records.set(termId, record);
    this.archivedScrollback.delete(termId);

    child.stdin.on("error", () => { /* child exited; close event drives state */ });

    child.stdout.on("data", (chunk: Buffer) => {
      session.frameBuffer = session.frameBuffer.length === 0
        ? chunk
        : Buffer.concat([session.frameBuffer, chunk]);
      while (session.frameBuffer.length >= 4) {
        const bodyLen = session.frameBuffer.readUInt32BE(0);
        if (bodyLen < 1 || bodyLen > MAX_FRAME_BYTES) {
          try { child.kill("SIGKILL"); } catch { /* already gone */ }
          this.finish(termId, session, null);
          return;
        }
        if (session.frameBuffer.length < 4 + bodyLen) break;
        const type = session.frameBuffer[4]!;
        const payload = session.frameBuffer.subarray(5, 4 + bodyLen);
        session.frameBuffer = session.frameBuffer.subarray(4 + bodyLen);
        if (type === FRAME_OUTPUT) {
          this.append(termId, session, session.decoder.write(payload), "stdout");
        } else if (type === FRAME_EXIT) {
          let code: number | null = null;
          try {
            const parsed = JSON.parse(payload.toString("utf8")) as { code?: unknown };
            if (typeof parsed.code === "number") code = parsed.code;
          } catch { /* malformed exit frame */ }
          this.finish(termId, session, code);
        }
      }
    });

    // Python tracebacks / spawn diagnostics (the shell's own stderr is on the PTY).
    child.stderr.on("data", (chunk: Buffer) => {
      this.append(termId, session, chunk.toString("utf8"), "stderr");
    });

    child.on("error", () => {
      // Spawn failure (missing python3, etc.): surface as an immediate exit.
      this.finish(termId, session, null);
    });
    child.on("close", (code) => this.finish(termId, session, code));
    return true;
  }

  private openTmux(
    termId: string,
    workingDir: string,
    shell: string,
    cols: number,
    rows: number,
    opts: TerminalOpenOptions,
  ): boolean {
    const tmuxName = tmuxSessionName("term", termId);
    const created = this.runTmux([
      "new-session",
      "-d",
      "-s",
      tmuxName,
      "-x",
      String(cols),
      "-y",
      String(rows),
      "-c",
      workingDir,
      shell,
    ]);
    if (!created.ok) return false;
    const pane = this.runTmux(["display-message", "-p", "-t", tmuxName, "#{pane_pid}"]);
    const paneText = pane.stdout.trim();
    const pid = /^\d+$/.test(paneText) ? Number(paneText) : null;
    const record: TerminalSessionRecord = {
      id: termId,
      termId,
      projectId: opts.projectId ?? null,
      threadId: opts.threadId ?? null,
      cols,
      rows,
      pid,
      alive: true,
      exitCode: null,
      createdAt: Date.now(),
    };
    const session: TerminalSession = {
      child: null,
      scrollback: "",
      exited: false,
      decoder: new StringDecoder("utf8"),
      frameBuffer: Buffer.alloc(0),
      record,
      backend: "tmux",
      tmuxName,
    };
    this.backends.set(termId, "tmux");
    this.sessions.set(termId, session);
    this.records.set(termId, record);
    this.archivedScrollback.delete(termId);
    return true;
  }

  private append(termId: string, session: TerminalSession, text: string, stream: TerminalStream): void {
    if (!text) return;
    session.scrollback = appendCapped(session.scrollback, text, TERMINAL_SCROLLBACK_BYTES);
    for (const l of this.outputListeners) { try { l(termId, text, stream); } catch { /* isolation */ } }
  }

  private finish(termId: string, session: TerminalSession, code: number | null): void {
    if (session.exited) return;
    session.exited = true;
    const tail = session.decoder.end();
    if (tail) this.append(termId, session, tail, "stdout");
    const wasLive = this.sessions.get(termId) === session;
    if (wasLive) this.sessions.delete(termId);
    session.record.alive = false;
    session.record.exitCode = code;
    session.record.pid = null;
    if (wasLive && this.records.get(termId) === session.record) {
      this.archivedScrollback.set(termId, session.scrollback);
      this.pruneFinished();
    }
    for (const l of this.exitListeners) { try { l(termId, code); } catch { /* isolation */ } }
  }

  /** Write raw input bytes to a session's PTY. False when the session is gone. */
  write(termId: string, data: string): boolean {
    const session = this.sessions.get(termId);
    if (!session || session.exited) return false;
    if (session.backend === "tmux" && session.tmuxName) {
      const res = this.runTmux(["send-keys", "-t", session.tmuxName, "-l", "--", data]);
      return res.ok;
    }
    if (!session.child || !session.child.stdin.writable) return false;
    try {
      session.child.stdin.write(`${JSON.stringify({ type: "input", data })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /** Resize a session's PTY (`TIOCSWINSZ`). False when the session is gone. */
  resize(termId: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(termId);
    if (!session || session.exited) return false;
    if (!Number.isInteger(cols) || !Number.isInteger(rows)) return false;
    if (cols < TERMINAL_MIN_COLS || cols > TERMINAL_MAX_COLS) return false;
    if (rows < TERMINAL_MIN_ROWS || rows > TERMINAL_MAX_ROWS) return false;
    if (session.backend === "tmux" && session.tmuxName) {
      const res = this.runTmux([
        "resize-window",
        "-t",
        session.tmuxName,
        "-x",
        String(cols),
        "-y",
        String(rows),
      ]);
      if (!res.ok) return false;
      const record = this.records.get(termId);
      if (record && record.alive) {
        record.cols = cols;
        record.rows = rows;
      }
      return true;
    }
    if (!session.child || !session.child.stdin.writable) return false;
    try {
      session.child.stdin.write(`${JSON.stringify({ type: "resize", cols, rows })}\n`);
      const record = this.records.get(termId);
      if (record && record.alive) {
        record.cols = cols;
        record.rows = rows;
      }
      return true;
    } catch {
      return false;
    }
  }

  /** SIGTERM the bridge, which hangs up the shell and SIGKILLs it if needed. */
  kill(termId: string): boolean {
    const session = this.sessions.get(termId);
    if (!session || session.exited) return false;
    if (session.backend === "tmux" && session.tmuxName) {
      const res = this.runTmux(["kill-session", "-t", session.tmuxName]);
      this.finish(termId, session, 0);
      return res.ok || /can't find session|no server running/i.test(res.stderr);
    }
    if (!session.child) {
      this.finish(termId, session, null);
      return true;
    }
    try { session.child.kill("SIGTERM"); } catch { /* already gone */ }
    const timer = setTimeout(() => {
      if (!session.exited) { try { session.child?.kill("SIGKILL"); } catch { /* already gone */ } }
    }, 2000);
    timer.unref();
    return true;
  }

  /**
   * Kill a live session (if any) and immediately forget its metadata and
   * scrollback. Returns true when the id was live or known.
   */
  remove(termId: string): boolean {
    const session = this.sessions.get(termId);
    const known = this.records.has(termId);
    if (!session && !known) return false;
    if (session && !session.exited) {
      this.sessions.delete(termId);
      session.exited = true;
      if (session.backend === "tmux" && session.tmuxName) {
        this.runTmux(["kill-session", "-t", session.tmuxName]);
      } else if (session.child) {
        try { session.child.kill("SIGTERM"); } catch { /* already gone */ }
        const timer = setTimeout(() => {
          if (!session.exited) { try { session.child?.kill("SIGKILL"); } catch { /* already gone */ } }
        }, 2000);
        timer.unref();
      }
    }
    this.records.delete(termId);
    this.archivedScrollback.delete(termId);
    this.backends.delete(termId);
    return true;
  }

  /** Kill every live session (server shutdown). */
  closeAll(): void {
    for (const termId of [...this.sessions.keys()]) this.kill(termId);
  }
}

/** Append to a string buffer, keeping only the trailing `maxBytes` UTF-8 bytes. */
export function appendCapped(current: string, chunk: string, maxBytes: number): string {
  const next = current + chunk;
  if (Buffer.byteLength(next, "utf8") <= maxBytes) return next;
  // Slice bytes once, then drop any leading UTF-8 continuation bytes so a
  // multibyte character is never split.
  let buf = Buffer.from(next, "utf8");
  if (buf.length > maxBytes) buf = buf.subarray(buf.length - maxBytes);
  let start = 0;
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString("utf8");
}
