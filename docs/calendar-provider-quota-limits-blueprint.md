# Calendar — Weekly Provider Quota Ranges, Limits & Filters Blueprint

> **Status:** Active blueprint — ready for execution (`pi_2` / `nvidia/z-ai/glm-5.3-flash`, `thinking: high`)  
> **Base commit:** `main` @ `6a4e624`  
> **Scope:** Display each available provider/profile's **weekly time range and remaining limit** directly inside the **Calendar** module (as reset markers on the grid/month/agenda views + a compact Weekly Provider Limits strip) with **fully data-driven filters** — **zero DB migrations**, **zero server changes**, **zero hardcoded providers**, and **zero duplication** of existing quota/calendar helpers.

---

## 1. Goals, Non-Goals & Core Invariants

### Goals
1. **Weekly time range & limit per available provider on the Calendar:**
   - Default Calendar view or toggle surfaces each available provider/profile's **weekly quota window** (`leftPct` / `usedPct`, `resetsAt`, derived weekly window start `resetsAt - 7d` when `windowKind === "weekly"` — clearly flagged as derived from the 7-day reset boundary, never fabricated when `resetsAt` is null!), exact reset marker on the day/time grid, month cells, and agenda view, plus a compact summary strip above the Calendar view.
2. **Data-driven filters (zero hardcoding):**
   - Derive **every** filter option from live `moduleCtx.profiles` and parsed quota snapshots (`quotaSummary.ts`):
     - `Show provider limits` toggle (`showQuotas`, default `true`) alongside existing `showEvents` & `showSchedules` in `CalendarNavSlot`.
     - **Provider filter** (`providerFilter: string | null`): `All providers` + unique `harnessId` values actually present in `moduleCtx.profiles` (using real display labels / brand icons if already available — zero hardcoded provider lists).
     - **Account / profile filter** (`profileFilter: string | null`): `All accounts` + matching profiles (name + masked `accountLabel` via existing `quotaSummary.ts` masking helper if present).
     - **Window filter** (`quotaWindowFilter: "weekly" | "all" | string`): defaults to **`"weekly"`** so weekly limits stay front-and-center as requested; also offers `"all"` and every distinct real window key present in live snapshots (`session`, provider-named windows like `monthly`, etc.).
     - **Limit tier filter** (`quotaToneFilter: "all" | "blue" | "yellow" | "red"`): reuses existing `quotaRemainingTone(leftPct)` thresholds (`≥40%`, `10–40%`, `≤10%`).
     - Optional **Clear filters** action when any quota filter differs from default.
3. **Honest display (mandatory):**
   - Only read real structured fields from `moduleCtx.profiles` via `quotaSummary.ts` (`harnessId`, `profileId`, `profileName`, `accountLabel`, `planLabel`, `windowKind`, `windowId`, `window`, `group`, `windowLabel`, `usedPct`, `leftPct`, `resetsAt`, `resetMs`, `countdown`, `summary`).
   - If a profile reports **no quota snapshot**, **no weekly window**, or **`resetsAt === null`**, show an honest muted `"—"` / `"No reset timestamp"` state in the strip — **never** fabricate a reset date, remaining %, or window!
   - If a weekly window has a valid `resetsAt` (`resetMs`), the derived 7-day range `[resetMs - 7 * 86_400_000, resetMs]` is labeled clearly as derived from `resetsAt` (e.g. tooltip/subtitle `"7d window ending at reset"`).
4. **UI tokens & primitives (strict):**
   - **Zero hardcoded hex colors** — use OKLCH CSS tokens (`--foreground`, `--muted-foreground`, `--surface-raised`, `--border`, `--primary`, `--chart-primary`, `--chart-warning`, `--chart-destructive`, `--chart-muted`).
   - **Zero native `<select>`** — reuse `apps/console/src/components/ui/select.tsx`.
   - Reuse existing `Badge`, `Button`, `Switch` (if appropriate), `cn`, and monochrome `lucide-react` icons (official provider brand logos stay full-color if reused).

### Non-Goals
- No DB migrations, no server route changes, no fake/mock quota data.
- No drag-to-reschedule provider resets (provider resets are read-only markers!).
- Do **not** touch `docs/code-symbol-index-mcp-blueprint.md`, Plan A/B wiring, `mobile` (`c2cf985`), or `e4d1c47`.
- Do **not** implement the full `0.2.5` Brainstorm Canvas / task bin-packer / 24h TTFT heatmap (`docs/brainstorm-quota-benchmark-blueprint.md`).

---

## 2. Existing Building Blocks to Reuse (Zero Duplication)

- **`apps/console/src/lib/quotaSummary.ts`** (`+ quotaSummary.test.ts`):
  - Reuse `buildAccumulatedLimits(profiles, nowMs)` (or its exported entry builder — check actual exports in `quotaSummary.ts` before editing!), `QuotaAccountEntry`, `QuotaWindowKind`, `QuotaTone`, `quotaRemainingTone`, `formatResetCountdown`, and privacy-masking helpers (e.g. `maskEmail` if exported).
- **`apps/console/src/modules/types.ts`:**
  - `moduleCtx.profiles: ProfileRecord[]` is **already available** inside `CalendarModuleProvider` — zero extra network fetches!
- **`apps/console/src/lib/calendar.ts`:**
  - Reuse `dateKeyInZone`, `formatDateInZone`, `formatTimeInZone`, `todayDateKeyInZone`, `buildWeekDays`.
- **`apps/console/src/components/ui/select.tsx`:**
  - Reuse `Select`, `SelectContent`, `SelectItem`, `SelectTrigger`, `SelectValue`, `toSelectItems`.
- **`apps/console/src/components/modules/usage/QuotaCards.tsx` / `AccumulatedLimitsView.tsx`:**
  - Check existing bar/tone CSS classes so Calendar quota bars match Usage → Limits visually (no conflicting color scales!).

---

## 3. Pure Helper Design (`apps/console/src/lib/calendarQuota.ts` + `.test.ts`)

React-free, DOM-free, fetch-free pure module:

1. **Types:**
   - `CalendarQuotaFilters`: `{ showQuotas: boolean; providerFilter: string | null; profileFilter: string | null; windowFilter: string; toneFilter: "all" | "blue" | "yellow" | "red" }` (default: `{ showQuotas: true, providerFilter: null, profileFilter: null, windowFilter: "weekly", toneFilter: "all" }`).
   - `CalendarQuotaItem`: wraps a `QuotaAccountEntry` with calendar positioning:
     - `id: string` (`${entry.profileId}:${entry.windowId}:${entry.group ?? ""}:${entry.resetsAt ?? "none"}`)
     - `entry: QuotaAccountEntry`
     - `tone: QuotaTone`
     - `windowStartMs: number | null` (for `windowKind === "weekly"` and finite `resetMs`: `resetMs - 7 * 86_400_000`; else `null`)
     - `windowEndMs: number | null` (`resetMs`)
     - `resetDateKey: string | null` (`dateKeyInZone(resetMs, timezone)` when `resetMs !== null`)
     - `rangeLabel: string | null` (formatted window range e.g. `Dec 24 – Dec 31` when `windowStartMs` & `windowEndMs` exist, in active `timezone`)
2. **Functions:**
   - `buildCalendarQuotaItems(profiles: readonly ProfileRecord[], timezone: string, nowMs?: number): CalendarQuotaItem[]`
     - Reads real entries from `quotaSummary.ts` (never duplicates `classifyQuotaWindow` or `parseQuota`).
     - Handles zero profiles, profiles with no quota data, and entries with missing `resetsAt` honestly.
   - `extractQuotaFilterOptions(items: readonly CalendarQuotaItem[], profiles: readonly ProfileRecord[])`
     - Returns live unique `{ providers, accounts, windows }` sorted deterministically — **zero hardcoded provider or window lists**.
   - `filterCalendarQuotaItems(items: readonly CalendarQuotaItem[], filters: CalendarQuotaFilters): CalendarQuotaItem[]`
     - When `!filters.showQuotas`, returns `[]`.
     - Applies provider, profile, window (`"all"` matches everything; `"weekly"` matches `windowKind === "weekly"`; otherwise matches exact `windowKey` / `windowKind` / `window`), and tone (`"all"` or exact `tone`).
   - `quotaItemsInDateRange(items: readonly CalendarQuotaItem[], fromKey: string, toKey: string, timezone: string): CalendarQuotaItem[]`
     - Includes items whose `resetDateKey` falls in `[fromKey, toKey]` OR whose derived weekly range `[windowStartMs, windowEndMs]` overlaps `[fromKey, toKey]` (so weekly capacity bars stay visible across every day of the active week/month view!).
   - `quotaItemsForDateKey(items: readonly CalendarQuotaItem[], dateKey: string): CalendarQuotaItem[]`
     - Returns reset markers occurring strictly on `dateKey` (sorted by `resetMs` asc, then `leftPct` asc).
   - `hasActiveQuotaFilters(filters: CalendarQuotaFilters): boolean`

---

## 4. UI Design (`apps/console/src/components/modules/`)

1. **`CalendarModule.tsx`:**
   - Extend `CalendarModuleState` with:
     - `quotaItems: CalendarQuotaItem[]` (all live filtered quota items from `moduleCtx.profiles`)
     - `quotaFilterOptions` (`providers`, `accounts`, `windows`)
     - `quotaFilters: CalendarQuotaFilters` + `setQuotaFilters` + `resetQuotaFilters`
   - Keep `CalendarModuleProvider` reacting to `moduleCtx.profiles` and `timezone` (plus a shared `nowMs` refreshed every 60s so countdowns stay live without spam).
   - Render the compact **`CalendarProviderLimitsStrip`** above the active view workspace when `quotaFilters.showQuotas` is true (collapsible or single horizontal scrollable row on narrow viewports so mobile `< 768px` works cleanly!).
2. **`calendar/CalendarProviderLimitsStrip.tsx`** (new small focused component):
   - Shows each filtered provider/profile card with:
     - Provider/profile name (plus masked account label / plan badge when reported)
     - Window label (`Weekly`, or actual `windowLabel`/`window`/`group`)
     - Honest remaining % (`49% left` or `—`), thin progress bar colored via `--chart-primary` / `--chart-warning` / `--chart-destructive` / `--muted-foreground`
     - Weekly time range (`rangeLabel` + reset time/countdown, or `"No reset timestamp"` when null)
     - Optional quick click: jumps `anchorKey` to `resetDateKey` when present!
   - Also renders **honest empty state** when `showQuotas` is true and no provider matches the active filters (e.g. `"No provider limits match these filters"` + Clear button).
3. **`calendar/CalendarNav.tsx`:**
   - Add a `Show provider limits` checkbox/toggle alongside `showEvents` & `showSchedules`.
   - When `showQuotas` is on, add compact data-driven `ui/select.tsx` filters:
     - **Provider** (`All providers` + live harnesses)
     - **Account** (`All accounts` + live profiles matching selected provider)
     - **Window** (`Weekly limits` default, `All windows`, + any live non-weekly windows)
     - **Status** (`All statuses`, `Healthy ≥40%`, `Warning 10–40%`, `Low ≤10%`)
     - `Reset` button when `hasActiveQuotaFilters(quotaFilters)` is true.
   - Keep all styling strictly on existing OKLCH zinc tokens & `--radius`; responsive/scrollable inside the nav column.
4. **Calendar views (read-only quota reset markers):**
   - **`CalendarMonthView.tsx`:** show compact reset chips (tone dot + short profile/provider name + `left%`) on cells matching `resetDateKey`, respecting the cell's overflow behavior (click jumps/focuses or shows native `title` tooltip with full `group`, `rangeLabel`, `resetsAt`, `summary`).
   - **`CalendarTimeGrid.tsx` (Week & Day views):** render subtle read-only horizontal reset marker lines/badges at the exact `resetsAt` time slot on `resetDateKey`, plus a compact top-row indicator bar showing which weekly provider windows span each displayed day (derived from `[windowStartMs, windowEndMs]`).
   - **`CalendarAgendaView.tsx`:** interleave reset markers chronologically alongside events/schedules inside the agenda window, clearly badged as `Limit reset` (read-only, tone-colored dot, `left%`, `rangeLabel`).

---

## 5. Verification Gate (Mandatory)

1. **`apps/console/src/lib/calendarQuota.test.ts`:**
   - Weekly 7-day range derivation (`resetMs - 7d` → `resetMs`), null `resetsAt` stays `null` (never fabricated).
   - Data-driven filter options (zero hardcoded providers; handles custom provider-named windows).
   - Filtering by `showQuotas`, `providerFilter`, `profileFilter`, `windowFilter` (`"weekly"` / `"all"` / custom), and `toneFilter` (`blue` / `yellow` / `red`).
   - Date-range overlap (`quotaItemsInDateRange`) and exact-day marker lookup (`quotaItemsForDateKey`).
   - Missing/empty quota snapshots handled cleanly.
2. **Existing tests still pass** (`calendar.test.ts`, `quotaSummary.test.ts`, etc.).
3. **Full gate:** `pnpm -r build && pnpm -r typecheck && pnpm test`. Report exact file list, build/typecheck/test counts, and any pre-existing flakes honestly (`subagent-service.test.ts` verified in isolation if it trips).
4. **No hardcoded hex colors, no native `<select>`, no DB/server edits, no commits or pushes.**
