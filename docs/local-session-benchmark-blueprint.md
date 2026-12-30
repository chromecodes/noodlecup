# Local Session Benchmarks & 24h Traffic Heatmap — Blueprint

> **Status:** Active blueprint — ready for execution (`antigravity_simplyflow` / `gemini-helium`, `thought_level: medium`)  
> **Base commit:** `main` @ `3cda95f`  
> **Scope:** Gather **strictly read-only** numeric timing, token, cost, and error/429/timeout telemetry from **all local AI coding session stores** on this device, compute honest per-model/per-hour benchmarks + cross-harness congestion detection, and replace the `Local Runs` placeholder tab inside the **Benchmarks** module with a live **Local Benchmarks & 24h Traffic Heatmap** view.

---

## 1. Verified Local Data Inventory on This Device (Read-Only Probe, 2026-12-30)

Every row below was verified live via `{ readOnly: true }` SQLite / JSONL metadata inspection (zero message bodies or secrets read):

| Source ID | Live Path | Verified Size & Counts | Real Fields Available |
|---|---|---|---|
| `bb_agent_metrics` | `~/.bb/plugins/agent-metrics/data.db` | **2.8 MB** · **691 turns**, **18,510 tool calls** | `turns`: `start_ms`, `end_ms`, `duration_ms`, `tool_ms`, `think_ms`, `write_ms`, `model_ms`, `model`, `calls`, `failures` *(NOTE: **never** read `prompt` or `thread_title` prose!)*; `calls`: `ts_ms`, `duration_ms`, `ok`, `category` |
| `bb` | `~/.bb/bb.db` | **409.4 MB** (`~/.bb` 19G) · **130 threads**, **204,441 events** | `threads`: `provider_id`, `model_override`, `reasoning_level_override`, `status`, `status_changed_at`, `failure_kind` |
| `t3` | `~/.t3/userdata/statev2.sqlite` | (`~/.t3` 2.5G) · **95 threads**, **437 runs**, **444 attempts**, **443 provider turns** | `runs`: `provider`, `provider_instance_id`, `model_anchor`, `status`, `requested_at`, `completed_at`; `provider_turns`: `status`, `started_at`, `completed_at`, `payload_json` (usage/error kind only) |
| `opencode` | `~/.local/share/opencode/opencode.db` | **143.1 MB** · **90 `session_v2`**, **9,832 `session_message`**, **21,871 `session_part`** | Session/message/part timestamps, models, tokens (inspect live `session_message` columns before writing query — **zero `session` table in v2!**) |
| `pi` | `~/.pi/agent/sessions/**/*.jsonl` | **217 files** · **97.2 MB** | `session`, `model_change`, `thinking_level_change`, `message` (timestamp, provider, modelId, usage `input`/`output`/`cacheRead`/`cacheWrite`/`cost`) |
| `noodlecup` | `~/.noodlecup/noodlecup.db` | **43.3 MB** · **37 threads**, **60 `usage` events**, **26 errors**, **10 `context_usage`** | `thread_events` (`usage`, `error`, `status`, `created_at`), `threads` (`profile_id`, `model`), `profiles` (`harness_id`) |
| `codex` | `~/.codex/sessions/**/*.jsonl` | **9 files** · **3.0 MB** (`~/.codex` 2.1G) | `session_meta`, `turn_context`, `event_msg` (`token_count` / `last_token_usage` / `cached_input_tokens` / `reasoning_output_tokens`, timestamp) |
| `claude` | `~/.claude/projects/**/*.jsonl` | **20 files** · **0.6 MB** | Assistant `message.usage` (MUST **dedupe by `message.id`** + ignore streaming placeholders; Anthropic disjoint cache rules!) |
| `antigravity` | `~/.gemini/` + `~/.t3/` `transcript*.jsonl` | **324 files** (`~/.gemini` 2.2G) | Timestamps, step/tool events (honest `null` for unreported tokens/cost) |

*(Note: `~/.bb/plugins/burn/data.db` has 21 `usage_records` — optional bonus; `~/.cursor` exists at 680 MB with unprobed schema — leave honestly out of scope for v1 rather than guessing its format.)*

---

## 2. Core Invariants & Security Guardrails (Non-Negotiable)

1. **Strictly read-only:** open every external SQLite DB with **`{ readOnly: true }`** — **never** write to `~/.bb`, `~/.t3`, `~/.local/share/opencode`, `~/.codex`, `~/.claude`, `~/.pi`, `~/.gemini`, or mutate `~/.noodlecup/noodlecup.db`.
2. **Zero privacy/secret leakage:** NEVER read, retain, cache, log, or return message bodies, prompts (`turns.prompt`!), thinking prose, tool outputs, thread titles, credentials, or API keys. Cache **numeric & categorical samples only**.
3. **Zero SQL outside `packages/db/`:** all SQLite read-only extraction lives in `packages/db/src/local-benchmark-reader.ts` (exported from `packages/db/src/index.ts`).
4. **Zero DB migrations:** `noodlecup.db` stays at `MIGRATION_018_SQL`; use a bounded in-memory TTL cache (5 min + manual Refresh) — zero bloat in `noodlecup.db`.
5. **Honest metrics & accounting:**
   - Reuse `normalizeUsagePayload` from `packages/domain/src/usage.ts` (Anthropic/Pi disjoint vs OpenAI/Codex subset `cached_input_tokens`, `reasoningTokens` subset — never double-count!).
   - Deduplicate Claude Code entries by `message.id`.
   - Classify status strictly from real fields: `"ok" | "rate_limited" | "timeout" | "auth" | "error"` (detecting `429` / `Too Many Requests` / `Timed out` / `timeout` / `auth` in status/error metadata without retaining raw error prose).
   - Empty heatmap cells and missing metrics (`ttftMs`, `tokensPerSec`, `costUsd`) **stay `null` / `—`** — never fabricated, never interpolated.
   - Recommend "Best Hours" / "Congested Hours" **only** for buckets with `sampleCount >= 3`.
6. **Zero duplication:** reuse `packages/domain/src/usage.ts`, `packages/db/src/usage-window.ts` timezone helpers, `apps/server/src/runtime/session-import/` path discovery helpers where clean, and existing UI primitives (`ui/select.tsx`, `Badge`, `Button`, `CopyButton`).
7. **UI tokens:** strict 3-tone OKLCH zinc palette, `--chart-*` & status tokens (`--destructive`, `--warning`, `--success`, `--primary`), monochrome `lucide-react` icons, **zero hardcoded hex colors**, **zero native `<select>`**, responsive `< 768px`.

---

## 3. Architecture & File Plan

### 1. Domain contracts & pure aggregator — `packages/domain/src/local-benchmarks.ts` (+ `.test.ts`, re-export in `packages/domain/src/index.ts`)
- Types & Zod schemas:
  - `LocalBenchmarkSourceId = "bb_agent_metrics" | "bb" | "t3" | "opencode" | "pi" | "noodlecup" | "codex" | "claude" | "antigravity"`
  - `LocalBenchmarkStatus = "ok" | "rate_limited" | "timeout" | "auth" | "error"`
  - `LocalBenchmarkSample`: `{ source, provider, model, atMs, durationMs, ttftMs, thinkMs, toolMs, writeMs, modelMs, inputTokens, outputTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens, costUsd, callCount, failureCount, status }` (strictly numeric/categorical — zero prose!)
  - `LocalBenchmarkSourceInfo`: `{ source, label, path, state: "available" | "absent" | "error", sizeBytes, sampleCount, firstSeenAt, lastSeenAt, error }`
  - `LocalBenchmarkModelSummary`: per `(source, provider, model)` — counts (`sampleCount`, `okCount`, `rateLimitedCount`, `timeoutCount`, `authCount`, `errorCount`), `errorRatePct`, `rateLimitedPct`, `timeoutPct`, `medianDurationMs` (`p50`), `p95DurationMs`, `medianTtftMs`, `medianThinkMs`, `medianModelMs`, `medianTokensPerSec`, summed token/cost fields (null when unreported), `firstSeenAt`, `lastSeenAt`.
  - `LocalBenchmarkHeatmapRow`: grouped by **normalized model** (plus optional per-source breakdown!) across local hours `0..23` (`cells: LocalBenchmarkHourCell[]` with `hour`, `sampleCount`, `okCount`, `rateLimitedCount`, `timeoutCount`, `errorCount`, `errorRatePct`, `medianDurationMs`, `medianTokensPerSec`, `sources: string[]`).
  - `LocalBenchmarkWindowAdvice`: `{ model, kind: "best" | "congested", hours: number[], sampleCount, errorRatePct, medianDurationMs, reason }`.
  - `LocalBenchmarkResponse`: `{ generatedAt, tzOffsetMin, sinceDays, totalSamples, sources, models, modelRollups, heatmap, advice }`.
- Pure functions (React/DOM/Node-free — safe for console bundle!):
  - `classifyBenchmarkStatus(rawStatus: string | null | undefined, rawError?: string | null): LocalBenchmarkStatus`
  - `normalizeBenchmarkModelName(raw: string | null | undefined): string` (collapses provider prefixes cleanly when computing cross-harness congestion rollups while keeping exact raw `model` on per-source rows!).
  - `aggregateLocalBenchmarks(samples, sources, opts: { tzOffsetMin, sinceDays?, sourceFilter?, modelFilter?, minSamplesForAdvice?: number }): LocalBenchmarkResponse`
  - `percentileNearestRank(values: readonly number[], p: number): number | null`

### 2. Read-only SQLite extractors — `packages/db/src/local-benchmark-reader.ts` (+ `.test.ts`, re-export in `packages/db/src/index.ts`)
- Export `readBbAgentMetricsSamples(dbPath)`, `readBbThreadSamples(dbPath)`, `readT3BenchmarkSamples(dbPath)`, `readOpencodeBenchmarkSamples(dbPath)`, `readNoodlecupBenchmarkSamples(dbPath)`.
- **Always** open with `new DatabaseSync(dbPath, { readOnly: true })` and close in `finally`.
- **Inspect live schemas defensively** (e.g. `PRAGMA table_info` for `opencode` `session_message` / `session_v2`, `t3` `orchestration_v2_projection_runs` / `provider_turns`) so schema drift degrades gracefully with an honest per-source `error` instead of crashing the whole scan!
- Bound query sizes safely (e.g., skip rows without timestamps; parse `payload_json` strictly extracting numeric usage & error class only — zero prose retained!).
- Unit tests MUST use **synthetic temp SQLite DBs** created in `os.tmpdir()` — never touch real `~/.bb`, `~/.t3`, `~/.local/share/opencode`, or `~/.noodlecup`.

### 3. Server collector & cached service — `apps/server/src/runtime/local-benchmark-service.ts` (+ `.test.ts`)
- Read-only JSONL parsers for:
  - `pi` (`~/.pi/agent/sessions/**/*.jsonl` — reusing `discoverPiSessionFiles` where clean)
  - `codex` (`~/.codex/sessions/**/*.jsonl` — `token_count` / `last_token_usage` / OpenAI subset normalization via `normalizeUsagePayload`!)
  - `claude` (`~/.claude/projects/**/*.jsonl` — deduplicating by `message.id` + Anthropic disjoint normalization via `normalizeUsagePayload`!)
  - `antigravity` (`transcript*.jsonl` — timestamps & step outcomes only, honest `null` for unreported tokens/cost!)
- Orchestrates all 9 sources (`bb_agent_metrics`, `bb`, `t3`, `opencode`, `pi`, `noodlecup`, `codex`, `claude`, `antigravity`) with 5-minute in-memory TTL cache + manual `refresh` + injectable roots/now for deterministic tests.
- Never crashes if a store is absent, locked, or malformed — returns honest `state: "absent" | "error"` on that source while returning all healthy sources.

### 4. Server routes — `apps/server/src/runtime/local-benchmark-routes.ts` (+ `.test.ts`)
- `registerLocalBenchmarkRoutes(app, service)`:
  - `GET /api/benchmarks/local` (`?refresh=1&tzOffsetMin=&source=&model=&sinceDays=`)
  - `GET /api/benchmarks/local/sources`
- Mount cleanly (2 lines) in `apps/server/src/app.ts` right beside `registerBenchmarkRoutes`.

### 5. Console API & `Local Runs` UI upgrade
- **`apps/console/src/api.ts`:** add typed `localBenchmarks(params?)` & `localBenchmarkSources()`.
- **`apps/console/src/components/modules/benchmarks/LocalBenchmarksTab.tsx`** (rendered inside `BenchmarksView.tsx` replacing the `0.2.5` placeholder!):
  1. **Local Data Sources strip:** honest chips showing every scanned store on this device (`available` + sample count + date span, or `absent` / `error`).
  2. **Filters & Refresh:** `ui/select.tsx` for Source, Time Range (`All`, `7d`, `30d`, `90d`), Heatmap Metric (`429 / Error %`, `Median Duration`, `Tokens/s`, `Samples`), Model search, Refresh button.
  3. **Best Hours & Congested Hours cards:** cross-harness recommendations (`sampleCount >= 3`, honest `"Need ≥ 3 samples per hour"` otherwise) — highlights when the *same upstream model* stalls across multiple harnesses!
  4. **24-Hour Local-Timezone Heatmap:** rows = normalized models (or source+model), columns = hours `00`–`23` in user's local timezone; OKLCH `--chart-*` / `--destructive` / `--warning` / `--success` coloring; empty cells strictly **`—`**; rich hover `title` tooltip with exact `samples / ok / 429 / timeout / p50 / tok/s`.
  5. **Per-Source / Model Leaderboard table:** sortable, showing `source`, `provider`, `model`, `samples`, `ok%`, `429%`, `timeout%`, `p50` / `p95` duration, `TTFT`, `think`, `tok/s`, `input`, `output`, `reasoning`, `cache read/write`, `cost` — honest `—` for nulls.
- Keep `BenchmarksView.tsx` tabs intact (`Leaderboard`, `Suggestions`, `Live: Artificial Analysis`, `Local Runs`).

---

## 4. Verification Gate (Mandatory)

1. Unit tests with **synthetic temp DBs & temp JSONL files only** (zero real `~/.bb`/`~/.t3`/`~/.noodlecup` mutation!):
   - `packages/domain/src/local-benchmarks.test.ts` (status classification, model normalization, percentiles, 24h local-tz bucketing, empty cells `null`, `>= 3`-sample advice threshold, cross-harness rollup).
   - `packages/db/src/local-benchmark-reader.test.ts` (read-only synthetic DBs for `bb_agent_metrics`, `bb`, `t3`, `opencode`, `noodlecup`; verifies zero prose leaked & graceful missing/corrupt DB handling).
   - `apps/server/src/runtime/local-benchmark-service.test.ts` & `local-benchmark-routes.test.ts` (Codex subset subtraction, Claude `message.id` deduplication, Pi usage extraction, TTL cache + refresh, route params, honest absent/error sources).
2. Static audits: **zero hardcoded hex colors**, **zero native `<select>`**, **zero SQL outside `packages/db/`**, **zero writes to external DBs**, **zero edits to `migrations.ts` / `schema.ts`**.
3. Full gate: `pnpm -r build && pnpm -r typecheck && pnpm test` — report exact file list, build/typecheck/test counts, and any pre-existing flakes honestly (`subagent-service.test.ts` verified in isolation if it trips).
4. Do **not** commit or push; leave edits cleanly in the worktree.
