# Unified Token & Context Accounting — Blueprint

> **Status:** Active blueprint — ready for execution (`opencode` / `opencode/deepseek-v4.1-flash-free`, `variant: max`)  
> **Base commit:** `main` @ `cf5f043`  
> **Scope:** Normalize per-thread token accounting (`input`, `output`, `reasoning`, `cacheRead`, `cacheWrite`, `costUsd`) and current context-window fill across **Pi**, **ACP harnesses (OpenCode / Antigravity / future Codex & Claude ACP)**, **DB aggregation**, **`/api/threads/:id/stats`**, and **`ThreadMenu`** — with **zero DB migrations**, **zero fabricated numbers**, and **zero duplication**.

---

## 1. Research Baseline & Core Accounting Contract

Based on how **OpenAI Codex CLI**, **Anthropic Claude Code**, and **Pi** report usage:

| Harness / Provider | Input Semantics | Cache Categories | Reasoning / Thinking | Context Window Fill | Special Quirk |
|---|---|---|---|---|---|
| **Anthropic / Claude Code** | `input_tokens` = **uncached only** (disjoint from cache) | `cache_creation_input_tokens` (write) + `cache_read_input_tokens` (read) | `output_tokens_details.thinking_tokens` (**subset** of `output_tokens`) | Latest turn input-side sum: `input + cache_creation + cache_read` *(output excluded)* | Multiple JSONL lines share one `message.id` with duplicate `usage` — **must dedupe by `message.id`**. Ignore streaming placeholders. |
| **OpenAI / Codex CLI** | `input_tokens` **includes** `cached_input_tokens` (**subset**) | `cached_input_tokens` (no separate write field) | `reasoning_output_tokens` (**subset** of `output_tokens`) | Latest `last_token_usage` vs `model_context_window` | Fresh uncached input = `max(0, input_tokens - cached_input_tokens)`. Never add `cached_input_tokens` to `input_tokens`. |
| **Pi (`pi --mode rpc`)** | Disjoint `input`, `cacheRead`, `cacheWrite` in `get_session_stats` | `cacheRead` + `cacheWrite` | Provider-dependent (pass through if present, else absent) | `get_session_stats.contextUsage` (`{ tokens, contextWindow, percent }`) | Cumulative session totals — emit positive delta per refresh; `tokens: null` right after compaction means no measurement. |

### Noodlecup Canonical Normalized Contract (Single Source of Truth)
Matches existing `packages/domain/src/events.ts:70-79` **verbatim**:
- `inputTokens` — **uncached** prompt tokens (disjoint from cache)
- `cacheReadTokens` — tokens read from prompt cache (`null` / absent when unreported)
- `cacheWriteTokens` — tokens written to prompt cache (`null` / absent when unreported)
- `outputTokens` — **total** generated tokens (includes reasoning when provider defines it as a subset)
- `reasoningTokens` — reasoning/thinking subset of `outputTokens` (`null` / absent when unreported)
- `costUsd` — reported USD cost (`null` / absent when unreported)

**Derived invariants (pure helpers — never double-count):**
- `totalPromptTokens = input + cacheRead + cacheWrite` (only when at least one is non-null; else `null`)
- `totalGeneratedTokens = output` (**never** `output + reasoning`)
- `totalTokens = totalPrompt + totalGenerated` (only when at least one is non-null)
- **Subset normalization rule:** if a raw payload follows OpenAI/Codex semantics (`cached_input_tokens` / `input_tokens_details.cached_tokens`), subtract cached from total `input_tokens` to yield disjoint `inputTokens` **only when** `cached` is known; never emit negative values (`Math.max(0, ...)`).
- **Honesty rule:** every unreported field stays `null` / omitted — **never** `0` unless actually reported as `0`, never estimated in `/api/threads/:id/stats` or `usage` events.

---

## 2. Exact Verified Gaps in Current Codebase

1. **`packages/domain/src/schemas.ts:359-367` (`ThreadStatsSchema`):** exposes only `inputTokens`, `outputTokens`, `costUsd`, `contextUsedPct`, `contextUsedTokens`, `contextLimitTokens` — missing `reasoningTokens`, `cacheReadTokens`, `cacheWriteTokens`.
2. **No shared pure usage normalizer:** `packages/bridges/src/pi/index.ts` and `packages/bridges/src/acp/client.ts` each parse raw usage differently and neither handles reasoning/cache or OpenAI-vs-Anthropic subset rules.
3. **`packages/bridges/src/pi/index.ts:255-289` (`emitUsageDelta`):** tracks and emits only `inputTokens`, `outputTokens`, `costUsd` — **silently drops** `cacheRead`, `cacheWrite`, and reasoning totals from `get_session_stats`.
4. **`packages/bridges/src/acp/client.ts:159-170` (`mapUsage`) & `:560-573` (`lastUsageKey`):** drops `reasoningTokens`, `cacheReadTokens`, `cacheWriteTokens`, does not apply Codex/OpenAI subset normalization, and `lastUsageKey` ignores reasoning/cache so identical base totals with updated cache/reasoning counts are skipped.
5. **`packages/db/src/repositories.ts:1126-1143` (`aggregateUsage`):** sums only 3 fields, even though `summarizeUsage()` right below it (`:1151-1240`) already parses all 6 canonical fields!
6. **`apps/server/src/app.ts:2338-2356` (`GET /api/threads/:id/stats`):** returns only the 3 fields from `aggregateUsage(id)` instead of all 6.
7. **`apps/console/src/components/ThreadMenu.tsx`:** shows stats without the honest reasoning/cache breakdown when present.
8. **Shared `estimateTokens()` note:** `estimateTokensFromEvents` (`context-estimate.ts`), `estimateToolSchemaTokens` (`tool-profiles.ts`), and `estTokens` (`loopAnalysis.ts`) duplicate `Math.ceil(chars / 4)` — leave `context-estimate.ts` / `tool-profiles.ts` / `loopAnalysis.ts` untouched in this blueprint or extract cleanly into `packages/domain/src/usage.ts` only if strictly minimal (zero behavior change on existing `~` estimates).

### Non-Goals
- **Zero DB migrations** (existing `thread_events.payload_json` and `thread_sessions` columns already store arbitrary `usage` event fields and `context_usage` snapshots).
- No fabricated cost calculations, no guessing `reasoningTokens` from `thinking` text length, no estimating absent fields in `/api/threads/:id/stats`.
- Do **not** touch `docs/code-symbol-index-mcp-blueprint.md` or implement the Code Symbol Index MCP here (separate blueprint).
- Do **not** touch Plan A/B wiring (`ops-routes`, `webhook-routes`, `tool-profiles`) or held branches (`mobile` `c2cf985`, `e4d1c47`).

---

## 3. Design & File Plan (Zero Overlap, Zero Duplication)

### Step 1 — Shared pure usage normalizer & schema (`packages/domain`)
- **Create `packages/domain/src/usage.ts`** (+ `usage.test.ts`, re-export from `packages/domain/src/index.ts`):
  - `CanonicalUsage` type (`inputTokens?`, `outputTokens?`, `reasoningTokens?`, `cacheReadTokens?`, `cacheWriteTokens?`, `costUsd?`).
  - `normalizeUsagePayload(raw: unknown): CanonicalUsage | null`:
    - Pure, defensive (non-finite / negative / non-number values ignored; returns `null` when no valid field exists).
    - Supports **both** field shapes safely:
      - **Disjoint / Anthropic / Pi shape:** `inputTokens`/`input_tokens`/`input`/`tokens.input`, `outputTokens`/`output_tokens`/`output`/`tokens.output`, `cacheReadTokens`/`cache_read_input_tokens`/`cacheRead`/`tokens.cacheRead`/`tokens.cache.read`, `cacheWriteTokens`/`cache_creation_input_tokens`/`cacheWrite`/`tokens.cacheWrite`/`tokens.cache.write`, `reasoningTokens`/`reasoning_output_tokens`/`output_tokens_details.thinking_tokens`/`outputTokensDetails.thinkingTokens`/`tokens.reasoning`.
      - **OpenAI / Codex subset shape:** detects `cached_input_tokens` / `cachedInputTokens` / `input_tokens_details.cached_tokens` / `prompt_tokens_details.cached_tokens`. Maps that value to `cacheReadTokens` and sets `inputTokens = Math.max(0, rawInput - cached)` when `rawInput !== null` (prevents double-counting!). Only treats `cached_input_tokens` as a subset — **never** subtracts Anthropic `cache_read_input_tokens` from `input_tokens`.
    - `costUsd`: checks `costUsd`/`cost_usd`/`cost.total`/`cost.usd`/`cost`.
  - `dedupeUsageKey(usage: CanonicalUsage): string` — includes all 6 fields so cache/reasoning updates are never wrongly suppressed.
  - `computeUsageTotals(u: { inputTokens: number | null; outputTokens: number | null; reasoningTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null }): { totalPromptTokens: number | null; totalGeneratedTokens: number | null; totalTokens: number | null }`.
  - `computeContextUsedFromTurn(usage: CanonicalUsage): number | null` — returns `input + cacheRead + cacheWrite` when any input/cache bucket is present (never includes `outputTokens`).
  - `estimateTokens(text: string): number` — single shared `Math.ceil(text.length / 4)` helper (pure, exported for reuse by future callers like Code Symbol Index — no forced churn across unrelated console files).
- **Update `packages/domain/src/schemas.ts` (`ThreadStatsSchema`):**
  - Add nullable fields (with `.default(null)` only if safe, or plain `.nullable().optional()` so existing payloads stay valid):
    - `reasoningTokens: z.number().nonnegative().nullable().optional()`
    - `cacheReadTokens: z.number().nonnegative().nullable().optional()`
    - `cacheWriteTokens: z.number().nonnegative().nullable().optional()`

### Step 2 — Reuse normalizer in both live bridges (`packages/bridges`)
- **Update `packages/bridges/src/pi/index.ts`:**
  - Extend `lastUsageTotals` to all 6 fields (`inputTokens`, `outputTokens`, `reasoningTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUsd`).
  - Parse `stats` with `normalizeUsagePayload(stats)` (handling `stats.tokens` nested shape cleanly — inspect existing `bridges.test.ts` fixtures first so no test shape breaks!).
  - Emit positive deltas for all 6 reported fields; keep absent fields omitted (never `0`). Suppress emission only when **all** reported deltas are `0` and `prev` exists.
  - In `refreshContextUsage()`: keep `stats.contextUsage` (`tokens`, `contextWindow`, `percent`) as primary source; only ignore when `tokens === null || window === null || window <= 0`.
- **Update `packages/bridges/src/acp/client.ts`:**
  - Refactor `mapUsage(meta)` to delegate directly to `normalizeUsagePayload(meta)` (single source of truth — zero duplicated parsing logic!).
  - Update `lastUsageKey` to use `dedupeUsageKey(usage)`.
  - In `mapContextUsage(meta)`: if explicit `usedTokens`/`tokens` is absent **but** `meta` has disjoint input + cache buckets (`computeContextUsedFromTurn(normalized)`) AND a valid `limit > 0`, compute `usedTokens` from input-side sum (never adding `outputTokens`). Preserve existing behavior when explicit `usedTokens`/`tokens` is present.

### Step 3 — DB aggregation & server route (`packages/db`, `apps/server`)
- **Update `packages/db/src/repositories.ts` (`aggregateUsage`):**
  - Parse each persisted `usage` event using `normalizeUsagePayload` (or matching strict non-negative finite number checks) and return all 6 fields: `{ inputTokens, outputTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens, costUsd }`. Absent fields stay `null`.
  - Reuse the same small field-adder helper between `aggregateUsage()` and `summarizeUsage()` where clean — zero duplicated parsing.
- **Update `apps/server/src/app.ts` (`GET /api/threads/:id/stats`):**
  - Return `reasoningTokens`, `cacheReadTokens`, `cacheWriteTokens` alongside `inputTokens`, `outputTokens`, `costUsd`, `contextUsedPct`, `contextUsedTokens`, `contextLimitTokens`.

### Step 4 — Console display (`apps/console`)
- **Update `apps/console/src/components/ThreadMenu.tsx`:**
  - Keep existing `Input`, `Output`, `Cost`, `Context` rows intact.
  - Conditionally render `Reasoning` (label note: subset of output), `Cache read`, and `Cache write` rows **only** when their values are non-null (honest — never render `0` or fake rows when the harness didn't report them).
  - Use existing zinc OKLCH CSS tokens and monochrome formatting (zero hardcoded hex, zero native `<select>`).

---

## 4. Verification Gate (Mandatory)

1. **Unit tests (`packages/domain/src/usage.test.ts`):**
   - Anthropic disjoint shape (`input + cache_creation + cache_read`, `thinking_tokens` subset).
   - OpenAI/Codex subset shape (`cached_input_tokens` subtracted from `input_tokens`, clamped `>= 0`, `reasoning_output_tokens` kept separate without inflating `outputTokens`).
   - Pi `tokens.{input,output,cacheRead,cacheWrite}` shape.
   - Garbage / negative / `NaN` / empty payloads return `null` (honest).
   - `dedupeUsageKey` distinguishes cache/reasoning changes.
   - `computeUsageTotals` & `computeContextUsedFromTurn` (output excluded from context fill).
2. **Bridge tests (`packages/bridges/src/bridges.test.ts`):**
   - Pi cumulative delta emission for all 6 fields (including cacheRead/cacheWrite/reasoning & all-zero suppression).
   - ACP `mapUsage` delegates cleanly for Anthropic/OpenAI/Pi payloads; `lastUsageKey` emits when cache changes even if base input/output unchanged; `mapContextUsage` input-side fallback (output excluded).
3. **DB & server tests (`packages/db/src/db.test.ts`, `apps/server/src/server.test.ts`):**
   - `aggregateUsage` sums all 6 fields, keeps unreported fields `null`, skips malformed JSON.
   - `GET /api/threads/:id/stats` returns all 6 usage fields + context snapshot honestly.
4. **Full gate:** run `pnpm -r build && pnpm -r typecheck && pnpm test`. Report exact counts and verify any full-suite flake (`subagent-service.test.ts`) in isolation.
5. **Do not commit or push** — leave edits cleanly in the working tree for review.
