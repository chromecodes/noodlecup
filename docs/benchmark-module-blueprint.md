# Benchmarks Module — Public Benchmarks, Suggestions & Live Artificial Analysis Tab Blueprint

> **Status:** Active blueprint — ready for execution (`pi_simplyflow` / `nvidia/z-ai/glm-5.3-flash`, `thinking: high`)  
> **Base commit:** `main` @ `6d259b0`  
> **Scope:** Ship a standalone **`Benchmarks`** console module that fetches live public benchmark/pricing/speed data (**OpenRouter public API** with zero key + **Artificial Analysis API v2** with optional `SecretStore` key), computes **honest data-driven model suggestions** matched against the user's configured profiles, and provides a **Live Artificial Analysis** tab (honestly handling `X-Frame-Options: SAMEORIGIN` verified live on 2026-12-30).  
> **Deferred:** Passive 24×7 local TTFT/tok-s/429 telemetry heatmap remains in `docs/brainstorm-quota-benchmark-blueprint.md` (`0.2.5`).

---

## 1. Verified External Research Findings (2026-12-30)

1. **Artificial Analysis API v2:**
   - Base URL: `https://artificialanalysis.ai/api/v2/language/models` (requires `x-api-key` header; free tier returns headline Intelligence Index, output speed tokens/sec, latency/TTFT, and input/output pricing per 1M tokens).
   - Also offers an official remote MCP server (`https://mcp.artificialanalysis.ai/mcp`, opt-in reference only — do **not** auto-attach).
   - Response envelope: `{ tier, intelligence_index_version, pagination, data: [...] }` with `id`, `name`, `slug`, `model_creator`, `release_date`, `artificial_analysis_intelligence_index`, coding/agentic indices when present, pricing, and `performance_v3`.
2. **Artificial Analysis Framing Headers (Verified Live via `curl -sI`):**
   - `x-frame-options: SAMEORIGIN`
   - `content-security-policy: frame-ancestors 'self' https://us.posthog.com`
   - **Consequence (honest UX):** a plain HTML `<iframe>` **will be blocked by Chromium**. Never ship a broken blank iframe!
   - **Solution:** Dual-mode **Live** tab:
     - **Desktop (Electron):** uses existing Noodlecup Browser / `getDesktopBridge()` seam (`WebContentsView` — a real Chromium tab, renders `https://artificialanalysis.ai/leaderboards/models` cleanly inside Noodlecup!).
     - **Web-only:** explains honestly that `artificialanalysis.ai` sends `X-Frame-Options: SAMEORIGIN`, provides one-click external links (`leaderboards/models`, `models`, MCP docs), and displays the compact live API summary when available.
3. **Zero-Key Public Companion Source — OpenRouter:**
   - `GET https://openrouter.ai/api/v1/models` returns live model IDs, names, context windows, and per-token pricing **with zero API key required**, so the Benchmarks module is immediately useful on first open even before adding an Artificial Analysis key.

---

## 2. Goals, Non-Goals & Core Invariants

### Goals
1. **Honest public benchmark feed:** real HTTP fetches cached in memory (15 min TTL, manual Refresh); **zero hardcoded fake scores or stale snapshots committed in code**. Absent fields always stay `null` (rendered as `—`).
2. **Secret isolation:** optional `ARTIFICIAL_ANALYSIS_API_KEY` lives **exclusively in `SecretStore`** (key name constant e.g. `benchmark:artificial_analysis_api_key`). Never written to SQLite, `localStorage`, logs, docs, or returned in API responses (routes return `keyConfigured: boolean` only).
3. **Data-driven suggestions matched to the user's profiles:** rank models for `coding`, `reasoning`, `fast`, `budget`, and `long_context` strictly from fetched real metrics; cross-match against live `moduleCtx.profiles` (`defaultModel` / discovered models when available). When no source reports a required metric (e.g., no Artificial Analysis key yet → no intelligence/speed scores), display an honest notice instead of guessing!
4. **Strict UI tokens & primitives:** OKLCH zinc palette (`950 / 900 / 850` + soft white), `--chart-*` & status tokens, monochrome `lucide-react` icons, **zero hardcoded hex colors**, **zero native `<select>`** (reuse `ui/select.tsx`), reuse `Dialog` / `Button` / `Badge` / `CopyButton`, responsive `< 768px`.

### Non-Goals
- **Zero DB migrations** (`noodlecup.db` stays at `MIGRATION_018_SQL`).
- **No Plan A/B wiring**, **no edits to Code Symbol Index or Calendar files**, **no touching held branches** (`mobile` `c2cf985`, `e4d1c47`).
- No scraping HTML pages behind anti-bot/Cloudflare gates — official JSON APIs only.

---

## 3. Architecture & File Plan (Zero Overlap with Parallel Worktrees)

### 1. Domain contracts & pure scorers — `packages/domain/src/benchmarks.ts` (+ `.test.ts`, re-export in `packages/domain/src/index.ts`)
- Zod schemas & types:
  - `BenchmarkSourceId = "artificial_analysis" | "openrouter"`
  - `BenchmarkModelRecord`: `id`, `name`, `slug`, `creator` (string | null), `source`, `intelligenceIndex`, `codingIndex`, `agenticIndex`, `outputTokensPerSec`, `ttftSeconds`, `inputPricePer1m`, `outputPricePer1m`, `contextWindow`, `releaseDate`, `fetchedAt` (all metrics `number | null`).
  - `BenchmarkSourceStatus`: `{ source, ok, requiresKey, keyConfigured, fetchedAt: number | null, modelCount: number, error: string | null }`.
  - `BenchmarkResponse`: `{ models: BenchmarkModelRecord[], sources: BenchmarkSourceStatus[], fetchedAt: number }`.
  - `BenchmarkTaskKind = "coding" | "reasoning" | "fast" | "budget" | "long_context"`.
  - `BenchmarkRecommendation`: `{ taskKind, modelId, modelName, creator, source, reason, metricLabel, metricValue, matchedProfileId: string | null, matchedProfileName: string | null }`.
- Pure functions (zero DOM/fetch):
  - `parseArtificialAnalysisModels(payload: unknown, fetchedAt: number): BenchmarkModelRecord[]` (defensive against v2 envelope + optional nested `performance_v3` / `pricing` fields; absent/non-finite → `null`).
  - `parseOpenRouterModels(payload: unknown, fetchedAt: number): BenchmarkModelRecord[]` (converts per-token string prices to per-1M USD honestly; ignores negative/NaN).
  - `computeBenchmarkRecommendations(models, profiles): { recommendations: BenchmarkRecommendation[], unavailableKinds: Array<{ taskKind, reason }> }` (strictly uses real non-null metrics; never substitutes fake defaults; matches user profiles via normalized model ID/slug).

### 2. Server fetcher & cache — `apps/server/src/runtime/benchmark-service.ts` (+ `.test.ts`)
- `BenchmarkService` with injectable `fetchImpl`, `secretStore`, `now`, `ttlMs` (default `15 * 60_000`).
- Hardened fetch helper: strict HTTPS URL constants only (no user-supplied arbitrary URLs → zero SSRF risk!), 10s `AbortSignal.timeout(10_000)`, max body cap (`10 * 1024 * 1024` bytes), redacted error messages (never echo `x-api-key`).
- Key lookup: checks `secretStore.get("benchmark:artificial_analysis_api_key")` (verify exact `SecretStore` method names in `apps/server/src/secrets/store.ts` before editing — reuse existing API!).
- Methods: `getBenchmarks({ refresh?, source? })`, `getStatus()`, `setArtificialAnalysisKey(apiKey)`, `clearArtificialAnalysisKey()`, `invalidateCache()`.
- Note: never fail the whole response if one source fails or lacks a key — return per-source honest `BenchmarkSourceStatus`.

### 3. Server routes — `apps/server/src/runtime/benchmark-routes.ts` (+ `.test.ts`)
- `registerBenchmarkRoutes(app, service)`:
  - `GET /api/benchmarks/models` (`?refresh=1&source=all|artificial_analysis|openrouter`)
  - `GET /api/benchmarks/status` (`{ sources }`)
  - `POST /api/benchmarks/artificial-analysis-key` (`{ apiKey }` — Zod non-empty trimmed string; stores in `SecretStore`, invalidates cache, returns `{ ok: true, keyConfigured: true }`)
  - `DELETE /api/benchmarks/artificial-analysis-key` (deletes from `SecretStore`, invalidates cache, returns `{ ok: true, keyConfigured: false }`)
- **Minimal 2-line mount in `apps/server/src/app.ts`:** instantiate `BenchmarkService` with `secretStore` and call `registerBenchmarkRoutes(app, benchmarkService)`.

### 4. Console client & pure helpers
- **`apps/console/src/lib/benchmarks.ts`** (+ `.test.ts`): pure filter/sort/format helpers (filter by query, source, creator, "matched profiles only"; sort by intelligence, coding, speed tok/s, TTFT, input/output price, context window; nulls always sort last!; honest formatters returning `—` for null).
- **`apps/console/src/api.ts`:** add typed `benchmarks()`, `benchmarkStatus()`, `setArtificialAnalysisKey(apiKey)`, `clearArtificialAnalysisKey()` using existing `req<T>` helper.

### 5. Console module — `apps/console/src/components/modules/benchmarks/` + register in `apps/console/src/modules/registry.tsx`
- Module ID: `"benchmarks"`, label: `"Benchmarks"`, monochrome `lucide-react` icon (check unused icon in `registry.tsx`, e.g. `BarChart3` or `Gauge`).
- **`BenchmarksView.tsx`** — header (Refresh, source status badges, "API Key" `Dialog` for optional Artificial Analysis key stored in `SecretStore`), 4 tabs:
  1. **Leaderboard:** searchable, sortable table (filters via `ui/select.tsx` — zero native `<select>`), creator/source badges, honest `—` for missing metrics, badge when matched to a user profile.
  2. **Suggestions:** cards for `Coding`, `Reasoning`, `Fast`, `Budget`, `Long Context` computed from real fetched metrics + user profile match indicator + honest notice for unavailable criteria (e.g., prompt to add free Artificial Analysis key for Intelligence/Speed rankings).
  3. **Live: Artificial Analysis:** dual-mode live view:
     - On **Electron desktop** (check `getDesktopBridge()` API in `apps/console/src/lib/desktopBridge.ts`): button/controls to open `https://artificialanalysis.ai/leaderboards/models` inside Noodlecup's native `WebContentsView` Browser tab (`BrowserTab` / desktop bridge — check exact existing helper before calling!).
     - On **web-only**: honest `X-Frame-Options: SAMEORIGIN` explanation + external links (`https://artificialanalysis.ai/leaderboards/models`, `https://artificialanalysis.ai/models`, copyable MCP URL `https://mcp.artificialanalysis.ai/mcp`) + compact API summary when available.
  4. **Local Runs:** concise honest status card linking to `docs/brainstorm-quota-benchmark-blueprint.md` (notes that passive 24×7 TTFT / tok-s / 429 heatmap lands in `0.2.5`; zero fake charts!).
- **`BenchmarksNav.tsx`** (if using 4-column module nav slot) — compact source status, quick tab switcher, and "Set Artificial Analysis Key" trigger.

---

## 4. Verification Gate (Mandatory)

1. **`packages/domain/src/benchmarks.test.ts`:** OpenRouter & Artificial Analysis v2 parsing (nulls stay `null`, per-token→per-1M math, malformed payloads safe), recommendation scoring (honest `unavailableKinds`, profile slug matching).
2. **`apps/server/src/runtime/benchmark-service.test.ts` & `benchmark-routes.test.ts`:** caching/TTL/forceRefresh, missing AA key degrades honestly (`keyConfigured: false`), key stored/deleted via `SecretStore` and never echoed in responses or errors, HTTPS/size/timeout guards, partial failure returns healthy source.
3. **`apps/console/src/lib/benchmarks.test.ts`:** filtering, sorting (nulls always last), formatting (`—`).
4. **Full gate:** `pnpm -r build && pnpm -r typecheck && pnpm test`. Report exact file list, build/typecheck/test counts, and any pre-existing flakes honestly (`subagent-service.test.ts` verified in isolation if it trips).
5. **No hardcoded hex colors, no native `<select>`, no secrets in code/logs/docs, no DB migrations, no commits or pushes.**
