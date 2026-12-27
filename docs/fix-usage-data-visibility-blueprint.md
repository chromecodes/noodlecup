# Blueprint: Fix Usage Data Visibility

## Goal
Make real usage data from both Noodlecup sessions (SQLite `thread_events`) and existing local harness sessions (Pi `.jsonl`, OpenCode `opencode.db`, Antigravity `transcript.jsonl`) render clearly, honestly, and accurately across all tabs, timelines, charts, and heatmaps in the Usage module.

## Verified Root Causes
1. **Sparse/single-point `AreaChart` renders invisible (`UsageTrendChart.tsx`):**
   - Live `7d` buckets contain a single non-null day surrounded by `null` buckets.
   - `AreaChart` with `dot={false}` and default `connectNulls={false}` draws nothing for isolated non-null points.
2. **Heatmap only includes active days (`packages/db/src/repositories.ts` + `UsageHeatmap.tsx`):**
   - A `7d` window with events on 1 day returns only 1 row (14px tall) instead of the full calendar window.
   - Missing a compact `Less … More` intensity legend.
3. **Local harness session history is invisible to Usage:**
   - Existing Pi, OpenCode, and Antigravity sessions on disk are not included in `GET /api/usage/summary`.
   - Must remain strictly read-only, keep zero private message bodies in memory, and deduplicate against already-imported Noodlecup threads (`import:<source>:<externalId>`).
4. **Empty-window probe & error isolation (`UsageView.tsx`, `UsageBreakdownTable.tsx`):**
   - Empty-window probe only checked `7d`/`30d` (missing `24h`).
   - Tab bodies were not wrapped in `BlockErrorBoundary`.
   - Local (unimported) breakdown rows must not invoke `openThread(nonExistentId)`.

## Bridge Audit Findings (No Scope Creep)
- `packages/bridges/src/pi/index.ts`: `emitUsageDelta()` computes positive deltas from `get_session_stats` (`stats.tokens.input`, `stats.tokens.output`, `stats.cost` / `stats.cost.total`) and emits `{ type: "usage", ... }` cleanly with absent fields omitted.
- `packages/bridges/src/acp/client.ts`: `mapUsage()` reads `inputTokens`/`input_tokens`/`input`/`tokens.input`/`promptTokens`, `outputTokens`/`output_tokens`/`output`/`tokens.output`/`completionTokens`, and `costUsd`/`cost_usd`/`cost.total`/`cost.usd`/`cost` from `u.usage`, `params?.usage`, `meta?.usage`, deduplicating identical consecutive echoes via `lastUsageKey`. No dropped-field bug found in either handler.

## Design

### 1. Domain Schemas (`packages/domain/src/schemas.ts`)
- Add `UsageSourceFilterSchema = z.enum(["all", "noodlecup", "local"])`.
- Add `UsageOriginSchema = z.enum(["noodlecup", "local"])`.
- Add optional `origin` (`"noodlecup" | "local"`) to `UsageProviderRowSchema` and `UsageThreadRowSchema`.
- Add optional `source` (`UsageSourceFilter`) and `localScan` summary (`{ piSessions, opencodeSessions, antigravitySessions, dedupedImported, error }`) to `UsageSummarySchema`.
- All new fields are optional for full backwards compatibility.

### 2. Full Calendar Day-Row Padding (`packages/db/src/repositories.ts`)
- Add `threads.listImportedSessionKeys(): Set<string>` in `ThreadRepository` (SQL lives strictly in `packages/db/`).
- In `threadEvents.summarizeUsage()`, build `heatmap.rows` for every calendar day in the window:
  - For `3d`, `7d`, `30d`: all 3 / 7 / 30 local calendar days matching `buildBucketTemplates`.
  - For `24h` / `1d`: all local calendar days spanned by `[sinceMs, untilMs]` (capped at 30 days, oldest-to-newest).
  - Events attach to their matching row's `dayIndex` and `hour`; cell counts and token/cost totals remain exact sums of real events.

### 3. Read-Only Local Usage Aggregator (`apps/server/src/runtime/session-import/usage-scan.ts`)
- Pure read-only scanner reusing `discoverPiSessionFiles`/`parsePiSessionFile`, `scanOpencode`/`loadOpencodeSession`, and `discoverAntigravityTranscripts`/`parseAntigravityTranscriptFile`.
- Retains **only** numeric/metadata aggregates (`source`, `externalId`, safe `title`, `model`, `updatedAt`, and `{ at, inputTokens, outputTokens, costUsd, model }` usage points). **Zero** message bodies, thinking text, or tool outputs kept in memory.
- For OpenCode, uses per-message usage timestamps when present; if a session has session-level totals with no per-message usage, attaches the session totals at `updatedAt ?? createdAt` (never double-counted).
- For Antigravity, `costUsd` is always `null` (honest — Antigravity records no cost).
- In-memory TTL cache (60s, keyed by normalized roots) bypassed when `refresh=true`.
- `mergeUsageSummaries(noodlecup, localSessions, opts)`:
  - Filters out any local session whose `import:<source>:<externalId>` key is in `importedKeys` (zero double-counting).
  - Aggregates local usage events inside `[sinceMs, untilMs]` using shared `usage-window` helpers (`buildBucketTemplates`, `localDateKey`, `localHour`, `localDayLabel`, `localWeekday`).
  - Produces `source=noodlecup` (pure SQLite), `source=local` (local only, deduped against imported threads? For `source=local`, show all local disk sessions with honest `origin: "local"`), or `source=all` (Noodlecup + non-imported local sessions merged).
  - Wait: for `source=local`, keeping all local disk sessions honest avoids hiding a Pi session just because the user imported a copy into Noodlecup; for `source=all`, skipping imported keys guarantees **zero double-counting**.

### 4. Server Route (`apps/server/src/app.ts`)
- Extend `GET /api/usage/summary`:
  - `source`: `"all" | "noodlecup" | "local"` (default `"all"`; invalid → `400`).
  - `refresh`: `"0" | "1"` (optional; `"1"` bypasses 60s local-scan TTL cache).
- Keep all SQL inside `packages/db/`.

### 5. Console UI (`apps/console/src/`)
- `lib/usageAnalytics.ts`: add `USAGE_SOURCE_METAS`, `isLocalUsageThread(row)`, `probeRangeTargets(range)` (includes `24h`, `7d`, `30d`), and `formatCostTooltip(costUsd)`.
- `api.ts`: pass optional `source` and `refresh` params to `GET /api/usage/summary`.
- `UsageTrendChart.tsx`: keep Recharts **`AreaChart`** (matching T3 Code's smooth filled area aesthetic) and make sparse/single-point windows work honestly:
  - Use pure helpers `toTokenSeriesData(buckets)` / `toCostSeriesData(buckets)` in `lib/usageAnalytics.ts`: buckets with `eventCount === 0` plot at `0` (we genuinely know zero turns occurred — produces a crisp area peak instead of an invisible lone dot); buckets with `eventCount > 0` and `null` metric stay `null` (honest gap, never fabricated as `0`).
  - Render subtle SVG `<linearGradient>` fills using CSS tokens (`var(--primary)`, `var(--success)`, `var(--warning)` — zero hardcoded hex) and render visible dots on active/sparse non-null points (`> 0` or `activePoints <= 2`) so isolated points stay unmistakable.
  - In `UsageCostChart`, distinguish reported `$0.00` from unreported `null` (`"—"`).
- `UsageHeatmap.tsx`: render all padded rows (scrollable compact container for `30d` so height stays balanced) plus a `Less [][][][][] More` legend using `var(--surface-recessed)` and OKLCH `color-mix` tiers of `var(--primary)`.
- `UsageView.tsx`:
  - Add compact Source toggle (`All` · `Noodlecup` · `Local`) in header; default `all`.
  - Pass `refresh=1` when clicking Refresh.
  - Empty-window probe checks `24h`, `7d`, and `30d`.
  - Wrap each tab panel (`Tokens`, `Cost`, `Limits`) in `BlockErrorBoundary`.
  - Update honest subtitle to reflect local + SQLite source toggle.
- `UsageBreakdownTable.tsx`:
  - Show subtle `Local` / `Noodlecup` badge on thread & provider rows.
  - Only make rows clickable (`onOpenThread`) when `row.origin !== "local"` (local unimported sessions are calm non-link rows).

## Tests & Verification
1. `packages/db/src/db.test.ts`: full day-row padding in `heatmap.rows` for `3d`, `7d`, `30d` and exact cell sum reconciliation; `threads.listImportedSessionKeys()`.
2. `apps/server/src/runtime/session-import/usage-scan.test.ts`: synthetic Pi + OpenCode + Antigravity fixtures merged with Noodlecup summary, verifying zero double-counting of `import:<source>:<externalId>`, honest `null` cost on Antigravity, window filtering, zero message bodies stored, and TTL cache + refresh bypass.
3. `apps/server/src/server.test.ts`: `source=noodlecup` / `source=local` / `source=all` and invalid `source` → `400`.
4. `apps/console/src/lib/usageAnalytics.test.ts`: source metadata, `isLocalUsageThread`, `probeRangeTargets`, cost distinction.
5. `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`, `pnpm --filter @noodlecup/console build`.
6. Static checks: zero hardcoded hex in modified/new files, zero native `<select>`, zero SQL outside `packages/db/`.
7. Read-only smoke test against real local stores (counts only, zero message bodies/secrets).
