import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_KOKORO_URL = "http://127.0.0.1:8756";
export const MAX_KOKORO_RESPONSE_BYTES = 25 * 1024 * 1024; // 25 MB
const SYNTH_TIMEOUT_MS = 60_000;
const HEALTH_TIMEOUT_MS = 2_000;
const CANCEL_TIMEOUT_MS = 2_000;
const STOP_GRACE_MS = 3_000;
const MAX_STDERR_CHARS = 400;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface TtsStatus {
  engine: "kokoro";
  available: boolean;
  ready: boolean;
  installed: boolean;
  starting: boolean;
  managed: boolean;
  url: string;
  voices: string[];
  defaultVoice: string | null;
  error: string | null;
}

export interface KokoroSynthesizeInput {
  text: string;
  voice?: string;
  speed?: number;
  jobId?: string;
}

export interface KokoroSynthesizeResult {
  audio: Buffer;
  contentType: string;
}

export class TtsServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = "TtsServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface KokoroTtsServiceOptions {
  baseUrl?: string;
  allowRemote?: boolean;
  binaryPath?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
  existsImpl?: (path: string) => boolean;
}

function validateBaseUrl(rawUrl: string, allowRemote: boolean): { url: string | null; error: string | null } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { url: null, error: "Invalid or non-loopback NOODLECUP_KOKORO_URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { url: null, error: "Invalid or non-loopback NOODLECUP_KOKORO_URL" };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!allowRemote && !LOOPBACK_HOSTS.has(hostname)) {
    return { url: null, error: "Invalid or non-loopback NOODLECUP_KOKORO_URL" };
  }
  // Normalize trailing slash out so path concatenation is deterministic.
  const normalized = parsed.toString().replace(/\/+$/, "");
  return { url: normalized, error: null };
}

function defaultBinaryPath(): string {
  const fromEnv = process.env.NOODLECUP_KOKORO_BIN?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), ".local", "bin", "kokoro-daemon");
}

function isAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || err.name === "TimeoutError";
}

function extractErrorMessage(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown; detail?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail.trim();
  } catch {
    // Non-JSON error body
  }
  return trimmed.slice(0, 300);
}

async function readResponseWithCap(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new TtsServiceError(502, `TTS audio response exceeded ${maxBytes} bytes limit`, "response_too_large");
    }
  }

  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new TtsServiceError(502, `TTS audio response exceeded ${maxBytes} bytes limit`, "response_too_large");
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new TtsServiceError(502, `TTS audio response exceeded ${maxBytes} bytes limit`, "response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/**
 * Proxy and optional managed lifecycle controller for the local loopback
 * Kokoro-82M TTS daemon (`kokoro-daemon`).
 *
 * Security invariants:
 * - Only loopback URLs are accepted unless `NOODLECUP_KOKORO_ALLOW_REMOTE=1`.
 * - Never throws on server boot for invalid/missing config or daemon.
 * - Spawns `kokoro-daemon` directly with zero shell interpolation.
 * - Only ever terminates a child process spawned by this instance.
 * - Never hardcodes voice IDs — voices come strictly from `/health`.
 */
export class KokoroTtsService {
  private readonly rawUrl: string;
  private readonly validatedUrl: string | null;
  private readonly configError: string | null;
  private readonly binaryPath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: typeof spawn;
  private readonly existsImpl: (path: string) => boolean;

  private managedChild: ChildProcess | null = null;
  private starting = false;
  private lastStartError: string | null = null;
  private recentStderr = "";
  private readonly activeJobs = new Map<string, AbortController>();

  constructor(opts: KokoroTtsServiceOptions = {}) {
    this.rawUrl = opts.baseUrl?.trim() || process.env.NOODLECUP_KOKORO_URL?.trim() || DEFAULT_KOKORO_URL;
    const allowRemote = opts.allowRemote ?? process.env.NOODLECUP_KOKORO_ALLOW_REMOTE === "1";
    const validated = validateBaseUrl(this.rawUrl, allowRemote);
    this.validatedUrl = validated.url;
    this.configError = validated.error;
    this.binaryPath = opts.binaryPath?.trim() || defaultBinaryPath();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.spawnImpl = opts.spawnImpl ?? spawn;
    this.existsImpl = opts.existsImpl ?? existsSync;
  }

  private isInstalled(): boolean {
    if (this.configError) return false;
    try {
      return this.existsImpl(this.binaryPath);
    } catch {
      return false;
    }
  }

  async getStatus(): Promise<TtsStatus> {
    const url = this.validatedUrl ?? this.rawUrl;
    if (this.configError || !this.validatedUrl) {
      return {
        engine: "kokoro",
        available: false,
        ready: false,
        installed: false,
        starting: false,
        managed: false,
        url,
        voices: [],
        defaultVoice: null,
        error: this.configError ?? "Invalid or non-loopback NOODLECUP_KOKORO_URL",
      };
    }

    const installed = this.isInstalled();
    const managed = this.managedChild !== null && this.managedChild.exitCode === null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.validatedUrl}/health`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          engine: "kokoro",
          available: false,
          ready: false,
          installed,
          starting: managed && this.starting,
          managed,
          url,
          voices: [],
          defaultVoice: null,
          error: `Kokoro health check returned HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as {
        status?: unknown;
        ready?: unknown;
        voices?: unknown;
        default_voice?: unknown;
      };
      const ready = data.status === "ok" && data.ready === true;
      if (ready) {
        this.starting = false;
        this.lastStartError = null;
      }
      const voices = Array.isArray(data.voices)
        ? data.voices.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : [];
      const defaultVoice =
        typeof data.default_voice === "string" && data.default_voice.trim().length > 0
          ? data.default_voice.trim()
          : null;
      return {
        engine: "kokoro",
        available: true,
        ready,
        installed,
        starting: !ready && managed && this.starting,
        managed,
        url,
        voices,
        defaultVoice,
        error: null,
      };
    } catch {
      return {
        engine: "kokoro",
        available: false,
        ready: false,
        installed,
        starting: managed && this.starting,
        managed,
        url,
        voices: [],
        defaultVoice: null,
        error: managed && this.starting ? null : this.lastStartError,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async synthesize(input: KokoroSynthesizeInput, externalSignal?: AbortSignal): Promise<KokoroSynthesizeResult> {
    if (this.configError || !this.validatedUrl) {
      throw new TtsServiceError(503, this.configError ?? "Kokoro TTS daemon is not configured", "kokoro_invalid_url");
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const timer = setTimeout(() => controller.abort(), SYNTH_TIMEOUT_MS);
    const jobId = input.jobId?.trim() || undefined;
    if (jobId) {
      this.activeJobs.set(jobId, controller);
    }

    try {
      const payload: Record<string, unknown> = {
        text: input.text,
        stream: false, // Required: _stream_wav writes concatenated multi-RIFF headers
      };
      if (input.voice) payload.voice = input.voice;
      if (typeof input.speed === "number") payload.speed = input.speed;
      if (jobId) payload.job_id = jobId;

      const res = await this.fetchImpl(`${this.validatedUrl}/synthesize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const rawText = await res.text().catch(() => "");
        const message = extractErrorMessage(rawText, `Kokoro synthesis failed (HTTP ${res.status})`);
        if (res.status === 400) {
          throw new TtsServiceError(400, message, "kokoro_bad_request");
        }
        throw new TtsServiceError(502, message, "kokoro_upstream_error");
      }

      const audio = await readResponseWithCap(res, MAX_KOKORO_RESPONSE_BYTES);
      return {
        audio,
        contentType: "audio/wav",
      };
    } catch (err) {
      if (err instanceof TtsServiceError) throw err;
      if (isAbortError(err)) {
        throw new TtsServiceError(499, "TTS synthesis aborted", "kokoro_aborted");
      }
      throw new TtsServiceError(503, "Kokoro TTS daemon is not running", "kokoro_offline");
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      if (jobId && this.activeJobs.get(jobId) === controller) {
        this.activeJobs.delete(jobId);
      }
    }
  }

  async cancel(jobId?: string): Promise<{ cancelled: true }> {
    const cleanId = jobId?.trim();
    if (!cleanId) return { cancelled: true };

    const active = this.activeJobs.get(cleanId);
    if (active) {
      this.activeJobs.delete(cleanId);
      active.abort();
    }

    if (this.validatedUrl && !this.configError) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CANCEL_TIMEOUT_MS);
      try {
        await this.fetchImpl(
          `${this.validatedUrl}/synthesize?job_id=${encodeURIComponent(cleanId)}`,
          { method: "DELETE", signal: controller.signal },
        );
      } catch {
        // Best-effort upstream cancellation only
      } finally {
        clearTimeout(timer);
      }
    }
    return { cancelled: true };
  }

  async start(): Promise<{ status: TtsStatus; notInstalled?: boolean }> {
    const current = await this.getStatus();
    if (current.ready) {
      return { status: current };
    }
    if (this.configError || !this.validatedUrl) {
      return { status: current };
    }
    if (!current.installed) {
      return { status: current, notInstalled: true };
    }
    if (this.managedChild && this.managedChild.exitCode === null) {
      this.starting = true;
      return {
        status: {
          ...current,
          starting: true,
          managed: true,
        },
      };
    }

    this.recentStderr = "";
    this.lastStartError = null;
    this.starting = true;

    const child = this.spawnImpl(this.binaryPath, [], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    this.managedChild = child;

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.recentStderr = `${this.recentStderr}${text}`.slice(-MAX_STDERR_CHARS);
    });

    child.once("error", (err) => {
      if (this.managedChild === child) {
        this.managedChild = null;
        this.starting = false;
        this.lastStartError = err.message || "Failed to spawn kokoro-daemon";
      }
    });

    child.once("exit", (code, signal) => {
      if (this.managedChild === child) {
        this.managedChild = null;
        this.starting = false;
        if (code !== 0 && code !== null) {
          const snippet = this.recentStderr.trim();
          this.lastStartError = snippet
            ? `kokoro-daemon exited (${code}): ${snippet}`
            : `kokoro-daemon exited with code ${code}`;
        } else if (signal && signal !== "SIGTERM" && signal !== "SIGKILL") {
          this.lastStartError = `kokoro-daemon exited on signal ${signal}`;
        }
      }
    });

    return {
      status: {
        ...current,
        starting: true,
        managed: true,
        error: null,
      },
    };
  }

  async stop(): Promise<{ stopped: boolean; status: TtsStatus }> {
    const child = this.managedChild;
    if (!child || child.exitCode !== null) {
      this.managedChild = null;
      this.starting = false;
      const status = await this.getStatus();
      return { stopped: false, status };
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
        finish();
      }, STOP_GRACE_MS);

      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    });

    if (this.managedChild === child) {
      this.managedChild = null;
    }
    this.starting = false;
    const status = await this.getStatus();
    return { stopped: true, status };
  }

  async shutdown(): Promise<void> {
    for (const controller of this.activeJobs.values()) {
      controller.abort();
    }
    this.activeJobs.clear();
    await this.stop().catch(() => {});
  }
}
