# Usage Module — T3 Code Popup Experience Blueprint

Replicates T3 Code's rich Usage popup inside Noodlecup's Usage module, backed
by REAL persisted harness `usage` events from SQLite. Zero fabricated numbers:
every field a harness did not report stays `null` (rendered `"—"` / "Not
reported"); genuinely estimated values keep the `~` prefix.

## 1. Data source & contract

- Existing tables only — **no migration**: `thread_events` (`type='usage'`,
  payload `{ inputTokens?, outputTokens?, costUsd? }`), `threads`, `profiles`
  (`quota_snapshot_json`), `thread_sessions`.
- All SQL lives in `packages/db/src/repositories.ts`
  (`ThreadEventsRepository.summarizeUsage`). Pure, SQL-free window/bucket
  math lives in `packages/db/src/usage-window.ts` (exported from
  `packages/db`), shared by the server route so window computation is never
  duplicated.

### Shared domain contract (`packages/domain/src/schemas.ts`)

- `UsageRangeSchema = "24h" | "1d" | "3d" | "7d" | "30d"`.
- Window semantics (all with `tzOffsetMin` = minutes EAST of UTC, JS-style
  `tzOffsetMin = -new Date().getTimezoneOffset()` from the client; server
  default = its own local offset):
  - `24h` — rolling `[now-24h, now]`, **hourly** buckets.
  - `1d` — today: local calendar day `[localMidnight, now]`, **hourly** buckets.
  - `3d` / `7d` / `30d` — last 3/7/30 local calendar days incl. today,
    **daily** buckets, from local midnight.
- `UsageSummarySchema`:
  - `range`, `sinceMs`, `untilMs`, `tzOffsetMin`, `granularity: "hour"|"day"`.
  - `overall`: `{ inputTokens, outputTokens, totalTokens, costUsd, eventCount,
    threadCount, providerCount }` — token/cost fields `null` when no event in
    the window reported them; counts are honest row counts (`0` when empty).
  - `buckets[]`: `{ key, label, startMs, endMs, inputTokens, outputTokens,
    costUsd, eventCount }` — real time-series across the window; bucket sums
    equal overall sums.
  - `heatmap`: `{ rows[]: { dayIndex, dateKey, label, weekday }, cells[]: {
    dayIndex, hour(0-23), eventCount, inputTokens, outputTokens, totalTokens,
    costUsd } }` — real day×hour grid derived from persisted event timestamps;
    cell event counts sum to `overall.eventCount`.
  - `byProvider[]`: grouped by `profileId` carrying `profileName`,
    `harnessId`, `accountLabel`, `planLabel`, token/cost totals, `eventCount`,
    `threadCount`.
  - `byModel[]`: grouped by `(model, harnessId)`; `model: null` when unset
    (UI shows "unknown" — never invented).
  - `byThread[]`: `{ threadId, title, projectId, profileId, harnessId, model,
    inputTokens, outputTokens, totalTokens, costUsd, eventCount, lastEventAt }`.

## 2. Backend seam

- `packages/db`: `computeUsageWindow(range, nowMs, tzOffsetMin)` (pure) +
  `ThreadEventsRepository.summarizeUsage({ sinceMs, untilMs, range,
  tzOffsetMin?, nowMs? })`. One windowed SQL query joins
  `thread_events → threads → profiles`; JSON payload parsing mirrors the
  existing honest `aggregateUsage()` numeric rules (finite, non-negative,
  otherwise skipped/null).
- `apps/server`: `GET /api/usage/summary?range=…&tzOffsetMin=…` — validates
  `range` (400 on unknown) and `tzOffsetMin` integer within ±840 (400), then
  delegates to the repository. Existing `/api/threads/:id/stats` and
  `/api/browser/usage` untouched.
- `apps/console/src/api.ts`: `api.usageSummary(range, tzOffsetMin?)` via
  `optionalReq` (graceful degradation on older servers).

## 3. Console UI (`apps/console`)

Pure helpers in `src/lib/usageAnalytics.ts` (+ colocated tests): range
metadata/labels/tooltips, heatmap intensity tiers (5 levels), zero-safe share
percent, null-vs-zero-vs-`~`-estimated formatting, breakdown sorting &
filtering, empty-window detection.

`components/modules/UsageView.tsx` keeps its `UsageViewProps` contract and
composes focused subcomponents under `components/modules/usage/`:

- Header: title + honest subtitle ("Persisted harness session metrics"),
  timeline segmented control (`24h · 1d · 3d · 7d · 30d`, tooltips explain
  rolling vs calendar windows), Refresh (`aria-busy`), provider `Select`
  filter (never native `<select>`).
- Three tabs (`role="tablist"`/`role="tab"`/`aria-selected`, arrow-key
  navigation): **Tokens**, **Cost**, **Limits**.
- Tokens tab: KPI strip (total/input/output tokens, active threads/turns) →
  quick overview row (stacked Input/Output trend `AreaChart` + reusable
  `UsageHeatmap`) → provider metrics (cards with share bars + horizontal
  share `BarChart`) → full breakdown table (By Thread / By Model / By
  Provider, search + sortable columns, thread rows open the thread).
- Cost tab: KPI strip (reported cost, avg cost/thread, avg cost/turn,
  providers reporting cost `X / Y`) → cost trend chart + cost-intensity
  heatmap (same component, cost metric) → provider cost cards + chart →
  breakdown table with an honest note that unreported USD stays blank.
- Limits tab: KPI strip (quota-reporting providers, highest quota,
  context-reported/estimated/unknown thread counts) → provider account &
  quota grid (reuses `parseQuota`, existing `QuotaCards`) → thread context
  table (reuses `ContextDonut`, `~` estimates, rows open thread) → browser
  agent strip (`api.browserUsage()`).
- Empty state: when zero usage events exist in the window, an honest notice
  (no fake charts) plus jump buttons to `7d`/`30d` **only when data exists
  there** (verified by fetching those summaries).

### Visual rules

- Recharts lazy-loaded (same dynamic-import pattern as `ChartBlock`);
  strokes/fills/tooltips use `var(--primary)`, `var(--success)`,
  `var(--warning)`, `var(--muted-foreground)`, `var(--border-hairline)`,
  `var(--popover)`, `var(--surface-recessed)` — **zero hardcoded hex**.
- Heatmap: 5 intensity levels = `color-mix(in oklch, var(--primary) N%,
  transparent)` steps over `var(--surface-recessed)`; hover tooltip with exact
  date/hour, turns, tokens.
- Existing quota/context/browser sections are extracted (not duplicated) into
  `usage/QuotaCards.tsx`, `usage/ContextTable.tsx`,
  `usage/BrowserUsageStrip.tsx` and reused by the Limits tab.

## 4. Tests

- `packages/db/src/db.test.ts`: `summarizeUsage` over all 5 ranges with real
  inserted events — window filtering, honest `null`s, partial payloads
  (inputTokens present + costUsd null), provider/model/thread grouping,
  bucket sums == overall sums, heatmap cells == total event count.
- `apps/server/src/server.test.ts`: `GET /api/usage/summary` 200 for all
  ranges with exact structure; invalid `range` → 400.
- `apps/console/src/lib/usageAnalytics.test.ts`: range metadata, formatting
  (null/zero/estimated), intensity tiers, sorting/filtering, share
  zero-division, empty-window detection.

## 5. Verification gates

`pnpm -r build`, `pnpm -r typecheck`, `pnpm test` all green; console build
exit 0; static checks: zero hardcoded hex in new/modified files, zero native
`<select>`, zero SQL outside `packages/db/`; clean commit on the worktree
branch (no push/merge).