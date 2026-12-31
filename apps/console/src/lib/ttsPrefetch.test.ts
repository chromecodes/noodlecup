import { describe, expect, it } from "vitest";
import {
  KOKORO_PREFETCH_DEPTH,
  MAX_CACHE_BYTES,
  MAX_CACHE_CHUNKS,
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  TtsAudioCache,
  clampPlaybackRateRatio,
  isPlaybackRateCompatible,
  nextPrefetchChunkIndex,
} from "./ttsPrefetch.js";

function makeBlob(byteLength: number): Blob {
  return new Blob([new Uint8Array(byteLength)], { type: "audio/wav" });
}

describe("ttsPrefetch constants & playback rate helpers", () => {
  it("exports documented prefetch depth and cache caps", () => {
    expect(KOKORO_PREFETCH_DEPTH).toBe(1);
    expect(MAX_CACHE_CHUNKS).toBe(12);
    expect(MAX_CACHE_BYTES).toBe(12 * 1024 * 1024);
    expect(MIN_PLAYBACK_RATE).toBe(0.5);
    expect(MAX_PLAYBACK_RATE).toBe(2.0);
  });

  it("checks playback rate compatibility inside [0.5, 2.0]", () => {
    expect(isPlaybackRateCompatible(1, 1)).toBe(true);
    expect(isPlaybackRateCompatible(2, 1)).toBe(true);
    expect(isPlaybackRateCompatible(0.5, 1)).toBe(true);
    expect(isPlaybackRateCompatible(1.5, 1.25)).toBe(true);
    expect(isPlaybackRateCompatible(2.1, 1)).toBe(false);
    expect(isPlaybackRateCompatible(0.49, 1)).toBe(false);
    expect(isPlaybackRateCompatible(0, 1)).toBe(false);
    expect(isPlaybackRateCompatible(1, Number.NaN)).toBe(false);
  });

  it("clamps playback rate ratio to [0.5, 2.0]", () => {
    expect(clampPlaybackRateRatio(1.5, 1)).toBe(1.5);
    expect(clampPlaybackRateRatio(4, 1)).toBe(2.0);
    expect(clampPlaybackRateRatio(0.1, 1)).toBe(0.5);
    expect(clampPlaybackRateRatio(Number.NaN, 1)).toBe(1);
  });
});

describe("TtsAudioCache", () => {
  it("returns cached entry on exact hit and compatible playback rate", () => {
    const cache = new TtsAudioCache();
    const blob = makeBlob(64);
    cache.set({ chunkIndex: 0, voice: "af_heart", synthSpeed: 1, blob });

    const exact = cache.get(0, "af_heart", 1);
    expect(exact?.blob).toBe(blob);
    expect(exact?.synthSpeed).toBe(1);
    expect(exact?.bytes).toBe(64);

    // 1.5 / 1.0 = 1.5 (within [0.5, 2.0]) -> cache hit
    expect(cache.get(0, "af_heart", 1.5)?.blob).toBe(blob);
    // 2.0 / 1.0 = 2.0 (inclusive boundary) -> cache hit
    expect(cache.get(0, "af_heart", 2.0)?.blob).toBe(blob);
    // 0.5 / 1.0 = 0.5 (inclusive boundary) -> cache hit
    expect(cache.get(0, "af_heart", 0.5)?.blob).toBe(blob);
    // 2.5 / 1.0 = 2.5 (outside [0.5, 2.0]) -> cache miss
    expect(cache.get(0, "af_heart", 2.5)).toBeNull();
  });

  it("misses on voice mismatch or different chunk index", () => {
    const cache = new TtsAudioCache();
    cache.set({ chunkIndex: 1, voice: "voice_a", synthSpeed: 1, blob: makeBlob(32) });

    expect(cache.get(1, "voice_b", 1)).toBeNull();
    expect(cache.get(1, null, 1)).toBeNull();
    expect(cache.get(2, "voice_a", 1)).toBeNull();
  });

  it("prefers exact synthSpeed match when multiple entries exist for a chunk", () => {
    const cache = new TtsAudioCache();
    const blob1x = makeBlob(16);
    const blob15x = makeBlob(24);
    cache.set({ chunkIndex: 0, voice: "v", synthSpeed: 1, blob: blob1x });
    cache.set({ chunkIndex: 0, voice: "v", synthSpeed: 1.5, blob: blob15x });

    expect(cache.get(0, "v", 1.5)?.blob).toBe(blob15x);
    expect(cache.get(0, "v", 1)?.blob).toBe(blob1x);
  });

  it("evicts least-recently-used entries when chunk count cap is exceeded", () => {
    const cache = new TtsAudioCache({ maxChunks: 2, maxBytes: 1024 });
    cache.set({ chunkIndex: 0, voice: "v", synthSpeed: 1, blob: makeBlob(10) });
    cache.set({ chunkIndex: 1, voice: "v", synthSpeed: 1, blob: makeBlob(10) });

    // Touch chunk 0 so chunk 1 becomes LRU.
    expect(cache.get(0, "v", 1)).not.toBeNull();

    cache.set({ chunkIndex: 2, voice: "v", synthSpeed: 1, blob: makeBlob(10) });
    expect(cache.size).toBe(2);
    expect(cache.get(0, "v", 1)).not.toBeNull();
    expect(cache.get(1, "v", 1)).toBeNull();
    expect(cache.get(2, "v", 1)).not.toBeNull();
  });

  it("evicts oldest entries when byte cap is exceeded and skips oversized single blobs", () => {
    const cache = new TtsAudioCache({ maxChunks: 10, maxBytes: 100 });
    cache.set({ chunkIndex: 0, voice: "v", synthSpeed: 1, blob: makeBlob(60) });
    cache.set({ chunkIndex: 1, voice: "v", synthSpeed: 1, blob: makeBlob(60) });

    expect(cache.size).toBe(1);
    expect(cache.totalBytes).toBe(60);
    expect(cache.get(0, "v", 1)).toBeNull();
    expect(cache.get(1, "v", 1)).not.toBeNull();

    // Oversized blob (> maxBytes) should not be cached or wipe existing entries.
    cache.set({ chunkIndex: 2, voice: "v", synthSpeed: 1, blob: makeBlob(150) });
    expect(cache.size).toBe(1);
    expect(cache.get(1, "v", 1)).not.toBeNull();
  });

  it("clears all entries and resets byte accounting", () => {
    const cache = new TtsAudioCache();
    cache.set({ chunkIndex: 0, voice: "v", synthSpeed: 1, blob: makeBlob(40) });
    cache.set({ chunkIndex: 1, voice: "v", synthSpeed: 1, blob: makeBlob(80) });
    expect(cache.size).toBe(2);
    expect(cache.totalBytes).toBe(120);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.totalBytes).toBe(0);
    expect(cache.get(0, "v", 1)).toBeNull();
  });
});

describe("nextPrefetchChunkIndex", () => {
  it("returns currentIndex + 1 when unpaused, in bounds, uncached, and not in flight", () => {
    const cache = new TtsAudioCache();
    expect(
      nextPrefetchChunkIndex({
        currentIndex: 0,
        totalChunks: 3,
        paused: false,
        voice: "v",
        rate: 1,
        cache,
        inFlightIndex: null,
        inFlightVoice: null,
        inFlightSynthSpeed: null,
      }),
    ).toBe(1);
  });

  it("returns null when paused or at the final chunk", () => {
    const cache = new TtsAudioCache();
    expect(
      nextPrefetchChunkIndex({
        currentIndex: 0,
        totalChunks: 3,
        paused: true,
        voice: "v",
        rate: 1,
        cache,
        inFlightIndex: null,
        inFlightVoice: null,
        inFlightSynthSpeed: null,
      }),
    ).toBeNull();
    expect(
      nextPrefetchChunkIndex({
        currentIndex: 2,
        totalChunks: 3,
        paused: false,
        voice: "v",
        rate: 1,
        cache,
        inFlightIndex: null,
        inFlightVoice: null,
        inFlightSynthSpeed: null,
      }),
    ).toBeNull();
  });

  it("returns null when the next chunk is already cached compatibly", () => {
    const cache = new TtsAudioCache();
    cache.set({ chunkIndex: 1, voice: "v", synthSpeed: 1, blob: makeBlob(32) });

    expect(
      nextPrefetchChunkIndex({
        currentIndex: 0,
        totalChunks: 3,
        paused: false,
        voice: "v",
        rate: 1.5,
        cache,
        inFlightIndex: null,
        inFlightVoice: null,
        inFlightSynthSpeed: null,
      }),
    ).toBeNull();

    // Voice mismatch means not cached for the active voice -> prefetch allowed.
    expect(
      nextPrefetchChunkIndex({
        currentIndex: 0,
        totalChunks: 3,
        paused: false,
        voice: "other",
        rate: 1,
        cache,
        inFlightIndex: null,
        inFlightVoice: null,
        inFlightSynthSpeed: null,
      }),
    ).toBe(1);
  });

  it("returns null when the next chunk is already in flight compatibly", () => {
    const cache = new TtsAudioCache();
    expect(
      nextPrefetchChunkIndex({
        currentIndex: 0,
        totalChunks: 3,
        paused: false,
        voice: "v",
        rate: 1.5,
        cache,
        inFlightIndex: 1,
        inFlightVoice: "v",
        inFlightSynthSpeed: 1,
      }),
    ).toBeNull();

    // Different voice in flight -> still needs prefetch for current voice.
    expect(
      nextPrefetchChunkIndex({
        currentIndex: 0,
        totalChunks: 3,
        paused: false,
        voice: "v2",
        rate: 1,
        cache,
        inFlightIndex: 1,
        inFlightVoice: "v",
        inFlightSynthSpeed: 1,
      }),
    ).toBe(1);
  });
});
