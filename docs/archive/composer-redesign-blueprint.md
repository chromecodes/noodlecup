# Noodlecup — Composer Redesign Blueprint

> Branch: `refactor/console-modular-ui` (builds on `94abe16`).
> Goal: Move model selection inside the chat composer box (modern traditional chat layout) and add the leftmost `+` attach/prompts/skills menu, voice input button, and right-end send/stop button.

---

## 1. Layout & Controls

```text
┌──────────────────────────────────────────────────────────────────────┐
│  [attachment chips: img.png ×  notes.md ×]   (shown when attached)   │
│  Message… (Enter to send, Shift+Enter for newline)                   │
│  [+]  [Model selector ▾]                            [Mic]  [↑ / ■]   │
└──────────────────────────────────────────────────────────────────────┘
```

- **Top header (`ThreadHeader.tsx`):** removes the Model selector so the header breathes cleanly (keeps title, profile picker, `Ask | Auto`, `Thoughts`, project chip, WS status).
- **Bottom toolbar inside `Composer.tsx`:**
  - **Left:**
    1. **`+` Add menu (`@base-ui/react/menu`):**
       - **Image / File** — opens hidden `<input type="file" multiple accept="image/*,*/*" />`. Attached files render as removable chips above the textarea (thumbnails for images). Text/code files (`text/*`, `.md`, `.ts`, `.json`, etc. up to 128 KB) are serialized cleanly into the outgoing prompt context; binary/image attachments record filename, MIME type, and size cleanly (seam for future multipart server upload endpoint).
       - **Saved prompts** — opens `SavedPromptsDialog` (`localStorage`-backed under `noodlecup:saved-prompts` with default starter prompts, search, insert, save current draft, delete).
       - **Skills** — opens `SkillsDialog` (curated skill/workflow snippets inserting structured prompt instructions cleanly into the composer; clean seam for future server-side skill discovery).
    2. **Model selector** — compact borderless ghost `<Select>` positioned immediately next to `+`, populated dynamically from the active profile's discovered models (exact same `onChange` patch contract as before).
  - **Right:**
    1. **Voice button (`Mic` / `MicOff`)** — Web Speech API hook (`src/state/useVoiceInput.ts`), appends dictated transcript live into the composer with pulsing active indicator; gracefully disabled with explanatory tooltip when the browser lacks `SpeechRecognition` / `webkitSpeechRecognition`.
    2. **Send / Stop (Kill) button** — `ArrowUp` when idle, `Square` (destructive solid) when `isRunning`.

## 2. New / Updated Files

- `apps/console/src/components/ui/menu.tsx` — copy-owned `@base-ui/react/menu` wrapper wired to BB OKLCH tokens.
- `apps/console/src/lib/attachments.ts` — pure helpers (`formatBytes`, `isTextLikeFile`, `formatMessageWithAttachments`).
- `apps/console/src/lib/prompts.ts` — `SavedPrompt` store (`localStorage`) + curated `BUILTIN_SKILLS`.
- `apps/console/src/lib/composer.test.ts` — Vitest unit tests for attachment formatting and prompt helpers.
- `apps/console/src/state/useVoiceInput.ts` — clean Web Speech API hook with lifecycle cleanup.
- `apps/console/src/components/ComposerDialogs.tsx` — `SavedPromptsDialog` & `SkillsDialog`.
- `apps/console/src/components/Composer.tsx` — redesigned two-row chat box.
- `apps/console/src/components/ThreadHeader.tsx` — remove duplicate model selector.
- `apps/console/src/App.tsx` — pass model props & attachment-aware `handleSend` into `Composer`.

## 3. Verification
- Vitest tests pass (`pnpm test`), `pnpm -r build`, `pnpm -r typecheck`.
- Headless Chrome screenshot confirming the redesigned composer box renders cleanly (with `+`, model selector next to it, mic button, and send button on the right, and model selector gone from the header).
