# Usage module — exact wireframe layout + real Thinking/Cache-read breakdown

Branch: `t3/rebuild-usage-module-to-exact-wireframe`
Supersedes the analytics layout of `docs/usage-module-t3-popup-blueprint.md`
(data pipeline + honesty rules stay; the Tokens/Cost tab layout is rebuilt to
the user's `ussage_UI.png` wireframe). Companion to
`docs/fix-usage-data-visibility-blueprint.md` (local harness scanning).

## 1. Goal

Rebuild the Usage module (Tokens/Cost tabs) to the exact spatial hierarchy of
the user's `ussage_UI.png` wireframe, and surface the REAL per-turn
`Thinking / Input / Cache read / Output` token mix that Pi and OpenCode
already record on disk. Limits tab (Quotas + Thread Context + Browser Agent)
is preserved bit-for-bit.

### Verified real fields on this host (read-only inspection, 2026-12)

| Source | Field path | Notes |
|---|---|---|
| Pi `~/.pi/agent/sessions/**/*.jsonl` | `message.usage.{input, output, cacheRead, cacheWrite, reasoning, totalTokens, cost.*}` | `totalTokens == input+output+cacheRead+cacheWrite` (verified); `reasoning` is reported separately (subset of output in Anthropic-style harnesses) |
| OpenCode `~/.local/share/opencode/opencode.db` | `session_v2.tokens_{input,output,reasoning,cache_read,cache_write}`; per-message `data.tokens.{input, output, reasoning, cache.{read, write}}` | columns verified via `PRAGMA table_info(session_v2)` |
| Antigravity `transcript.jsonl` | `input_tokens`, `output_tokens` only | `reasoningTokens`/`cacheReadTokens`/`costUsd` stay honest `null` |

## 2. Wireframe zones (exact)

```text
+-------------------------------------------------------------------------+
| Usage   [24h|1d|3d|7d|30d] [All|Noodlecup|Local] [Token|Cost] [Limits]  |
|         [provider Select] [⟳ Refresh]                                   |
+----------------------------+--------------------------------------------+
| Row 1  lg:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)]                    |
|  UsageHeroCard (LEFT ~36%) | AreaChart card (RIGHT ~64%, h-240)         |
|  Total tokens / cost hero  | UsageTrendChart / UsageCostChart           |
|  + Top 3 providers         |                                            |
+----------------------------+--------------------------------------------+
| Row 2  same grid                                                         |
|  UsageQuickOverview (LEFT) | UsageHeatmap (RIGHT, day×hour + legend)    |
+----------------------------+--------------------------------------------+
| Row 3  FULL-WIDTH UsageTokenMixBar                                      |
|  Thinking / Input / Cache read / Output segmented strip + legend        |
|  (Cost mode: honest provider cost-share strip — no fake USD splits)     |
+-------------------------------------------------------------------------+
| Row 4  FULL-WIDTH UsageBreakdownTable (By Thread/Model/Provider)        |
+-------------------------------------------------------------------------+
```

- Header: compact `Usage` title (no paragraph). Right side keeps timeline
  pills, source pills, adds a prominent **Token/Cost** segmented pill and a
  **Limits** toggle pill (Limits renders the existing QuotaCards +
  ContextTable + BrowserUsageStrip + KPI strip unchanged — zero feature loss).
  Provider `Select` + Refresh (`aria-busy`) stay.
- Rows 1–2 stack to a single column below `lg`.
- The old `UsageKpiStrip` (tokens/cost) and the `UsageProviderMetrics`
  section are replaced by the hero card (top-3 providers) + quick overview;
  `UsageProviderMetrics.tsx` is deleted (no other references; per-provider
  detail lives in the full breakdown's By Provider tab).

## 3. Data wiring (additive, backwards-compatible, zero SQL outside `packages/db/`)

1. `packages/domain/src/schemas.ts` — `UsageOverallTotalsSchema` gains
   `reasoningTokens?`, `cacheReadTokens?`, `cacheWriteTokens?`
   (`z.number().nullable().optional()`); `events.ts` usage event gains the
   same three optional fields so imported sessions can persist them.
2. `packages/db/src/external-session-reader.ts` — OpenCode reader passes
   through `tokens_reasoning`/`tokens_cache_read`/`tokens_cache_write`
   (session level, conditional on column presence) and per-message
   `tokens.reasoning` / `tokens.cache.read` / `tokens.cache.write`.
   Synthetic test fixture extended (SQL stays in `packages/db`).
3. `apps/server/.../pi-parser.ts` — extracts `reasoning`, `cacheRead`,
   `cacheWrite` from `message.usage`; `opencode-parser.ts` passes the reader
   fields into `ImportedMessage.usage`; `types.ts` widens the usage shape.
4. `apps/server/.../importer.ts` — persists the three fields into the usage
   event payload only when the source actually reported them.
5. `apps/server/.../usage-scan.ts` — `LocalUsageEvent` carries the fields;
   Pi/OpenCode fill them; **Antigravity stays `null`**;
   `mergeUsageSummaries` aggregates them into `summary.overall` with the
   `addNullable` rule (no reporter anywhere → `null`, never 0).
6. `packages/db/src/repositories.ts` — `summarizeUsage()` sums the payload
   fields when present (else `null`) into `overall`.

`totalTokens` semantics are unchanged (`input + output`): the mix bar's
denominator is the sum of the four *reported* categories and is labelled as
such — cache read is additive on top of input, so the mix can exceed the
hero total honestly.

## 4. Pure helpers + components (apps/console)

`lib/usageAnalytics.ts` (colocated tests):

- `TOKEN_MIX_SEGMENT_COLORS` — OKLCH token strings only:
  Thinking `var(--warning)`, Input `var(--primary)`,
  Cache read `color-mix(in oklch, var(--primary) 45%, var(--muted-foreground))`,
  Output `var(--success)`.
- `buildTokenMixSegments(overall)` — four segments; `null` segments render
  "—"/"not reported" and are excluded from the share denominator;
  zero-division safe.
- `buildCostMixSegments(byProvider)` — Cost-mode strip: provider cost share
  (top 6 + honest "Other (N)"); never fabricates per-token USD splits.
- `topProviders(rows, limit = 3, metric)` — sorted desc, nulls last;
  returns `{ top, remaining }` for the "+N more in breakdown" note.
- `computeQuickOverviewStats(summary, metric, filterProfileId)` — pre-formatted
  honest stat strings: Tokens mode → Active threads, Turns, Avg tokens/turn,
  Avg tokens/active day, Peak day, Providers; Cost mode → Active threads,
  Turns, Avg cost/thread, Avg cost/turn, Peak day, Reporting cost X/Y.
- `peakDay(summary, metric)` + `countActiveDays(heatmap)` — real day×hour
  derivations (day with the largest reported metric; distinct active days).

New components: `UsageHeroCard.tsx`, `UsageQuickOverview.tsx`,
`UsageTokenMixBar.tsx` — zinc tokens only, zero hardcoded hex, no native
`<select>`. Reused as-is: `UsageTrendChart`, `UsageHeatmap`,
`UsageBreakdownTable`, `QuotaCards`, `ContextTable`, `BrowserUsageStrip`,
`ProviderIcon`, `formatTokens`, `formatCostUsd`, `Select`, `Button`.

## 5. Honesty invariants (unchanged, restated)

- `null` stays `null` → rendered `"—"` + "not reported" note; never 0.
- Antigravity `reasoningTokens`/`cacheReadTokens`/`costUsd` stay `null`.
- Empty windows keep the `eventCount === 0 → 0` baseline + `null` gap rule.
- No fabricated IDs/counts; estimates keep `~` (none introduced here).

## 6. Verification gates

`pnpm -r build`, `pnpm -r typecheck`, `pnpm test`, console build, static
checks (no hex in touched files, no `<select>`, no SQL outside `packages/db`),
clean commit on the worktree branch.


## Update: Multi-Provider Area Charts (Tokens & Cost)
- Both **Token usage trend** and **Cost trend** `AreaChart`s plot **one smooth filled series per used provider** (replacing Input/Output on the token chart).
- Additive optional `UsageBucketSchema.byProvider: Record<string, { totalTokens, costUsd, eventCount }>` keyed by `profileId`:
  - `packages/db/src/repositories.ts` (`summarizeUsage()`) accumulates per-bucket `byProvider[profileId]`.
  - `apps/server/src/runtime/session-import/usage-scan.ts` (`mergeUsageSummaries()`) clones Noodlecup `byProvider` and merges non-imported local events per provider per bucket.
- Pure helper `buildProviderSeries(buckets, providers, metric, filterProfileId?)` in `apps/console/src/lib/usageAnalytics.ts` assigns deterministic OKLCH CSS token colors (zero hardcoded hex), keeps honest `0` baseline when a bucket/provider has `eventCount === 0`, and keeps `null` gaps when `eventCount > 0` with unreported metric.
- Compact inline legend lists every plotted provider with its swatch color.
