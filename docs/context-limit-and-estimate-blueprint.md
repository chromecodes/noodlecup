# Context Limit & Live Context Calculation Blueprint

## Goal
Ensure the workspace context donut meter always displays the **model's context window limit**, the **current context usage**, and the **live percentage**, refreshing automatically after every turn — while staying 100% honest when values are estimated rather than harness-reported.

## Non-Goals
- Do NOT edit `ProviderIcon.tsx`, `Sidebar.tsx`, `ModelSelector.tsx`, `ProvidersView.tsx`, `ComposerStatusBar.tsx`, `theme.css`, or `packages/db/*` (parallel `pi` agent owns provider icons).
- Never claim an estimated value is harness-reported — include `estimated: boolean` and prefix UI estimates with `~`.
- Zero hardcoded hex colors — use BB OKLCH tokens only.

## 1. Pure Context Window & Estimator (`apps/server/src/runtime/context-estimate.ts` + `context-estimate.test.ts`)
1. `knownContextWindow(model: string | null | undefined): number | null`
   - Data-driven lookup table (regex/substring rules, case-insensitive, first match wins):
     - Gemini (`gemini-`): `1_000_000` (1M)
     - Claude (`claude-`): `200_000` (200k)
     - GPT-5 / o3 / o4 / gpt-4.1: `200_000` (200k)
     - GPT-4o / gpt-4-turbo: `128_000` (128k)
     - Qwen (`qwen`): `128_000` (128k)
     - DeepSeek (`deepseek`): `128_000` (128k)
     - GLM (`glm`): `128_000` (128k)
     - MiniMax (`minimax`): `200_000` (200k)
     - Llama 3/4 (`llama`): `128_000` (128k)
     - Muse / Inkling (`muse`, `inkling`): `128_000` (128k)
     - Fallback: `null` when model is empty or unknown.
2. `estimateTokensFromEvents(events: ThreadEventRecord[]): number`
   - Safe JSON parse of `payloadJson`, summing character length across:
     - `user_message.text`
     - `assistant_delta.text` / `assistant_message.text`
     - `thinking.text`
     - `tool_call` (`JSON.stringify(input ?? "")`)
     - `tool_result` (`output` + `error`)
   - Returns `Math.ceil(totalChars / 4)` (`0` when empty).

Unit tests in `context-estimate.test.ts` covering known models, unknown/null models, empty events, multi-event accumulation, and malformed JSON resilience.

## 2. Server `contextInfo` Enrichment (`apps/server/src/runtime/session-manager.ts`)
Extend the return type of `contextInfo(threadId)`:
```ts
estimated: boolean;
```
Logic:
- Start from `row = this.repos.threadSessions.get(threadId, profile.id)`.
- `reportedUsed = row?.contextUsedTokens ?? null`.
- `reportedLimit = row?.contextLimitTokens ?? null`.
- `limitTokens = reportedLimit ?? knownContextWindow(thread.model ?? profile.defaultModel)`.
- If `reportedUsed !== null`: `usedTokens = reportedUsed`, `estimated = false`.
- Else: load thread events via `this.repos.threadEvents.listByThread(threadId, 1000)`, compute `est = estimateTokensFromEvents(events)`. If `est > 0 || limitTokens !== null`, set `usedTokens = est`, `estimated = true`; otherwise `usedTokens = null`, `estimated = false`.
- `usedPct`: if `row?.contextUsedPct != null && reportedUsed !== null` use `row.contextUsedPct`; else if `usedTokens !== null && limitTokens !== null && limitTokens > 0` compute `Math.min(100, Math.round((usedTokens / limitTokens) * 1000) / 10)`; else `null`.

Update/add test in `apps/server/src/server.test.ts` asserting `GET /api/threads/:id/context` returns `limitTokens`, `usedTokens`, `usedPct`, and `estimated: true` when no harness `context_usage` was emitted, and `estimated: false` when real usage exists.

## 3. Console API & Live Refresh (`apps/console/src/api.ts`, `apps/console/src/state/useWorkspace.ts`)
- Add `estimated?: boolean;` to `ThreadContext` in `apps/console/src/api.ts`.
- In `useWorkspace.ts` WS handler:
  - Call `void refreshThreadContext(activeThreadId)` on `rec.type === "status"` (so context updates immediately when every turn starts/completes) and keep refreshing on `compaction` / `handoff`.

## 4. Honest Donut Meter Display (`apps/console/src/components/ContextMeter.tsx`)
- Show `<ContextDonut pct={usedPct} />` + compact label:
  - When `hasUsage`: `${context?.estimated ? "~" : ""}${Math.round(usedPct!)}%` (so e.g. `~12%` or `25%`).
  - When `usedTokens !== null && limitTokens === null`: `${formatTokens(usedTokens)} tok`.
  - When no data: `—`.
- Inside the popover:
  - Show `${estimated ? "~" : ""}${formatTokens(usedTokens)} / ${formatTokens(limitTokens)}` and progress bar.
  - When `estimated` is `true`, add a subtle 1-line note: `"Estimated from conversation (~4 chars/token) · model window limit."`

## 5. Verification Checklist
- `pnpm -r build`
- `pnpm -r typecheck`
- `pnpm vitest run apps/server/src/runtime/context-estimate.test.ts apps/server/src/server.test.ts`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/ContextMeter.tsx` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
