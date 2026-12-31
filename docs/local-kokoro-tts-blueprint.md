# Local Kokoro TTS & Linux Speech-Dispatcher Blueprint

> **Status:** Shipped — merged via `48af45d` (215/215 test files, 2,302/2,302 tests passed; desktop repacked)
> **Date:** 2026-12-31
> **Scope:** Desktop Linux Web Speech fix, loopback Kokoro-82M daemon server proxy (`tts-service.ts` + `tts-routes.ts`), console dual-engine playback (`auto` / `kokoro` / `browser`), dynamic voice UI, tests. Zero DB migrations, zero new npm dependencies, zero held-branch touches.

## 1. Problem & Root Cause (Verified Live)

1. **Linux Electron Web Speech is silent:** `apps/console/src/state/useSpeechSynthesis.ts` relies exclusively on `window.speechSynthesis`. On Linux Electron, Chromium disables the `speech-dispatcher` bridge unless `--enable-speech-dispatcher` is passed before `app.whenReady()`. `apps/desktop/src/main.ts` does not pass this switch.
2. **No local neural TTS engine wired:** The host already has `kokoro-daemon` (`~/.local/bin/kokoro-daemon`, configured via `~/.config/kokoro-tts/config.toml`) serving Kokoro-82M via ONNX Runtime on `http://127.0.0.1:8756`, but Noodlecup has no server proxy or console audio-playback engine to use it (on Desktop, Web, or Mobile).

## 2. Verified `kokoro-daemon` HTTP Contract

Verified directly against `/home/hameed/.local/bin/kokoro-daemon` (482 lines):

- `GET /health` → `200`:
  ```json
  { "status": "ok", "ready": true, "voices": ["..."], "default_voice": "af_bella", "streaming": true }
  ```
- `POST /synthesize` (max 64 KB JSON body):
  ```json
  { "text": "...", "voice": "af_bella", "speed": 1.0, "stream": false, "job_id": "..." }
  ```
  - **Important:** Always send `stream: false` (or omit `stream`). The daemon's `_stream_wav` writes **concatenated multi-RIFF WAV headers** (one WAV per sentence), which `HTMLAudioElement` cannot play seamlessly past the first chunk. Buffered `POST /synthesize` returns a single valid `audio/wav` buffer with `Content-Length`.
  - Because `useSpeechSynthesis.ts` already chunks replies into sentence/clause pieces via `splitSpeechChunks`, sending one chunk at a time gives fast time-to-first-audio plus clean pause, resume, seek, and cancel semantics.
- `DELETE /synthesize?job_id=<id>` → `{ "cancelled": true }` (cancels active streaming jobs; harmless best-effort companion to `AbortController` for buffered requests).

## 3. Architecture & File Ownership

| File | Action | Responsibility |
|---|---|---|
| `apps/desktop/src/main.ts` | Modify | On `process.platform === "linux"`, call `app.commandLine.appendSwitch("enable-speech-dispatcher")` before `app.whenReady()`. |
| `apps/server/src/runtime/tts-service.ts` | Create | `KokoroTtsService`: loopback-validated URL, health probe, optional lazy daemon lifecycle (spawn/stop only managed child), buffered `synthesize()` with `AbortSignal` & byte cap, best-effort `cancel(jobId)`. |
| `apps/server/src/runtime/tts-service.test.ts` | Create | Unit tests with mocked `fetch`, SSRF loopback validation, error/timeout handling, dynamic voice passthrough, managed-child safety. |
| `apps/server/src/runtime/tts-routes.ts` | Create | Fastify routes: `GET /api/tts/status`, `POST /api/tts/synthesize`, `DELETE /api/tts/synthesize`, `POST /api/tts/start`, `POST /api/tts/stop`. |
| `apps/server/src/runtime/tts-routes.test.ts` | Create | Route tests: Zod validation, honest offline/unconfigured responses, `audio/wav` binary passthrough, size limits, cancel route, start/stop loopback behavior. |
| `apps/server/src/app.ts` | Modify | Instantiate singleton `KokoroTtsService`, mount `registerTtsRoutes(app, ttsService)`, and call `await ttsService.shutdown().catch(() => {})` in both `close()` and `app.addHook("onClose", ...)`. |
| `apps/console/src/api.ts` | Modify | Add typed `TtsEngineStatus`, `ttsStatus()`, `synthesizeTts()`, `cancelTts()`, `startTtsDaemon()`, `stopTtsDaemon()` reusing `resolveApiUrl` and `getNativeAuthHeaders` so Mobile/Desktop/Web all work. |
| `apps/console/src/lib/ttsPlayer.ts` | Modify | Extend `TtsPrefs` (`version: 1`, backward-compatible) with `engine: "auto" \| "kokoro" \| "browser"` (default `"auto"`) and `kokoroVoice: string \| null` (default `null`). Add pure helper `resolveEffectiveTtsEngine(prefs, kokoroReady, browserSupported)`. |
| `apps/console/src/lib/ttsPlayer.test.ts` | Modify | Tests for backward-compatible parsing of old `version: 1` JSON, new fields validation/defaults, and `resolveEffectiveTtsEngine`. |
| `apps/console/src/state/useSpeechSynthesis.ts` | Modify | Add shared `useKokoroTtsStatus()` hook. Upgrade `useSpeechSynthesis()` with `HTMLAudioElement` chunk-by-chunk Kokoro playback, `AbortController` cancellation, `URL.revokeObjectURL` cleanup, live rate scaling (`audio.playbackRate = nextRate / chunkSynthRate`), `auto` fallback to Web Speech, `synthesizing` & `error` state. |
| `apps/console/src/components/TtsSettingsSection.tsx` | Modify | Add Engine selector (`ui/select.tsx`), dynamic Kokoro Voice selector populated solely from `kokoroStatus.voices` (zero hardcoded voices), honest status badge (`Ready` / `Starting` / `Offline` / `Not installed`), optional `Start` / `Stop` button (only when installed), and honest inline notice when browser fallback has 0 voices. |
| `apps/console/src/components/TtsPlayer.tsx` | Modify | Surface subtle synthesizing indicator and honest `speech.error` message (without breaking classic/compact layout); pass `kokoroStatus`, `onRefreshKokoro`, `onStartKokoro`, `onStopKokoro` to `TtsSettingsSection`. |
| `apps/console/src/components/settings/GeneralSection.tsx` | Modify | Wire `useKokoroTtsStatus()` into `<TtsSettingsSection />` so Settings → General and the player popover share one single source of truth. |
| `apps/console/src/components/Timeline.tsx` | Modify | Ensure speak button is enabled when **either** `speech.supported` (Web Speech OR Kokoro ready) is true — computed inside `useSpeechSynthesis`. |

**Explicitly untouched:** `packages/db/` (zero migrations, zero SQL), held branches (`mobile` `c2cf985`, `e4d1c47`), unrelated modules.

## 4. Detailed Design & Invariants

### 4.1 Security & SSRF Guard (`tts-service.ts`)
- Base URL: `process.env.NOODLECUP_KOKORO_URL?.trim() || "http://127.0.0.1:8756"`.
- Validate URL on construction:
  - Must parse with `new URL(...)` and protocol `http:` or `https:`.
  - Hostname must be loopback (`127.0.0.1`, `localhost`, `::1`, `[::1]`) unless `process.env.NOODLECUP_KOKORO_ALLOW_REMOTE === "1"`.
  - Reject invalid/non-loopback URLs gracefully (mark `installed: false, available: false, ready: false, error: "Invalid or non-loopback NOODLECUP_KOKORO_URL"` — never throw on server boot).
- Daemon binary discovery (for optional Start/Stop):
  - `process.env.NOODLECUP_KOKORO_BIN?.trim()` if set, else `join(homedir(), ".local", "bin", "kokoro-daemon")`.
  - Always `spawn(binaryPath, [], { stdio: ["ignore", "ignore", "pipe"] })` — **zero shell interpolation**, never `exec()`.
  - Track `managedChild: ChildProcess | null`. `stop()` and `shutdown()` kill **only** `managedChild` (SIGTERM, then SIGKILL after 3s timeout). Never kill an externally started daemon.
  - Record recent stderr snippet (bounded, e.g. last 400 chars) solely for honest error reporting if startup fails.

### 4.2 Server Status & Synthesis Contracts (`tts-routes.ts`)
- `GET /api/tts/status` → `200`:
  ```ts
  {
    engine: "kokoro";
    available: boolean;   // daemon reachable at configured URL
    ready: boolean;       // /health returned status=ok && ready=true
    installed: boolean;   // binary exists at configured/default path
    starting: boolean;    // managedChild spawned and still warming up
    managed: boolean;     // true only when spawned by this Noodlecup server
    url: string;
    voices: string[];     // strictly from /health, never hardcoded
    defaultVoice: string | null;
    error: string | null;
  }
  ```
- `POST /api/tts/synthesize`:
  - Zod body: `{ text: z.string().trim().min(1).max(4000), voice: z.string().trim().min(1).max(120).optional(), speed: z.number().finite().min(0.25).max(4).optional(), jobId: z.string().trim().min(1).max(120).optional() }`.
  - Calls `POST <url>/synthesize` with `{ text, voice, speed, stream: false, job_id }` and a 60s timeout + request-close `AbortController`.
  - Enforces a max response size of **25 MB** before buffering.
  - Returns `200` with `Content-Type: audio/wav`, `Cache-Control: no-store`, and raw WAV bytes.
  - If daemon is unreachable/offline: `503` `{ error: "Kokoro TTS daemon is not running", code: "kokoro_offline" }`.
  - If daemon returns error JSON: pass through honest error message with `502` (or `400` if upstream returned `400`).
- `DELETE /api/tts/synthesize?job_id=<id>`:
  - Best-effort calls upstream `DELETE /synthesize?job_id=...` (returns `200 { cancelled: true }`). Also aborts any in-flight `AbortController` registered locally for that `jobId`.
- `POST /api/tts/start`:
  - If already `ready`, returns current status (`200`).
  - If `!installed`, returns `404` `{ error: "kokoro-daemon is not installed on this host", status }`.
  - Starts `managedChild` (idempotent if already starting), waits briefly (e.g., up to 2s) or returns current status with `starting: true` immediately (model load takes a few seconds on first boot; console polls briefly while `starting === true`!).
- `POST /api/tts/stop`:
  - Stops `managedChild` if this server spawned it; returns `{ stopped: boolean, status }`. Never kills an external daemon.

### 4.3 Console Playback & Prefs (`ttsPlayer.ts` + `useSpeechSynthesis.ts`)
- `TtsPrefs` keeps `version: 1` and adds:
  - `engine: TtsEngine` (`"auto" | "kokoro" | "browser"`, default `"auto"`).
  - `kokoroVoice: string | null` (default `null`).
- `parseTtsPrefs` treats missing `engine` / `kokoroVoice` as defaults so existing users' saved preferences never reset.
- `resolveEffectiveTtsEngine(prefs, kokoroReady, browserSupported)`:
  - `"kokoro"` → `kokoroReady ? "kokoro" : "none"`
  - `"browser"` → `browserSupported ? "browser" : "none"`
  - `"auto"` → `kokoroReady ? "kokoro" : browserSupported ? "browser" : "none"`
- `supported` exposed by `useSpeechSynthesis`: `kokoroStatus.ready || browserSupported`.
- **Kokoro chunk playback:**
  1. `speak()` sets `activeKey`, `chunks`, `durationSec = estimateDurationSec(chunks, rate)`, `title`, `error = null`, `synthesizing = true`.
  2. `playKokoroChunk(index, gen)`:
     - Creates an `AbortController` stored in `abortRef` and unique `jobId`.
     - Calls `api.synthesizeTts({ text: chunk.text, voice: prefs.kokoroVoice ?? undefined, speed: rateRef.current, jobId, signal })`.
     - If aborted or `gen !== genRef.current`, discard cleanly and revoke URL if created.
     - Creates `blobUrl = URL.createObjectURL(blob)`, revokes any previous `blobUrl`, sets `audio.src = blobUrl`, `chunkSynthRateRef.current = synthSpeed`, `audio.playbackRate = 1`.
     - On `audio.onloadedmetadata`, updates elapsed/duration accuracy smoothly (optional chunk real duration tracked via `audio.currentTime`).
     - On `audio.onended`, advances to `index + 1` (or `finishSession()` when done).
     - On `audio.play()` rejection or HTTP failure:
       - If `prefs.engine === "auto"` and browser synthesis is available with `voices.length > 0`, gracefully fall back to browser Web Speech from the current chunk and set an honest non-blocking error notice? Better: fall back cleanly only on `kokoro_offline` / network failure and set `error` if neither engine works or if `engine === "kokoro"` was explicitly selected.
  3. **Pause / Resume:** `audio.pause()` / `audio.play()`.
  4. **Seek (`±15s`):** uses existing `chunkIndexForTime` math across chunks (cancelling in-flight fetch + revoking old blob URL).
  5. **Rate change mid-chunk:** updates `rateRef.current` + persists pref; for active Kokoro audio, sets `audio.playbackRate = Math.min(2, Math.max(0.5, safeRate / chunkSynthRateRef.current))` so playback never stutters; subsequent chunks synthesize at the new `safeRate`.
  6. **Stop / Unmount:** increments `genRef`, aborts `abortRef`, calls best-effort `api.cancelTts(jobId)`, pauses & clears `audio`, revokes `blobUrl`.

### 4.4 UI Tokens & Rules Compliance
- Zero hardcoded hex/rgb/hsl colors — use existing `--foreground`, `--muted-foreground`, `--surface-recessed`, `--border`, `--popover`, `--success`, `--warning`, `--destructive`, `--ring`, `--state-hover`.
- Zero native `<select>` — reuse `apps/console/src/components/ui/select.tsx`.
- Zero `window.confirm`.
- Zero hardcoded voice IDs — voice dropdown lists strictly `kokoroStatus.voices` returned from `/api/tts/status`.
- Reuse `TtsSettingsSection` across both `GeneralSection` and `TtsPlayer` popover; zero duplicate controls.

## 5. Verification Gate
1. Unit tests:
   - `apps/server/src/runtime/tts-service.test.ts`
   - `apps/server/src/runtime/tts-routes.test.ts`
   - `apps/console/src/lib/ttsPlayer.test.ts`
2. Full repo checks:
   - `pnpm -r build`
   - `pnpm -r typecheck`
   - `pnpm test`
3. Static audits:
   - Zero SQL outside `packages/db/`
   - Zero hex colors / native `<select>` in touched console files
   - Zero hardcoded voice names in production code
4. Desktop repack (after merging into `main`): `pnpm --filter @noodlecup/desktop run pack`.
