/**
 * Pure Kokoro TTS audio Blob cache and lookahead prefetch helpers.
 *
 * Zero React imports. Stores raw `Blob` objects (never long-lived
 * `URL.createObjectURL` strings) so object URLs are created strictly during
 * active playback and revoked immediately afterward.
 */

/**
 * Single-slot lookahead prefetch depth. Keeping depth at 1 avoids queueing
 * multiple synthesis jobs on single-worker local daemons and prevents wasted
 * compute when playback is stopped early.
 */
export const KOKORO_PREFETCH_DEPTH = 1;
/** Maximum number of synthesized audio chunks kept in the session cache. */
export const MAX_CACHE_CHUNKS = 12;
/** Maximum total bytes kept in the session cache (12 MB). */
export const MAX_CACHE_BYTES = 12 * 1024 * 1024;
/** Minimum HTMLAudioElement playbackRate ratio supported for cached reuse. */
export const MIN_PLAYBACK_RATE = 0.5;
/** Maximum HTMLAudioElement playbackRate ratio supported for cached reuse. */
export const MAX_PLAYBACK_RATE = 2.0;

export interface TtsAudioCacheEntry {
  chunkIndex: number;
  voice: string | null;
  synthSpeed: number;
  blob: Blob;
  bytes: number;
}

export interface TtsAudioCacheOptions {
  maxChunks?: number;
  maxBytes?: number;
}

export interface NextPrefetchParams {
  currentIndex: number;
  totalChunks: number;
  paused: boolean;
  voice: string | null;
  rate: number;
  cache: TtsAudioCache;
  inFlightIndex: number | null;
  inFlightVoice: string | null;
  inFlightSynthSpeed: number | null;
}

function makeCacheKey(chunkIndex: number, voice: string | null, synthSpeed: number): string {
  return `${chunkIndex}\0${voice ?? ""}\0${synthSpeed}`;
}

/** Clamp `targetRate / synthSpeed` to the browser playbackRate window `[0.5, 2.0]`. */
export function clampPlaybackRateRatio(targetRate: number, synthSpeed: number): number {
  const safeTarget = Number.isFinite(targetRate) && targetRate > 0 ? targetRate : 1;
  const safeSynth = Number.isFinite(synthSpeed) && synthSpeed > 0 ? synthSpeed : 1;
  return Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, safeTarget / safeSynth));
}

/** True when `targetRate / synthSpeed` lies within `[0.5, 2.0]` (safe to reuse cached audio). */
export function isPlaybackRateCompatible(targetRate: number, synthSpeed: number): boolean {
  if (!Number.isFinite(targetRate) || targetRate <= 0) return false;
  if (!Number.isFinite(synthSpeed) || synthSpeed <= 0) return false;
  const ratio = targetRate / synthSpeed;
  return ratio >= MIN_PLAYBACK_RATE && ratio <= MAX_PLAYBACK_RATE;
}

/**
 * Bounded, in-session LRU cache storing raw synthesized Kokoro audio `Blob`s.
 * Evicts least-recently-used entries whenever chunk count or total byte size
 * exceeds the configured caps.
 */
export class TtsAudioCache {
  private readonly maxChunks: number;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, TtsAudioCacheEntry>();
  private bytesTotal = 0;

  constructor(options: TtsAudioCacheOptions = {}) {
    this.maxChunks =
      options.maxChunks !== undefined && Number.isFinite(options.maxChunks) && options.maxChunks >= 0
        ? Math.floor(options.maxChunks)
        : MAX_CACHE_CHUNKS;
    this.maxBytes =
      options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes >= 0
        ? Math.floor(options.maxBytes)
        : MAX_CACHE_BYTES;
  }

  get size(): number {
    return this.entries.size;
  }

  get totalBytes(): number {
    return this.bytesTotal;
  }

  /**
   * Look up a cached audio chunk for `(chunkIndex, voice)` that is playback-rate
   * compatible with `targetRate` (`targetRate / synthSpeed` in `[0.5, 2.0]`).
   * Exact speed matches are preferred. Refreshes LRU order on hit.
   */
  get(chunkIndex: number, voice: string | null, targetRate: number): TtsAudioCacheEntry | null {
    const exactKey = makeCacheKey(chunkIndex, voice, targetRate);
    const exact = this.entries.get(exactKey);
    if (exact && isPlaybackRateCompatible(targetRate, exact.synthSpeed)) {
      this.touch(exactKey, exact);
      return exact;
    }

    let bestKey: string | null = null;
    let bestEntry: TtsAudioCacheEntry | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.entries) {
      if (entry.chunkIndex !== chunkIndex || entry.voice !== voice) continue;
      if (!isPlaybackRateCompatible(targetRate, entry.synthSpeed)) continue;
      const distance = Math.abs(Math.log(targetRate / entry.synthSpeed));
      if (distance <= bestDistance) {
        bestDistance = distance;
        bestKey = key;
        bestEntry = entry;
      }
    }

    if (bestKey && bestEntry) {
      this.touch(bestKey, bestEntry);
      return bestEntry;
    }
    return null;
  }

  /** Store a synthesized `Blob`, evicting LRU entries as needed to stay within bounds. */
  set(input: { chunkIndex: number; voice: string | null; synthSpeed: number; blob: Blob }): void {
    const bytes = input.blob.size;
    if (this.maxChunks <= 0 || this.maxBytes <= 0 || bytes > this.maxBytes) return;

    const key = makeCacheKey(input.chunkIndex, input.voice, input.synthSpeed);
    const existing = this.entries.get(key);
    if (existing) {
      this.bytesTotal -= existing.bytes;
      this.entries.delete(key);
    }

    this.entries.set(key, {
      chunkIndex: input.chunkIndex,
      voice: input.voice,
      synthSpeed: input.synthSpeed,
      blob: input.blob,
      bytes,
    });
    this.bytesTotal += bytes;
    this.evictIfNeeded();
  }

  clear(): void {
    this.entries.clear();
    this.bytesTotal = 0;
  }

  private touch(key: string, entry: TtsAudioCacheEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxChunks || this.bytesTotal > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) this.bytesTotal = Math.max(0, this.bytesTotal - oldest.bytes);
    }
  }
}

/**
 * Decide which chunk index should be prefetched next, or `null` when
 * prefetching should be skipped (paused, end of text, already cached, or
 * already in flight with a compatible voice and playback rate).
 */
export function nextPrefetchChunkIndex(params: NextPrefetchParams): number | null {
  if (params.paused) return null;
  const candidate = params.currentIndex + KOKORO_PREFETCH_DEPTH;
  if (candidate < 0 || candidate >= params.totalChunks) return null;
  if (params.cache.get(candidate, params.voice, params.rate) !== null) return null;
  if (
    params.inFlightIndex === candidate &&
    params.inFlightVoice === params.voice &&
    params.inFlightSynthSpeed !== null &&
    isPlaybackRateCompatible(params.rate, params.inFlightSynthSpeed)
  ) {
    return null;
  }
  return candidate;
}
