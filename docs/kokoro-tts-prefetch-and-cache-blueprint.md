# Kokoro TTS Lookahead Prefetch, Fast Opening Chunk & Audio Cache Blueprint

**Status:** Implemented  
**Scope:** `apps/console/**` only (server `tts-service.ts`, `tts-routes.ts`, and `kokoro-daemon` stay untouched).

## 1. Goal

Make local Kokoro TTS playback feel fast and gapless in `apps/console` by adding:

1. **Fast opening chunk (`chunk 0`)** using a smaller word budget (`KOKORO_FIRST_CHUNK_WORDS = 16`) so time-to-first-audio drops while chunk `1` synthesizes in the background.
2. **Bounded in-session `Blob` cache** (`TtsAudioCache`) storing raw `Blob` + `synthSpeed` + `bytes` (never long-lived `URL.createObjectURL` strings), supporting playback-rate-compatible reuse across `[0.5, 2.0]` and LRU eviction capped by chunk count and bytes.
3. **Single-slot lookahead prefetch (`KOKORO_PREFETCH_DEPTH = 1`)** triggered only after chunk `N` begins playing, reusing matching in-flight promises across chunk transitions and failing silently if chunk `N` is still playing.

Browser Web Speech synthesis behavior stays unchanged.

## 2. Server Concurrency Audit (Read-Only)

- `apps/server/src/runtime/tts-service.ts`: `activeJobs = new Map<string, AbortController>()` tracks each `jobId` independently, so concurrent requests with distinct `jobId`s do not collide or cancel one another.
- `apps/server/src/runtime/tts-routes.ts`: each `POST /api/tts/synthesize` creates a per-request `AbortController` bound to `reply.raw.on("close", ...)` (not `req.raw`). No server changes are required.

## 3. Architecture & File Plan

### 3.1 `apps/console/src/lib/ttsPlayer.ts` (Pure, React-free)

- Export `KOKORO_FIRST_CHUNK_WORDS = 16`.
- Export `SplitSpeechChunksOptions { firstChunkMaxWords?: number }`.
- Extend `splitSpeechChunks(text: string, options?: SplitSpeechChunksOptions): SpeechChunk[]`:
  - Default behavior (no options) is 100% unchanged.
  - When `firstChunkMaxWords` is a positive finite number, chunk `0` prefers a sentence boundary within that budget, falls back to a clause boundary within that budget, and finally falls back to a hard word split of the first sentence while keeping the remainder eligible for normal `MAX_CHUNK_WORDS = 42` chunking.
  - Cumulative `startSec` and `durationSec` are computed in a single pass over the resulting pieces so timer and `±15s` seek math remain exact.

### 3.2 `apps/console/src/lib/ttsPrefetch.ts` (New — Pure, React-free)

- Constants:
  - `KOKORO_PREFETCH_DEPTH = 1` (avoids queueing on single-worker daemons and prevents wasted synthesis on early Stop).
  - `MAX_CACHE_CHUNKS = 12`
  - `MAX_CACHE_BYTES = 12 * 1024 * 1024` (12 MB)
  - `MIN_PLAYBACK_RATE = 0.5`
  - `MAX_PLAYBACK_RATE = 2.0`
- Helpers:
  - `clampPlaybackRateRatio(targetRate, synthSpeed)`
  - `isPlaybackRateCompatible(targetRate, synthSpeed)`
  - `nextPrefetchChunkIndex(params)` — returns `currentIndex + KOKORO_PREFETCH_DEPTH` only when unpaused, in bounds, not already cached compatibly, and not already in flight compatibly.
- Class `TtsAudioCache`:
  - Keyed internally by `(chunkIndex, voice, synthSpeed)`.
  - `get(chunkIndex, voice, targetRate)` checks exact speed match first, then any entry for `(chunkIndex, voice)` where `targetRate / entry.synthSpeed` is within `[0.5, 2.0]`, refreshing LRU order on hit.
  - `set({ chunkIndex, voice, synthSpeed, blob })` ignores blobs larger than `maxBytes`, updates total bytes, and evicts oldest (LRU) entries until both `size <= maxChunks` and `totalBytes <= maxBytes`.
  - `clear()` resets entries and byte count.

### 3.3 `apps/console/src/state/useSpeechSynthesis.ts`

- Use `splitSpeechChunks(text, { firstChunkMaxWords: KOKORO_FIRST_CHUNK_WORDS })` when `targetEngine === "kokoro"`; keep `splitSpeechChunks(text)` for browser TTS.
- Maintain `cacheRef` (`TtsAudioCache`) and `prefetchRef` (`InFlightPrefetch | null`).
- Cache hit path: play cached `Blob` immediately with zero HTTP request and zero `synthesizing` spinner, then trigger lookahead prefetch for `index + 1` once playback starts.
- In-flight reuse path: when advancing to `N + 1` (or seeking directly to `N + 1`) while a compatible prefetch is still in flight, promote the in-flight promise to the active request instead of aborting and restarting it.
- Silent prefetch failure: if prefetching `N + 1` fails while `N` is still playing, clear `prefetchRef` without interrupting `N`.
- Cancellation hygiene: abort prefetch `AbortController` and call best-effort `api.cancelTts(prefetchJobId)` on `stop()`, new `speak()`, voice change, engine fallback, unmount, or seek to any chunk other than the in-flight prefetch target.
- Clear `cacheRef` on `finishSession()`, `stop()`, new `speak()`, and Kokoro voice change.
- Shared `attachAndPlayKokoroBlob` helper handles object URL creation/revocation, `playbackRate`, `onended`/`onerror`, playback start, and triggering lookahead prefetch (preventing duplication across cache/reuse/fetch paths).
- Stale generation guard (`genRef.current === gen && !signal.aborted`) on every async callback.

### 3.4 Unit Tests

- `apps/console/src/lib/ttsPlayer.test.ts`: `firstChunkMaxWords` (sentence boundary, clause fallback, word fallback without fragmenting remainder, short text single chunk, cumulative `startSec`/`durationSec` exactness, default behavior unchanged).
- `apps/console/src/lib/ttsPrefetch.test.ts`: cache hit/miss, playback-rate compatibility `[0.5, 2.0]`, voice mismatch miss, count cap eviction, byte cap eviction, `clear()`, and `nextPrefetchChunkIndex` decision helper.

## 4. Verification Results

1. `pnpm -r build`: exit 0
2. `pnpm -r typecheck`: exit 0
3. `pnpm vitest run apps/console`: 88 passed (88) test files, 1082 passed (1082) tests
4. Static grep audit on touched files: `CLEAN_AUDIT` (zero hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL, zero secrets)
5. Live Kokoro daemon speed benchmarking was not performed in this session.

---

## Addendum: Gapless Web Audio & Chunk Ramping

**Status:** Implemented  
**Scope:** `apps/console/**` and `docs/kokoro-tts-prefetch-and-cache-blueprint.md` only.

### A1. Verified Root Causes (Live Benchmarks on `127.0.0.1:8756`, `sr=24000`)

1. **Chunk-size cliff (`16w → 42w`):** A `16w` chunk `0` plays `6.22s` (and a short opener like `"Sure, here is the fix."` plays only `1.39s`), while a `42w` chunk `1` takes `7.86s` to synthesize (`RTF = 0.42–0.44` at both `1.0x` and `1.5x`). Chunk `0` finishes `1.6s–6.5s` before chunk `1` arrives, causing dead silence even with lookahead prefetch.
2. **Baked-in WAV silence:** Each chunk contains `27–57 ms` leading + `264–273 ms` trailing silence (`~300–330 ms` dead pause per boundary).
3. **`HTMLAudioElement` swap gap:** Swapping `audio.src = blobUrl` + decode + `play()` inside `onended` adds `~50–200 ms` per transition.

Because real `RTF ≈ 0.43 < 1.0`, eliminating the chunk-size cliff, trimming WAV silence, and scheduling directly on the Web Audio hardware clock delivers sample-accurate (`0 ms`) gapless transitions.

### A2. Architecture & File Plan

1. **`apps/console/src/lib/ttsPlayer.ts` (+ `.test.ts`):**
   - Export `KOKORO_CHUNK_RAMP = [16, 20, 30, 42] as const` (keep `KOKORO_FIRST_CHUNK_WORDS = 16`).
   - Add optional `chunkMaxWordsSchedule?: readonly number[]` to `SplitSpeechChunksOptions` while preserving `firstChunkMaxWords` and no-options default behavior.
   - Pack greedily up to each scheduled chunk's word cap so short opening sentences merge naturally with following sentences up to `16w`, preferring sentence boundaries → clause boundaries → word boundaries.
   - Preserve exact cumulative `startSec` and `durationSec` timing math.

2. **`apps/console/src/lib/ttsAudio.ts` (New — Pure, React-free, Node-testable, + `.test.ts`):**
   - `findTrimBounds(samples, sampleRate, opts?)`: default `threshold = 0.01` (~`-40 dBFS`), `leadPadMs = 20`, `tailPadMs = 60`; handles empty and all-silent buffers safely (never returns `endSample <= startSample` for non-empty input).
   - `findMultiChannelTrimBounds(channels, sampleRate, opts?)`: earliest active sample to latest active sample across all channels using a shared `findActiveSampleRange` helper; returns `{ startSec, durationSec }` safe for `AudioBufferSourceNode.start(when, offset, duration)`.
   - `computeNextScheduledStart(nowSec, scheduledEndSec, minLeadSec?)`: returns `Math.max(scheduledEndSec, nowSec + minLeadSec)` for exact 0 ms seams and safe late-arrival lead clamping (`DEFAULT_SCHEDULE_LEAD_SEC = 0.01`).

3. **`apps/console/src/state/useSpeechSynthesis.ts`:**
   - Use `splitSpeechChunks(text, { chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP })` for Kokoro playback.
   - Maintain a single lazy `AudioContext` (reused across readings, suspended on `pause()`, resumed on `resume()`, closed on unmount), `activeNodesRef` tracking scheduled `AudioBufferSourceNode`s with exact rate-segment timing, and `scheduledEndCtxSecRef`.
   - Pipeline: fetch/cache chunk `N` → `decodeAudioData` → `findMultiChannelTrimBounds` → `source.start(when, startSec, durationSec)` → immediately trigger single-slot prefetch (`KOKORO_PREFETCH_DEPTH = 1`) for `N + 1` → when `N + 1` finishes fetching and decoding while `N` is still playing, schedule `source_{N+1}` directly at `scheduledEndCtxSec` without waiting for `onended`, and trigger prefetch for `N + 2` only once `N + 1` actually starts playing.
   - `setRate(nextRate)` / live prefs rate sync: update `playbackRate.value` on the playing node (preserving exact buffer offset math) and stop + reschedule not-yet-started future nodes seamlessly.
   - Clean teardown on `stop()`, new `speak()`, `seekBy()`, voice change, fallback, and unmount: stop/disconnect all scheduled nodes, abort active & prefetch fetches + best-effort `api.cancelTts(jobId)`, reset `scheduledEndCtxSec = 0`, clear cache on session end/voice change, bump `genRef`.
   - Seamless fallback to `HTMLAudioElement` if `AudioContext` is unavailable or `decodeAudioData` rejects; preserve `engine === "auto"` fallback to browser Web Speech when Kokoro goes offline.
   - Web Audio path creates zero `URL.createObjectURL` strings.

4. **Unit Tests:**
   - `apps/console/src/lib/ttsPlayer.test.ts`: `KOKORO_CHUNK_RAMP`, greedy opener merging up to `16w`, ramp progression, sentence/clause/word preference, exact cumulative timing, backwards-compatible defaults.
   - `apps/console/src/lib/ttsAudio.test.ts`: `findTrimBounds`, `findMultiChannelTrimBounds` (including mixed silent/active stereo channels), and `computeNextScheduledStart`.

### A3. Verification Results

1. `pnpm -r build`: exit 0
2. `pnpm -r typecheck`: exit 0
3. `pnpm vitest run apps/console`: 89 passed (89) test files, 1103 passed (1103) tests
4. Static grep audit on touched files: zero hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL, zero secrets.
5. Manual ear / live-app Kokoro playback verification will be done after repack.
