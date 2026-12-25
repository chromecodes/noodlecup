import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  SshConfigAlias,
  SshExecInput,
  SshHostRecord,
  SshTestResult,
} from "@noodlecup/domain";

export interface SshExecResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface SshRunOptions {
  /** Directory containing `.ssh/config` (defaults to `~`). */
  homeDir?: string;
  timeoutMs?: number;
  /** Injectable environment (tests / controlled PATH). */
  env?: NodeJS.ProcessEnv;
}

const MAX_CAPTURE_CHARS = 200_000;
const DEFAULT_TEST_TIMEOUT_MS = 10_000;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;

interface SpawnCaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError: string | null;
  durationMs: number;
}

function spawnCapture(
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; env?: NodeJS.ProcessEnv },
): Promise<SpawnCaptureResult> {
  const start = Date.now();
  return new Promise((resolveDone) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: string | null = null;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const child = spawn(cmd, args, {
      ...(opts.env ? { env: opts.env } : {}),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolveDone({
        code,
        stdout,
        stderr,
        timedOut,
        spawnError,
        durationMs: Date.now() - start,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }, 1000);
      killTimer.unref?.();
    }, opts.timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE_CHARS) {
        stdout += d.toString("utf8").slice(0, MAX_CAPTURE_CHARS - stdout.length);
      }
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE_CHARS) {
        stderr += d.toString("utf8").slice(0, MAX_CAPTURE_CHARS - stderr.length);
      }
    });
    child.on("error", (err) => {
      spawnError = err.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/**
 * Parses `~/.ssh/config` `Host` blocks ONLY into alias metadata (`alias`,
 * `hostname`, `user`, `port`). Never reads `IdentityFile` contents or any
 * private key material; wildcard `Host` patterns are skipped.
 */
export function parseSshConfig(content: string): SshConfigAlias[] {
  const out: SshConfigAlias[] = [];
  const seen = new Set<string>();
  let aliases: string[] = [];
  let hostname: string | null = null;
  let user: string | null = null;
  let port: number | null = null;

  const flush = () => {
    for (const alias of aliases) {
      if (!alias || seen.has(alias)) continue;
      seen.add(alias);
      out.push({ alias, hostname, user, port });
    }
    aliases = [];
    hostname = null;
    user = null;
    port = null;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([^\s=]+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (key === "host") {
      flush();
      aliases = value
        .split(/\s+/)
        .map((a) => a.trim())
        .filter((a) => a.length > 0 && !/[*?!]/.test(a));
      continue;
    }
    if (key === "match") {
      flush();
      continue;
    }
    if (aliases.length === 0) continue;
    if (key === "hostname") {
      hostname = value || null;
    } else if (key === "user") {
      user = value || null;
    } else if (key === "port") {
      const parsed = Number.parseInt(value, 10);
      port = Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
    }
    // IdentityFile / ProxyCommand / etc. are deliberately ignored — no key
    // contents are ever read, stored, or returned.
  }
  flush();
  return out;
}

/** Reads `~/.ssh/config` (or `homeDir/.ssh/config`) aliases; missing file -> `[]`. */
export function readSshConfigAliases(homeDir: string = homedir()): SshConfigAlias[] {
  const path = join(homeDir, ".ssh", "config");
  if (!existsSync(path)) return [];
  try {
    return parseSshConfig(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
}

export function sshTarget(host: Pick<SshHostRecord, "hostname" | "user">): string {
  return host.user ? `${host.user}@${host.hostname}` : host.hostname;
}

function sshBaseArgs(host: Pick<SshHostRecord, "hostname" | "user" | "port">): string[] {
  const args = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"];
  const port = host.port && host.port !== 22 ? Math.min(65535, Math.max(1, Math.floor(host.port))) : null;
  if (port !== null) args.push("-p", String(port));
  return args;
}

/** Health test via `ssh -o BatchMode=yes -o ConnectTimeout=5 <target> echo ok`. */
export async function testSshHost(
  host: Pick<SshHostRecord, "hostname" | "user" | "port">,
  opts: SshRunOptions = {},
): Promise<SshTestResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  const args = [...sshBaseArgs(host), sshTarget(host), "echo", "ok"];
  const res = await spawnCapture("ssh", args, {
    timeoutMs,
    ...(opts.env ? { env: opts.env } : {}),
  });
  if (res.spawnError) {
    const error = /ENOENT/.test(res.spawnError) ? "ssh CLI not installed" : res.spawnError;
    return { ok: false, latencyMs: res.durationMs, hostname: null, error };
  }
  if (res.timedOut) {
    return { ok: false, latencyMs: res.durationMs, hostname: null, error: `ssh timed out after ${timeoutMs}ms` };
  }
  if (res.code === 0 && /\bok\b/.test(res.stdout)) {
    return { ok: true, latencyMs: res.durationMs, hostname: host.hostname, error: null };
  }
  return {
    ok: false,
    latencyMs: res.durationMs,
    hostname: null,
    error: res.stderr.trim().slice(0, 500) || `ssh exited with code ${res.code ?? -1}`,
  };
}

/** Bounded non-interactive remote exec (`spawn("ssh", ...)`, no shell interpolation). */
export async function execSshHost(
  host: Pick<SshHostRecord, "hostname" | "user" | "port">,
  input: SshExecInput,
  opts: SshRunOptions = {},
): Promise<SshExecResult> {
  const command = input.command.trim();
  if (!command) throw new Error("command is required");
  const timeoutMs = Math.min(120_000, Math.max(100, Math.floor(input.timeoutMs ?? opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS)));
  const args = [...sshBaseArgs(host), sshTarget(host), command, ...(input.args ?? [])];
  const res = await spawnCapture("ssh", args, {
    timeoutMs,
    ...(opts.env ? { env: opts.env } : {}),
  });
  const stderr = res.spawnError
    ? `${res.stderr}${res.stderr ? "\n" : ""}${/ENOENT/.test(res.spawnError) ? "ssh CLI not installed" : res.spawnError}`
    : res.stderr;
  return {
    ok: !res.spawnError && !res.timedOut && res.code === 0,
    exitCode: res.code,
    stdout: res.stdout,
    stderr,
    timedOut: res.timedOut,
    durationMs: res.durationMs,
  };
}

/** Convenience wrapper bound to optional home/env overrides (server runtime/tests). */
export class SshManager {
  constructor(private readonly opts: SshRunOptions = {}) {}

  configAliases(homeDir?: string): SshConfigAlias[] {
    return readSshConfigAliases(homeDir ?? this.opts.homeDir);
  }

  test(host: Pick<SshHostRecord, "hostname" | "user" | "port">): Promise<SshTestResult> {
    return testSshHost(host, this.opts);
  }

  exec(host: Pick<SshHostRecord, "hostname" | "user" | "port">, input: SshExecInput): Promise<SshExecResult> {
    return execSshHost(host, input, this.opts);
  }
}
