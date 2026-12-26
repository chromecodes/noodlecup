import { spawn } from "node:child_process";

export const MAX_SPAWN_OUTPUT_CHARS = 200_000;

export interface SpawnCaptureOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  maxOutputChars?: number;
}

export interface SpawnCaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

/**
 * Run a child process with an explicit argv (never a shell) and capture
 * bounded stdout/stderr. Times out with SIGTERM, escalating to SIGKILL after
 * 1s. Spawn errors surface as exit code `-1` plus the error message in stderr.
 */
export function runSpawnCapture(
  cmd: string,
  args: string[],
  opts: SpawnCaptureOptions = {},
): Promise<SpawnCaptureResult> {
  const timeoutMs = Math.max(1, Math.floor(opts.timeoutMs ?? 30_000));
  const maxOutput = Math.max(1_000, Math.floor(opts.maxOutputChars ?? MAX_SPAWN_OUTPUT_CHARS));
  const start = Date.now();
  return new Promise<SpawnCaptureResult>((resolveDone) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, {
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.env ? { env: opts.env } : {}),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      resolveDone({
        code: -1,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
        timedOut: false,
      });
      return;
    }
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolveDone({ code, stdout, stderr, durationMs: Date.now() - start, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, 1000);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < maxOutput) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < maxOutput) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      if (stderr.length < maxOutput) stderr += err.message;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}

/** True when captured output indicates the spawned CLI binary is absent. */
export function spawnMissingCli(
  cmd: string,
  res: { code: number | null; stderr: string; timedOut?: boolean },
): boolean {
  if (res.timedOut) return false;
  const pattern = new RegExp(`spawn ${escapeRegex(cmd)} ENOENT|ENOENT|${escapeRegex(cmd)}: (command )?not found`, "i");
  return pattern.test(res.stderr ?? "");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
