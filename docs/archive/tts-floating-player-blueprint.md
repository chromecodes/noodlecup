# Floating Text-to-Speech Player & Settings Blueprint

## Goal
Upgrade Noodlecup's basic play/stop Web Speech Synthesis hook into a **classic floating audio player** with a **compact variant**, real **`±15s` seeking**, live **timer**, **playback speed**, **voice selection**, **auto-start**, and **screen position** settings — all reusable, prop-driven, and strict 3-tone zinc themed.

## Strict Project Rules
- **Zero duplication & pure helpers:** extract chunking/seek/time/prefs logic into `apps/console/src/lib/ttsPlayer.ts` (+ unit tests).
- **Zero hardcoded hex colors:** strict 3-tone zinc OKLCH tokens (`950`/`900`/`850`).
- **Zero overlap with parallel agents:** Do **NOT** edit `App.tsx`, `Sidebar.tsx`, `ActivityRail.tsx`, `RightPanel.tsx`, `WorkspaceTopBar.tsx`, `docs/agent-history/*`, or any backend/domain/db files!

## 1. Pure Player Logic & Preferences (`apps/console/src/lib/ttsPlayer.ts` + `ttsPlayer.test.ts`)
Zero React imports:
- `TtsUiMode = "classic" | "compact"`
- `TtsPosition = "bottom-center" | "bottom-right" | "bottom-left" | "top-right"`
- `TTS_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const`
- `TtsPrefs`:
  ```ts
  export interface TtsPrefs {
    version: 1;
    autoStart: boolean;       // default false
    voiceUri: string | null;  // default null (system default)
    defaultRate: number;      // default 1
    position: TtsPosition;    // default "bottom-center"
    uiMode: TtsUiMode;        // default "classic"
  }
  ```
- Safe `localStorage` helpers (`noodlecup:tts-prefs`):
  - `readTtsPrefs()`, `writeTtsPrefs(next)` (validates schema, falls back to defaults, dispatches `window` `CustomEvent("noodlecup:tts-prefs-changed")` so settings changes apply immediately to any mounted player without prop drilling!).
- Sentence chunking & seeking math (honest ~150 wpm base rate adjusted by `rate`):
  - `splitSpeechChunks(text: string): SpeechChunk[]` — splits cleaned speech text into natural sentence/clause chunks `{ index, text, startSec, durationSec }` at base rate `1x`.
  - `estimateDurationSec(chunks: SpeechChunk[], rate: number): number` — total estimated seconds at `rate`.
  - `chunkIndexForTime(chunks: SpeechChunk[], targetSecBase: number): number` — finds chunk containing the target timestamp (clamped to `[0, chunks.length - 1]`).
  - `formatPlayerTime(sec: number): string` — formats `0:00`, `1:23`, `1:02:05`.

Unit tests in `ttsPlayer.test.ts` covering prefs round-trip/malformed fallback, chunking, duration scaling with speed, `±15s` seek targeting & clamping, and time formatting.

## 2. Upgraded Hook (`apps/console/src/state/useSpeechSynthesis.ts`)
Keep existing `supported`, `activeKey`, `speaking`, `speak`, `stop`, `toggle` backward-compatible, and add:
- `paused: boolean`
- `rate: number`
- `elapsedSec: number`
- `durationSec: number`
- `title: string | null`
- `voices: SpeechSynthesisVoice[]` (loaded cleanly including `voiceschanged` listener)
- `prefs: TtsPrefs` (synced live via `noodlecup:tts-prefs-changed`!)
- `pause()`, `resume()`, `togglePause()`, `seekBy(deltaSec: number)`, `setRate(nextRate: number)`, `updatePrefs(patch: Partial<TtsPrefs>)`
- Chunk-by-chunk playback via `SpeechSynthesisUtterance`:
  - Uses selected `voiceUri` (falls back gracefully if voice missing) and `rate`.
  - Advances `chunkIndexRef` on `onend`, updates `elapsedSec` every `250ms` while playing (paused timer stops ticking).
  - `seekBy(-15)` / `seekBy(+15)` cancels current utterance, computes target base time, jumps to `chunkIndexForTime(...)`, updates `elapsedSec`, and resumes seamlessly!
  - Cancels speech cleanly on unmount.

## 3. Floating TTS Player (`apps/console/src/components/TtsPlayer.tsx`)
Fixed-position floating bar (`z-40`, `bg-[var(--popover)]`, `border border-[var(--border)]`, `shadow-xl`, subtle rounded-2xl pill) positioned via `prefs.position` (`bottom-center`, `bottom-right`, `bottom-left`, `top-right`).

- **Classic UI (`prefs.uiMode === "classic"`):** exact left → right layout:
  `[ Pause / Play ] | Thread name (truncated, max-w-[160px]) | 15s back | timer (0:12 / ~1:45) | 15s forward | playspeed (cycle/popover 0.75x–2x) | Settings (gear popover with all 5 TTS settings!) | Close (×)`
- **Compact UI (`prefs.uiMode === "compact"`):** exact left → right layout:
  `[ Pause / Play ] | 15s back | 15s forward | Close (×)`
- Icons from `lucide-react`: `Play`, `Pause`, `RotateCcw` (`-15s`), `RotateCw` (`+15s`), `Settings2`, `X`.
- Keyboard/a11y: every icon button has `aria-label` + tooltip, `role="region" aria-label="Text-to-speech player"`.

## 4. Reusable Settings Section (`apps/console/src/components/TtsSettingsSection.tsx`)
Standalone prop-driven card/panel used in **both**:
1. The floating player's inline **Settings gear popover** (compact view).
2. **`apps/console/src/components/ProvidersView.tsx`** (Settings page — full card under the profiles list titled `"Text-to-Speech"`!).

All 5 settings:
1. **Auto-start** — toggle switch (automatically read newly completed assistant replies aloud).
2. **Voice selection** — `<Select>` listing available browser voices (with `"System default"` option).
3. **Default playback speed** — `<Select>` / chips (`0.75x`, `1x`, `1.25x`, `1.5x`, `1.75x`, `2x`).
4. **Position on screen** — `bottom-center`, `bottom-right`, `bottom-left`, `top-right`.
5. **Player UI mode** — `Classic` vs `Compact`.

## 5. Wire into `Timeline.tsx` (Zero `App.tsx` edits!)
- Pass optional `threadTitle?: string` prop on `Timeline` (defaults to `"Current thread"` when omitted).
- Render `<TtsPlayer speech={speech} />` whenever `speech.activeKey !== null`.
- **Auto-start support:** when `speech.prefs.autoStart` is `true` and a streaming assistant message finishes (`streaming` flips `true → false`), auto-start reading it aloud once (never auto-reads historical messages loaded on page refresh!).

## 6. Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm vitest run apps/console/src/lib/ttsPlayer.test.ts apps/console/src/lib/speechText.test.ts`
- `grep -rn '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/{TtsPlayer,TtsSettingsSection}.tsx apps/console/src/lib/ttsPlayer.ts apps/console/src/state/useSpeechSynthesis.ts` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
