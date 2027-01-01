# Kokoro Default & Auto-Start on Launch — Blueprint

**Status:** Approved to execute
**Related:** `docs/local-kokoro-tts-blueprint.md`

## 1. Problem
Kokoro-82M (`kokoro-daemon`) is already installed locally, yet Noodlecup left it stopped until the user manually clicked **Start** in Settings → TTS. With `engine: "auto"`, every Speak click silently fell back to robotic browser `window.speechSynthesis`.

## 2. Design
1. **Auto-start Kokoro on server/app launch (`apps/server/src/app.ts`):**
   - Start `ttsService.start()` non-blockingly when creating `KokoroTtsService` (only when `installed && !ready`, never blocking server boot, never throwing when absent or unconfigured).
   - Controlled via `autoStartKokoro` option (defaults to `process.env.NOODLECUP_KOKORO_AUTOSTART !== "0" && !process.env.VITEST` so tests never spawn a real host daemon).
   - Existing `ttsService.shutdown()` on server close cleanly terminates the managed child process.
2. **Default engine stays Kokoro-first (`packages/mobile-core/src/tts.ts`, `apps/console/src/lib/ttsPlayer.ts`):**
   - `defaultTtsPrefs().engine` is `"auto"` (Kokoro whenever ready; browser speech only as fallback if Kokoro is unavailable/not installed).
   - Clarify status label in `TtsSettingsSection.tsx` (e.g. `Auto (Kokoro default → Browser fallback)`, badge `Starting` / `Ready` / `Offline` / `Not installed` + Refresh).
3. **Remove manual Start / Stop options:**
   - Remove `Start` and `Stop` buttons and `onStartKokoro` / `onStopKokoro` / `kokoroBusy` props from `TtsSettingsSection.tsx`, `GeneralSection.tsx`, and `TtsPlayer.tsx`.
   - Remove `start` / `stop` / `busy` lifecycle triggers from `useSpeechSynthesis.ts` (keep live status + polling while `starting === true` + manual refresh).
   - Remove `startTtsDaemon` / `stopTtsDaemon` from `apps/console/src/api.ts`.
   - Remove manual `POST /api/tts/start` and `POST /api/tts/stop` routes from `apps/server/src/runtime/tts-routes.ts` (keep `GET /api/tts/status`, `POST /api/tts/synthesize`, `DELETE /api/tts/synthesize`, and internal `KokoroTtsService.start()`/`stop()`/`shutdown()` for app lifecycle).
   - Update `apps/server/src/runtime/tts-routes.test.ts` accordingly and add a unit test verifying `autoStartKokoro: true` triggers `start()` cleanly on boot.

## 3. UI & Safety Invariants
- Strict 3-tone OKLCH zinc tokens, zero hardcoded hex colors, zero native `<select>`, zero `window.confirm`.
- Zero shell interpolation; existing `KokoroTtsService` spawns `kokoro-daemon` directly and terminates only its own child.
- After full verification gate, commit, push to `origin/main`, and repack `@noodlecup/desktop` (per user's standing preference).
