import { spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";

export const DEFAULT_OPUS_BITRATE_KBPS = 24;
export const MIN_OPUS_BITRATE_KBPS = 16;
export const MAX_OPUS_BITRATE_KBPS = 32;
export const DEFAULT_OPUS_SAMPLE_RATE_HZ = 24_000;
export const DEFAULT_TRANSCODE_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_INPUT_BYTES = 25 * 1024 * 1024;

export const TranscodeOptionsSchema = z.strictObject({
  format: z.enum(["opus", "wav"]).optional(),
  bitrateKbps: z.number().int().min(MIN_OPUS_BITRATE_KBPS).max(MAX_OPUS_BITRATE_KBPS).optional(),
  sampleRateHz: z.union([z.literal(24_000), z.literal(48_000)]).optional(),
  timeoutMs: z.number().finite().positive().max(120_000).optional(),
  maxOutputBytes: z.number().int().positive().optional(),
  maxInputBytes: z.number().int().positive().optional(),
  allowFallback: z.boolean().optional(),
});

export type TranscodeOptions = z.infer<typeof TranscodeOptionsSchema>;

export type TranscodeResult =
  | {
      ok: true;
      format: "opus" | "wav";
      fallback: boolean;
      reason: string | null;
      bytes: Buffer;
      originalBytes: number;
      outputBytes: number;
      contentType: "audio/ogg" | "audio/wav";
      bitrateKbps: number | null;
      sampleRateHz: number | null;
    }
  | {
      ok: false;
      error: string;
      code: string;
      originalBytes: number;
      outputBytes: number | null;
    };

export interface FfmpegProbeResult {
  available: boolean;
  reason: string | null;
}

export interface RelayOpusTranscoderOptions {
  spawnImpl?: typeof spawn;
  ffmpegPath?: string;
  probeTimeoutMs?: number;
}

type SpawnImpl = typeof spawn;

function fallbackWav(wav: Buffer, reason: string, bitrateKbps: number, sampleRateHz: number): TranscodeResult {
  return {
    ok: true,
    format: "wav",
    fallback: true,
    reason,
    bytes: wav,
    originalBytes: wav.byteLength,
    outputBytes: wav.byteLength,
    contentType: "audio/wav",
    bitrateKbps,
    sampleRateHz,
  };
}

function failure(error: string, code: string, originalBytes: number): TranscodeResult {
  return { ok: false, error, code, originalBytes, outputBytes: null };
}

interface RunResult {
  stdout: Buffer;
  stderr: string;
  code: number | null;
}

function runChild(
  child: ChildProcess,
  input: Buffer | null,
  timeoutMs: number,
  maxOutputBytes: number,
): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      reject(new Error(`ffmpeg timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > maxOutputBytes) {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
        finishError(new Error("ffmpeg output exceeded byte limit"));
        return;
      }
      chunks.push(buf);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = `${stderr}${typeof chunk === "string" ? chunk : chunk.toString("utf8")}`.slice(-800);
    });
    child.on("error", (err) => finishError(err));
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(chunks, total), stderr, code });
    });
    if (input) {
      child.stdin?.on("error", () => { /* surfaced via close/error */ });
      child.stdin?.end(input);
    } else {
      child.stdin?.end();
    }
  });
}

/**
 * Optional low-bitrate Opus transcoding seam for streaming TTS over
 * 2G/relay links. Default behaviour is negotiated: WAV in, WAV out
 * unless the caller explicitly requests format "opus".
 */
export class RelayOpusTranscoder {
  private readonly spawnImpl: SpawnImpl;
  private readonly ffmpegPath: string;
  private readonly probeTimeoutMs: number;
  private probeCache: FfmpegProbeResult | null = null;

  constructor(opts: RelayOpusTranscoderOptions = {}) {
    this.spawnImpl = opts.spawnImpl ?? spawn;
    this.ffmpegPath = opts.ffmpegPath?.trim() || "ffmpeg";
    this.probeTimeoutMs = opts.probeTimeoutMs ?? 3_000;
  }

  async probeFfmpeg(): Promise<FfmpegProbeResult> {
    if (this.probeCache) return this.probeCache;
    let child: ChildProcess;
    try {
      child = this.spawnImpl(this.ffmpegPath, ["-version"], { stdio: ["pipe", "pipe", "pipe"] });
    } catch {
      this.probeCache = { available: false, reason: "ffmpeg_spawn_failed" };
      return this.probeCache;
    }
    try {
      const out = await runChild(child, null, this.probeTimeoutMs, 64 * 1024);
      this.probeCache = out.code === 0
        ? { available: true, reason: null }
        : { available: false, reason: `ffmpeg_exit_${out.code ?? "unknown"}` };
    } catch (err) {
      this.probeCache = {
        available: false,
        reason: err instanceof Error && err.message.includes("timed out") ? "ffmpeg_timeout" : "ffmpeg_not_available",
      };
    }
    return this.probeCache;
  }

  /** Test/integration seam: forget a cached probe result. */
  clearProbeCache(): void {
    this.probeCache = null;
  }

  async transcodeWav(wav: Buffer, rawOpts: TranscodeOptions = {}): Promise<TranscodeResult> {
    const parsed = TranscodeOptionsSchema.safeParse(rawOpts);
    if (!parsed.success) return failure("invalid transcode options", "invalid_options", wav.byteLength);
    const opts = parsed.data;
    const bitrateKbps = opts.bitrateKbps ?? DEFAULT_OPUS_BITRATE_KBPS;
    const sampleRateHz = opts.sampleRateHz ?? DEFAULT_OPUS_SAMPLE_RATE_HZ;
    const allowFallback = opts.allowFallback ?? true;
    const maxInputBytes = opts.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;

    if (!Buffer.isBuffer(wav) || wav.byteLength === 0) {
      return failure("input audio buffer is empty", "empty_input", 0);
    }
    if (wav.byteLength > maxInputBytes) {
      return failure("input audio exceeded byte limit", "input_too_large", wav.byteLength);
    }
    if (opts.format === "wav" || opts.format === undefined) {
      return fallbackWav(wav, opts.format === "wav" ? "wav_requested" : "opus_not_requested", bitrateKbps, sampleRateHz);
    }

    const handled = (reason: string): TranscodeResult =>
      allowFallback ? fallbackWav(wav, reason, bitrateKbps, sampleRateHz) : failure(reason, reason, wav.byteLength);

    const probe = await this.probeFfmpeg();
    if (!probe.available) return handled(probe.reason ?? "ffmpeg_not_available");

    const args = [
      "-hide_banner", "-loglevel", "error",
      "-i", "pipe:0",
      "-vn", "-ac", "1", "-ar", String(sampleRateHz),
      "-c:a", "libopus", "-b:a", `${bitrateKbps}k`,
      "-f", "ogg", "pipe:1",
    ];
    let child: ChildProcess;
    try {
      child = this.spawnImpl(this.ffmpegPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch {
      return handled("ffmpeg_spawn_failed");
    }
    let out: RunResult;
    try {
      out = await runChild(child, wav, opts.timeoutMs ?? DEFAULT_TRANSCODE_TIMEOUT_MS, opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ffmpeg_failed";
      return handled(msg.includes("timed out") ? "ffmpeg_timeout" : msg.includes("byte limit") ? "ffmpeg_output_too_large" : "ffmpeg_failed");
    }
    if (out.code !== 0 || out.stdout.byteLength === 0) return handled("ffmpeg_failed");
    return {
      ok: true,
      format: "opus",
      fallback: false,
      reason: null,
      bytes: out.stdout,
      originalBytes: wav.byteLength,
      outputBytes: out.stdout.byteLength,
      contentType: "audio/ogg",
      bitrateKbps,
      sampleRateHz,
    };
  }
}

export function createRelayOpusTranscoder(opts: RelayOpusTranscoderOptions = {}): RelayOpusTranscoder {
  return new RelayOpusTranscoder(opts);
}
