/**
 * Pure silence-trimming and Web Audio scheduling helpers for gapless TTS.
 *
 * Zero React imports and zero browser globals required so every helper is
 * directly testable in Node.
 */

/** Default amplitude threshold (~-40 dBFS) distinguishing speech from silence. */
export const DEFAULT_TRIM_THRESHOLD = 0.01;
/** Default leading breathing-room padding kept before the first active sample. */
export const DEFAULT_LEAD_PAD_MS = 20;
/** Default trailing breathing-room padding kept after the last active sample. */
export const DEFAULT_TAIL_PAD_MS = 60;
/** Default minimum lead time (seconds) when scheduling a fresh/late chunk on the Web Audio clock. */
export const DEFAULT_SCHEDULE_LEAD_SEC = 0.01;

export interface TrimBoundsOptions {
  threshold?: number;
  leadPadMs?: number;
  tailPadMs?: number;
}

export interface SampleTrimBounds {
  startSample: number;
  endSample: number;
}

export interface TimeTrimBounds {
  startSec: number;
  durationSec: number;
}

function normalizeOptions(opts?: TrimBoundsOptions): {
  threshold: number;
  leadPadMs: number;
  tailPadMs: number;
} {
  const threshold =
    typeof opts?.threshold === "number" && Number.isFinite(opts.threshold) && opts.threshold >= 0
      ? opts.threshold
      : DEFAULT_TRIM_THRESHOLD;
  const leadPadMs =
    typeof opts?.leadPadMs === "number" && Number.isFinite(opts.leadPadMs) && opts.leadPadMs >= 0
      ? opts.leadPadMs
      : DEFAULT_LEAD_PAD_MS;
  const tailPadMs =
    typeof opts?.tailPadMs === "number" && Number.isFinite(opts.tailPadMs) && opts.tailPadMs >= 0
      ? opts.tailPadMs
      : DEFAULT_TAIL_PAD_MS;
  return { threshold, leadPadMs, tailPadMs };
}

function findActiveSampleRange(
  samples: Float32Array,
  threshold: number,
): { first: number; last: number } | null {
  let first = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]!) >= threshold) {
      first = i;
      break;
    }
  }
  if (first === -1) return null;

  let last = first;
  for (let i = samples.length - 1; i > first; i -= 1) {
    if (Math.abs(samples[i]!) >= threshold) {
      last = i;
      break;
    }
  }
  return { first, last };
}

function applyPadding(
  firstActive: number,
  lastActive: number,
  totalLength: number,
  sampleRate: number,
  leadPadMs: number,
  tailPadMs: number,
): SampleTrimBounds {
  const safeSampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0;
  const leadPadSamples = Math.round((leadPadMs / 1000) * safeSampleRate);
  const tailPadSamples = Math.round((tailPadMs / 1000) * safeSampleRate);
  const startSample = Math.max(0, firstActive - leadPadSamples);
  const endSample = Math.min(totalLength, Math.max(startSample + 1, lastActive + 1 + tailPadSamples));
  return { startSample, endSample };
}

/**
 * Find sample bounds `[startSample, endSample)` for a single PCM channel,
 * stripping leading/trailing silence beyond the configured threshold while
 * keeping small breathing-room pads.
 *
 * Safe for empty buffers (`{ 0, 0 }`) and all-silent buffers (preserves the
 * full buffer so `endSample > startSample` always holds for non-empty input).
 */
export function findTrimBounds(
  samples: Float32Array,
  sampleRate: number,
  opts?: TrimBoundsOptions,
): SampleTrimBounds {
  if (samples.length === 0) return { startSample: 0, endSample: 0 };
  const { threshold, leadPadMs, tailPadMs } = normalizeOptions(opts);
  const active = findActiveSampleRange(samples, threshold);
  if (!active) return { startSample: 0, endSample: samples.length };
  return applyPadding(active.first, active.last, samples.length, sampleRate, leadPadMs, tailPadMs);
}

/**
 * Find combined time bounds `{ startSec, durationSec }` across one or more
 * PCM channels, safe to pass directly to
 * `AudioBufferSourceNode.start(when, offset, duration)`.
 */
export function findMultiChannelTrimBounds(
  channels: readonly Float32Array[],
  sampleRate: number,
  opts?: TrimBoundsOptions,
): TimeTrimBounds {
  if (channels.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { startSec: 0, durationSec: 0 };
  }
  let maxLength = 0;
  for (const ch of channels) {
    if (ch.length > maxLength) maxLength = ch.length;
  }
  if (maxLength === 0) return { startSec: 0, durationSec: 0 };

  const { threshold, leadPadMs, tailPadMs } = normalizeOptions(opts);
  let earliest = Number.POSITIVE_INFINITY;
  let latest = -1;
  for (const ch of channels) {
    const active = findActiveSampleRange(ch, threshold);
    if (!active) continue;
    if (active.first < earliest) earliest = active.first;
    if (active.last > latest) latest = active.last;
  }

  if (latest === -1) {
    return { startSec: 0, durationSec: maxLength / sampleRate };
  }

  const bounds = applyPadding(earliest, latest, maxLength, sampleRate, leadPadMs, tailPadMs);
  return {
    startSec: bounds.startSample / sampleRate,
    durationSec: (bounds.endSample - bounds.startSample) / sampleRate,
  };
}

/**
 * Compute the hardware-clock start time for the next scheduled chunk.
 * Returns `scheduledEndSec` for a seamless 0 ms seam when scheduling ahead of
 * playback, or `nowSec + minLeadSec` when starting fresh / catching up late so
 * audio is never scheduled in the past.
 */
export function computeNextScheduledStart(
  nowSec: number,
  scheduledEndSec: number,
  minLeadSec = DEFAULT_SCHEDULE_LEAD_SEC,
): number {
  const safeNow = Number.isFinite(nowSec) ? Math.max(0, nowSec) : 0;
  const safeEnd = Number.isFinite(scheduledEndSec) ? Math.max(0, scheduledEndSec) : 0;
  const safeLead = Number.isFinite(minLeadSec) && minLeadSec >= 0 ? minLeadSec : 0;
  return Math.max(safeEnd, safeNow + safeLead);
}
