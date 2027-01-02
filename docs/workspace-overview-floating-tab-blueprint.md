# Workspace Floating Overview Tab Blueprint

**Status:** Active (Phase 1 — Floating Panel Next to Pi View)  
**Scope:** `apps/console` only (reuses existing `@noodlecup/server` endpoints — zero DB migrations, zero server changes, zero mobile changes)

---

## 1. Goal

Add a compact, floating **Overview** trigger and popover panel right beside the existing **Pi View** toggle in the workspace timeline (`apps/console/src/components/Timeline.tsx`), giving instant, honest visibility into:
- **Services & Processes** (managed services, running processes, PID/RSS/CPU, ports when reported, quick Start/Stop/Restart)
- **Scheduled Tasks** (status, schedule label, next/last run, quick Run now)
- **Subagents** (active thread's subagent tree/counts, status, click-to-open)
- **Quick Overview** (2×2 summary strip + active thread turns/tokens/cache%/errors + relay health)

> **Phase 2 (deferred):** `MIGRATION_022_SQL` `egress_events` network/origin log, host-wide listening-ports scanner (`ss -tunp`), and a dedicated top-level Monitor module with full latency waterfalls & file-mutation audit.

---

## 2. Placement & UX

- Located inside the existing floating top-right overlay in `apps/console/src/components/Timeline.tsx` (`absolute top-2.5 right-4 z-10 flex items-center gap-1.5`), immediately to the **left** of the **Pi View** button.
- Always rendered even when `rawEvents` is absent (move the overlay container outside `{rawEvents ? ... : null}`, keeping the Pi View button gated on `rawEvents`).
- **Trigger pill:**
  - Compact floating button matching the Pi View pill aesthetic (`backdrop-blur-sm`, `rounded-md`, `border-[var(--border)]`, `bg-[var(--surface-raised)]`, `text-[11px] font-medium`).
  - Icon (`Activity` or `Layers`) + `"Overview"` label + compact real-data badge when something is active/errored (e.g. active count in `text-[var(--primary)]`, error count in `text-[var(--destructive-text)]`).
- **Floating popover (`Popover` / `PopoverContent`, `side="bottom"`, `align="end"`, `w-[380px] max-w-[calc(100vw-2rem)]`):**
  - Header: title `"Workspace Overview"`, refresh button (`RefreshCw`), last-updated timestamp.
  - Segmented tab row: **`Overview`** · **`Services`** · **`Tasks`** · **`Subagents`** (each shows live count pill when `> 0`).
  - Body: scrollable `max-h-[420px]`.
  - **Strict 3-tone OKLCH zinc** tokens only (`--surface-raised`, `--surface-recessed`, `--surface-selected`, `--border`, `--border-hairline`, `--foreground`, `--muted-foreground`, `--subtle-foreground`, `--primary`, `--success-text`, `--warning-text`, `--destructive-text`). **Zero hardcoded hex colors, zero native `<select>`, zero `window.confirm`.**

---

## 3. Data Fetching & Zero-Waste Polling

- **Fetch only when open:** When the popover opens (or `threadId` changes while open, or user clicks Refresh), run `Promise.allSettled` across existing API helpers:
  - `api.listServices()` (`GET /api/services`)
  - `api.listProcesses()` (`GET /api/processes`)
  - `api.listSchedules()` (`GET /api/schedules`)
  - `api.listSubagents(threadId)` (`GET /api/threads/:id/subagents`, only when `threadId` is non-null)
  - `api.threadStats(threadId)` (`GET /api/threads/:id/stats`, only when `threadId` is non-null)
  - `api.relayStatus()` (`GET /api/relay/status`)
- **Polling:** Poll every `5_000 ms` **only while open** (paused immediately when closed or `document.visibilityState === "hidden"`).
- **Per-section fault isolation:** If one endpoint fails or returns `null`, keep other sections populated and show a calm inline error note for that section only.
- **No fabricated numbers:** Unknown metrics remain `null` and render as `"—"` (never `0`).

---

## 4. Module Layout & Reuse (Zero Duplication)

1. **`apps/console/src/lib/workspaceOverview.ts`** (pure, React-free helper) + colocated **`workspaceOverview.test.ts`**:
   - Types for the aggregated snapshot (`WorkspaceOverviewSnapshot`, `OverviewTabId`).
   - `summarizeWorkspaceOverview(snapshot)`: computes honest counts:
     - `servicesRunning`, `servicesTotal`, `servicesErrored`
     - `processesCount`, `processesRssBytes` (`number | null` — `null` if no process reports RSS)
     - `tasksEnabled`, `tasksTotal`, `tasksErrored`
     - `subagentsRunning`, `subagentsErrored`, `subagentsTotal` (delegating to `countSubagentsByStatus` in `apps/console/src/lib/subagents.ts`!)
     - `activeBadgeCount`, `hasError`
   - `computeCacheHitPct(stats)`: returns rounded integer `0..100` when `inputTokens > 0` and `cacheReadTokens` is a finite number, else `null`.
   - `formatRelativeTimeShort(ts, now)`: compact label for last/next run times.
2. **`apps/console/src/components/WorkspaceOverviewPopover.tsx`**:
   - Self-contained floating trigger + `PopoverContent` with the 4 tabs (`Overview`, `Services`, `Tasks`, `Subagents`).
   - Reuses existing shared UI & helpers (inspect each before using to match exact signatures):
     - `Popover`, `PopoverTrigger`, `PopoverContent` (`./ui/popover.js`)
     - `StatusDot` (`./StatusDot.js`)
     - `apps/console/src/lib/processFormat.ts` (bytes/CPU/uptime formatting)
     - `apps/console/src/lib/cronLabel.ts` (cron description formatting)
     - `apps/console/src/lib/subagents.ts` (`buildSubagentTree`, `countSubagentsByStatus`)
     - `apps/console/src/lib/cn.ts`
   - Quick actions:
     - Services: Start / Stop / Restart (`api.startService`, `api.stopService`, `api.restartService`), refreshing snapshot after action.
     - Processes: two-click inline Kill confirm (`"Kill"` → `"Confirm?"`, auto-resets after `4s` — zero `window.confirm`) calling `api.killProcess(id)`.
     - Tasks: Run now (`api.runScheduleNow(id)`).
     - Subagents: click row to call `onOpenThread(subagent.id)` and close popover.
     - Thread card in Overview: shows real turn/message counts, input/cached/output tokens, cache hit %, and status from `api.threadStats(threadId)` + `threadStatus`.
3. **`apps/console/src/components/Timeline.tsx`**:
   - Minimal change: render `<WorkspaceOverviewPopover threadId={threadId ?? null} isRunning={Boolean(isRunning)} onOpenThread={onOpenThread} />` immediately to the left of the Pi View button inside the floating top-right overlay (keeping the overlay mounted even when `rawEvents` is undefined).

---

## 5. Verification Plan

1. Unit tests in `apps/console/src/lib/workspaceOverview.test.ts`:
   - `summarizeWorkspaceOverview` counts with empty, partial/`null`, running, and errored data (no fabricated zeros).
   - `computeCacheHitPct` with valid tokens, zero input, missing `cacheReadTokens`.
   - `formatRelativeTimeShort` past/future/null.
2. Check existing `Timeline` / console tests still pass.
3. Run:
   - `pnpm --filter @noodlecup/console build`
   - `pnpm --filter @noodlecup/console typecheck`
   - `pnpm exec vitest run apps/console/src/lib/workspaceOverview.test.ts` (and full `pnpm test` if quick).
