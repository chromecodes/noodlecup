import { spawn, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { LoginEvent, LoginFlowHandle, ProfileRecord } from "@noodlecup/domain";
import { redactSecrets } from "@noodlecup/domain";

export type ProbeResult = boolean | null;

export interface ProviderProbeDetail {
  ok: ProbeResult;
  status?: number;
  detail?: string;
}

export interface ProviderProbeOptions {
  fetchImpl?: typeof fetch;
  /** Real model IDs (e.g. `profile.defaultModel`, discovered models) for providers whose `/models` endpoint is unauthenticated (NVIDIA). */
  modelCandidates?: readonly string[];
}

interface ProviderProbeSpec {
  /** Models-list endpoint used to verify the key (when auth is enforced on `/models`). */
  url: string;
  /** Request headers carrying the key (never logged or echoed). */
  headers?: (apiKey: string) => Record<string, string>;
  /** True when the key travels in the query string instead of a header (Google AI style). */
  keyInQuery?: boolean;
  /** Model-id prefixes owned by this provider (`id.split("/")[0]`). */
  modelPrefixes: string[];
  /** When `/models` is unauthenticated, POST a zero-token auth-only request against a real candidate model. */
  chatAuthUrl?: string;
}

/** Shared data table: known provider API-key env vars → how to verify them. */
export const PROVIDER_PROBES: Record<string, ProviderProbeSpec> = {
  ANTHROPIC_API_KEY: {
    url: "https://api.anthropic.com/v1/models",
    headers: (apiKey) => ({ "x-api-key": apiKey, "anthropic-version": "2023-06-01" }),
    modelPrefixes: ["anthropic"],
  },
  OPENAI_API_KEY: {
    url: "https://api.openai.com/v1/models",
    headers: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
    modelPrefixes: ["openai"],
  },
  NVIDIA_API_KEY: {
    url: "https://integrate.api.nvidia.com/v1/models",
    chatAuthUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
    headers: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
    modelPrefixes: ["nvidia"],
  },
  GEMINI_API_KEY: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    keyInQuery: true,
    modelPrefixes: ["google", "gemini"],
  },
  GOOGLE_API_KEY: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    keyInQuery: true,
    modelPrefixes: ["google", "gemini"],
  },
};

function stripDoubleProviderPrefix(modelId: string, prefix: string): string {
  const re = new RegExp(`^${prefix}\\/([^/]+\\/.+)$`, "i");
  const m = re.exec(modelId);
  return m?.[1] ?? modelId;
}

function extractSafeHttpDetail(rawBody: string, apiKey: string): string | undefined {
  const trimmed = rawBody.trim();
  if (!trimmed) return undefined;
  let detail = trimmed;
  try {
    const parsed = JSON.parse(trimmed) as { detail?: unknown; message?: unknown; error?: { message?: unknown } | string };
    if (typeof parsed.detail === "string" && parsed.detail.trim()) detail = parsed.detail.trim();
    else if (typeof parsed.message === "string" && parsed.message.trim()) detail = parsed.message.trim();
    else if (typeof parsed.error === "string" && parsed.error.trim()) detail = parsed.error.trim();
    else if (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string" && parsed.error.message.trim()) {
      detail = parsed.error.message.trim();
    }
  } catch { /* plain text body */ }
  const withoutKey = apiKey ? detail.split(apiKey).join("[REDACTED]") : detail;
  const redacted = redactSecrets(withoutKey).slice(0, 200).trim();
  return redacted || undefined;
}

/**
 * Verifies a provider API key with structured failure detail (never leaks the key).
 * - `ok: true`  — provider accepted auth.
 * - `ok: false` — HTTP 401/403 (definite auth failure).
 * - `ok: null`  — inconclusive (network error, timeout, 429/5xx, unknown env var, or no candidate chat model). Callers MUST fail open.
 */
export async function probeProviderApiKey(
  envVarName: string,
  apiKey: string,
  opts: ProviderProbeOptions = {},
): Promise<ProviderProbeDetail> {
  const spec = PROVIDER_PROBES[envVarName];
  if (!spec || !apiKey) return { ok: null };
  const fetchImpl = opts.fetchImpl ?? fetch;

  // NVIDIA's GET /v1/models returns 200 even for garbage keys, so verify auth via
  // a zero-token POST (max_tokens: -1 triggers schema 400 after gateway auth).
  if (spec.chatAuthUrl) {
    const seen = new Set<string>();
    const candidates: string[] = [];
    for (const raw of opts.modelCandidates ?? []) {
      const cleaned = stripDoubleProviderPrefix(String(raw ?? "").trim(), "nvidia");
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      candidates.push(cleaned);
      if (candidates.length >= 3) break;
    }
    if (candidates.length === 0) return { ok: null };
    const headers: Record<string, string> = {
      ...(spec.headers ? spec.headers(apiKey) : {}),
      "content-type": "application/json",
    };
    for (const model of candidates) {
      try {
        const res = await fetchImpl(spec.chatAuthUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ model, messages: [{ role: "user", content: "." }], max_tokens: -1, stream: false }),
          signal: AbortSignal.timeout(4000),
        });
        if (res.status === 401 || res.status === 403) {
          const detail = extractSafeHttpDetail(await res.text().catch(() => ""), apiKey);
          return { ok: false, status: res.status, ...(detail ? { detail } : {}) };
        }
        if (res.status === 404) continue; // model may not be a chat endpoint; try next candidate
        if (res.ok || res.status === 400 || res.status === 422) {
          const bodyText = res.ok ? "" : await res.text().catch(() => "");
          if (/\b(invalid api key|unauthorized|forbidden|invalid jwt)\b/i.test(bodyText)) {
            const detail = extractSafeHttpDetail(bodyText, apiKey);
            return { ok: false, status: res.status, ...(detail ? { detail } : {}) };
          }
          return { ok: true, status: res.status };
        }
        return { ok: null, status: res.status };
      } catch {
        return { ok: null };
      }
    }
    return { ok: null };
  }

  let url = spec.url;
  const headers: Record<string, string> = spec.headers ? spec.headers(apiKey) : {};
  if (spec.keyInQuery) url += `${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(apiKey)}`;
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(4000) });
    if (res.ok) return { ok: true, status: res.status };
    if (res.status === 401 || res.status === 403) {
      const detail = extractSafeHttpDetail(await res.text().catch(() => ""), apiKey);
      return { ok: false, status: res.status, ...(detail ? { detail } : {}) };
    }
    return { ok: null, status: res.status };
  } catch {
    return { ok: null };
  }
}

/**
 * Boolean wrapper over `probeProviderApiKey` preserved for callers/tests.
 */
export async function probeProviderModelsEndpoint(
  envVarName: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  modelCandidates?: readonly string[],
): Promise<ProbeResult> {
  const res = await probeProviderApiKey(envVarName, apiKey, {
    fetchImpl,
    ...(modelCandidates ? { modelCandidates } : {}),
  });
  return res.ok;
}

export interface RunResult { stdout: string; stderr: string; code: number }

/**
 * Resolve standard user CLI bin directories that GUI desktop launchers
 * (`.desktop` entries, macOS Finder/Dock, systemd units) omit from `PATH`.
 * Pure aside from checking directory existence — never spawns a login shell.
 */
export function augmentPath(currentPath: string = process.env.PATH ?? "", home: string = homedir()): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  const push = (dir: string) => {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    parts.push(trimmed);
  };
  for (const dir of currentPath.split(":")) push(dir);

  const candidates = [
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".cargo", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".asdf", "shims"),
    join(home, ".volta", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const nvmDir = join(home, ".nvm", "versions", "node");
  if (existsSync(nvmDir)) {
    try {
      const versions = readdirSync(nvmDir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const ver of versions) candidates.push(join(nvmDir, ver, "bin"));
    } catch { /* unreadable nvm dir */ }
  }
  for (const dir of candidates) {
    if (!seen.has(dir) && existsSync(dir)) push(dir);
  }
  return parts.join(":");
}

function envWithAugmentedPath(base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(base ?? process.env) };
  env.PATH = augmentPath(env.PATH ?? "");
  return env;
}

export function runCommand(
  cmd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number; input?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: envWithAugmentedPath(opts.env), cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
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
  const env: NodeJS.ProcessEnv = envWithAugmentedPath(process.env);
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
  const child = spawn(cmd, args, { env: envWithAugmentedPath(opts.env), cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
  return new SpawnLoginHandle(child);
}

/**
 * Expand `${VAR}` placeholders strictly in memory from `resolvedSecrets` (with
 * optional fallback lookup). Tracks unresolved variable names without ever
 * returning or logging secret values.
 */
export function expandEnvPlaceholders(
  raw: string,
  resolvedSecrets: Record<string, string>,
  fallbackEnv?: NodeJS.ProcessEnv,
): { value: string; missing: string[] } {
  const missing: string[] = [];
  const value = raw.replace(/\$\{([^}]+)\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    if (!key) return "";
    if (Object.prototype.hasOwnProperty.call(resolvedSecrets, key)) {
      return resolvedSecrets[key] ?? "";
    }
    if (fallbackEnv && typeof fallbackEnv[key] === "string") {
      return fallbackEnv[key]!;
    }
    missing.push(key);
    return "";
  });
  return { value, missing };
}

export function binaryExists(cmd: string): boolean {
  const path = augmentPath(process.env.PATH ?? "");
  for (const dir of path.split(":")) {
    if (!dir) continue;
    try { accessSync(join(dir, cmd), constants.X_OK); return true; } catch { /* next */ }
  }
  return false;
}

/**
 * Bounded line-buffered stream emitter shared across bridge child processes.
 * Caps partial buffers so runaway stderr never exhausts memory.
 */
export interface LineEmitter {
  push(chunk: string | Buffer): void;
  flush(): void;
  subscribe(cb: (line: string) => void): () => void;
}

export function createLineEmitter(maxLineLength = 4096): LineEmitter {
  const listeners = new Set<(line: string) => void>();
  let buffer = "";

  const emitLine = (raw: string) => {
    const line = raw.trim();
    if (!line || listeners.size === 0) return;
    const bounded = line.length > maxLineLength ? line.slice(0, maxLineLength) : line;
    for (const cb of listeners) {
      try { cb(bounded); } catch { /* listener isolation */ }
    }
  };

  return {
    push(chunk) {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (!text) return;
      buffer += text;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        emitLine(line);
      }
      if (buffer.length > maxLineLength) {
        emitLine(buffer.slice(0, maxLineLength));
        buffer = "";
      }
    },
    flush() {
      if (!buffer) return;
      const tail = buffer;
      buffer = "";
      emitLine(tail);
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
  };
}

/**
 * Bounded, secret-redacted stderr tail buffer shared across bridge child
 * processes so abnormal exits can surface actionable diagnostics without
 * unbounded memory growth or credential leaks.
 */
export interface StderrTail {
  push(chunk: string | Buffer): void;
  format(maxSnippetBytes?: number): string | null;
  clear(): void;
}

export function createStderrTail(opts?: { maxBytes?: number; maxLines?: number }): StderrTail {
  const maxBytes = opts?.maxBytes ?? 4096;
  const maxLines = opts?.maxLines ?? 8;
  let buffer = "";

  return {
    push(chunk) {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (!text) return;
      buffer += text;
      if (buffer.length > maxBytes) {
        buffer = buffer.slice(buffer.length - maxBytes);
      }
    },
    format(maxSnippetBytes = 600) {
      const lines = buffer
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length === 0) return null;
      const tail = lines.slice(-maxLines).join("\n");
      const redacted = redactSecrets(tail).trim();
      if (!redacted) return null;
      if (redacted.length <= maxSnippetBytes) return redacted;
      return `…${redacted.slice(redacted.length - Math.max(0, maxSnippetBytes - 1))}`;
    },
    clear() {
      buffer = "";
    },
  };
}
