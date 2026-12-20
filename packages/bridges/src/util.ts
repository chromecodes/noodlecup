import { spawn, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { LoginEvent, LoginFlowHandle, ProfileRecord } from "@noodlecup/domain";

export interface RunResult { stdout: string; stderr: string; code: number }

export function runCommand(
  cmd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number; input?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = ""; let stderr = ""; let done = false;
    const timer = opts.timeoutMs ? setTimeout(() => { if (!done) { done = true; child.kill("SIGKILL"); resolve({ stdout, stderr: stderr + "\n[timeout]", code: -1 }); } }, opts.timeoutMs) : null;
    child.stdout?.on("data", (d) => { stdout += d.toString(); });
    child.stderr?.on("data", (d) => { stderr += d.toString(); });
    child.on("error", (e) => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve({ stdout, stderr: String(e), code: -1 }); } });
    child.on("close", (code) => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve({ stdout, stderr, code: code ?? -1 }); } });
    if (opts.input !== undefined) { child.stdin?.write(opts.input); child.stdin?.end(); }
    else child.stdin?.end();
  });
}

export async function ensureDir(p: string): Promise<void> { await mkdir(p, { recursive: true }); }

/** Known ambient provider API-key env vars stripped before layering profile secrets. */
export const AMBIENT_SECRET_ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "NVIDIA_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "COHERE_API_KEY",
] as const;

/**
 * Secret env for a child process: inherited env with ambient provider API keys
 * stripped so isolated profiles do not bleed credentials, then overridden by
 * resolvedSecrets (never logged) and caller extras.
 */
export function childEnv(profile: ProfileRecord, resolvedSecrets: Record<string, string>, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of AMBIENT_SECRET_ENV_VARS) delete env[key];
  if (profile.envVarName) delete env[profile.envVarName];
  return { ...env, ...resolvedSecrets, ...extra };
}

export class SpawnLoginHandle implements LoginFlowHandle {
  readonly loginId = randomUUID();
  private listeners = new Set<(e: LoginEvent) => void>();
  private waitPromise: Promise<number>;
  constructor(private child: ChildProcess) {
    const emit = (e: LoginEvent) => { for (const l of this.listeners) { try { l(e); } catch { /* listener isolation */ } } };
    this.waitPromise = new Promise((resolve) => {
      child.on("close", (code) => { emit({ type: "exit", code: code ?? -1 }); resolve(code ?? -1); });
      child.on("error", (e) => { emit({ type: "error", message: String(e) }); resolve(-1); });
    });
    const onData = (buf: Buffer) => {
      const text = buf.toString();
      emit({ type: "output", text });
      const urlMatch = text.match(/https?:\/\/[^\s"']+/);
      if (urlMatch) emit({ type: "url", url: urlMatch[0] });
      if (/code|enter|paste/i.test(text) && /[:>]\s*$/.test(text.trimEnd())) emit({ type: "prompt", prompt: text.trim() });
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
  }
  onEvent(l: (e: LoginEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  writeInput(line: string): void { try { this.child.stdin?.write(line.endsWith("\n") ? line : line + "\n"); } catch { /* closed */ } }
  wait(): Promise<number> { return this.waitPromise; }
  async cancel(): Promise<void> { try { this.child.kill("SIGTERM"); } catch { /* noop */ } }
}

export function spawnLogin(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string }): SpawnLoginHandle {
  const child = spawn(cmd, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
  return new SpawnLoginHandle(child);
}

export function binaryExists(cmd: string): boolean {
  const path = process.env.PATH ?? "";
  for (const dir of path.split(":")) {
    if (!dir) continue;
    try { accessSync(join(dir, cmd), constants.X_OK); return true; } catch { /* next */ }
  }
  return false;
}
