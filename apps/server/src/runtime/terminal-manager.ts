import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { platform, tmpdir } from "node:os";

export type TerminalStream = "stdout" | "stderr";

export type TerminalOutputListener = (termId: string, data: string, stream: TerminalStream) => void;
export type TerminalExitListener = (termId: string, code: number | null) => void;

/** Per-session scrollback cap (128 KB) so chatty sessions never grow unbounded. */
export const TERMINAL_SCROLLBACK_BYTES = 128 * 1024;

interface TerminalSession {
  child: ChildProcessWithoutNullStreams;
  scrollback: string;
  exited: boolean;
}

/**
 * Default shell for a session: `$SHELL` when it exists, otherwise `sh` on
 * POSIX / `powershell` on Windows. The path is passed as argv[0] to `spawn`
 * (never through a shell), so arbitrary `$SHELL` content can't be injected.
 */
export function resolveShell(explicit?: string | null): string {
  const candidate = explicit ?? process.env.SHELL;
  if (candidate && existsSync(candidate)) return candidate;
  return platform() === "win32" ? "powershell" : "/bin/sh";
}

/**
 * Lightweight per-tab interactive shell sessions (terminal blueprint §3).
 * Zero native addons: every session is a plain `node:child_process` spawn of
 * the user's shell with a pty-less pipe stdio. Output is appended to a
 * bounded in-memory scrollback ring buffer per session; listeners receive
 * every chunk live. `closeAll()` kills every child cleanly on server shutdown.
 */
export class TerminalManager {
  private sessions = new Map<string, TerminalSession>();
  private outputListeners = new Set<TerminalOutputListener>();
  private exitListeners = new Set<TerminalExitListener>();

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
    return this.sessions.get(termId)?.scrollback ?? "";
  }

  has(termId: string): boolean {
    return this.sessions.has(termId);
  }

  /**
   * Spawn a shell for `termId`. Returns false when the id is already live.
   * `cwd` must exist; a missing cwd degrades to the OS temp dir.
   */
  open(termId: string, cwd: string, opts: { shell?: string | null; cols?: number; rows?: number } = {}): boolean {
    if (this.sessions.has(termId)) return false;
    const shell = resolveShell(opts.shell);
    const workingDir = cwd && existsSync(cwd) ? cwd : tmpdir();
    const child = spawn(shell, [], {
      cwd: workingDir,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLUMNS: String(opts.cols ?? 80),
        LINES: String(opts.rows ?? 24),
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const session: TerminalSession = { child, scrollback: "", exited: false };
    this.sessions.set(termId, session);

    const append = (chunk: Buffer, stream: TerminalStream) => {
      const text = chunk.toString("utf8");
      session.scrollback = appendCapped(session.scrollback, text, TERMINAL_SCROLLBACK_BYTES);
      for (const l of this.outputListeners) { try { l(termId, text, stream); } catch { /* isolation */ } }
    };
    child.stdout.on("data", (chunk: Buffer) => append(chunk, "stdout"));
    child.stderr.on("data", (chunk: Buffer) => append(chunk, "stderr"));

    child.on("error", () => {
      // Spawn failure (bad shell path etc.): surface as an immediate exit.
      this.finish(termId, session, null);
    });
    child.on("close", (code) => this.finish(termId, session, code));
    return true;
  }

  private finish(termId: string, session: TerminalSession, code: number | null): void {
    if (session.exited) return;
    session.exited = true;
    if (this.sessions.get(termId) === session) this.sessions.delete(termId);
    for (const l of this.exitListeners) { try { l(termId, code); } catch { /* isolation */ } }
  }

  /** Write raw input bytes to a session's stdin. False when the session is gone. */
  write(termId: string, data: string): boolean {
    const session = this.sessions.get(termId);
    if (!session || session.exited || !session.child.stdin.writable) return false;
    session.child.stdin.write(data);
    return true;
  }

  /** SIGTERM a session; the close event drives the `onExit` fan-out. */
  kill(termId: string): void {
    const session = this.sessions.get(termId);
    if (!session || session.exited) return;
    try { session.child.kill(); } catch { /* already gone */ }
  }

  /** Kill every live session (server shutdown). */
  closeAll(): void {
    for (const termId of [...this.sessions.keys()]) this.kill(termId);
  }
}

/** Append to a string buffer, keeping only the trailing `maxBytes` UTF-8 bytes. */
export function appendCapped(current: string, chunk: string, maxBytes: number): string {
  let next = current + chunk;
  let bytes = Buffer.byteLength(next, "utf8");
  if (bytes <= maxBytes) return next;
  // Drop leading whole characters until the remainder fits the cap.
  let cut = next.length - 1;
  while (cut > 0 && Buffer.byteLength(next.slice(cut), "utf8") < maxBytes) cut -= 1;
  next = next.slice(cut);
  bytes = Buffer.byteLength(next, "utf8");
  // Final safety: a single oversized character still over budget gets sliced.
  if (bytes > maxBytes) next = next.slice(next.length - maxBytes);
  return next;
}