# Unified Updates & Accumulated Limits UI — Blueprint

Status: **In progress**  
Scope: `packages/domain`, `packages/bridges`, `apps/server`, `apps/console`

## 1. Goals

1. **Unified overall updater (Settings → Updates):**
   - Remove the separate manual **"Check versions"** button and per-harness **"Update"** row buttons.
   - Provide **one overall updater** (`Update all`) and an **automatic update check** driven by harness update notifications (on view load and window focus, persisted preference).
   - Keep version/update reporting strictly honest: never fabricate `updateAvailable` or remote registry versions when a harness has not emitted an update notice.
2. **Usage → Limits sub-tabs + accumulated limits + privacy toggle:**
   - Split the `Limits` view into two sub-tabs:
     - **Accumulated** (default): aggregated remaining capacity across all reporting accounts/harnesses, matching the concise card layout:
       ```text
       Session
       91% left
       ↻ +9% in 4h 27m

       Weekly
       51% left
       ↻ +9% in 4h 27m
       ```
       plus a compact per-account breakdown table.
     - **Accounts & Context**: preserves the existing KPI strip, `QuotaCards`, `ContextTable`, `BrowserUsageStrip`, and honesty note with privacy masking applied.
   - Add a **Hide / Show details** toggle (`EyeOff` / `Eye`, persisted in `localStorage`, default **hidden** for safe screen-sharing/screenshots) that masks emails, `accountLabel`, and any sensitive strings inside names/summaries.

## 2. Schema & Backend Changes (Zero DB Migrations)

- **`packages/domain/src/schemas.ts` & `packages/domain/src/bridge.ts`:**
  - Add optional `QuotaWindowSchema` (`id`, `label?`, `usedPct`, `resetsAt?`, `summary?`).
  - Add optional `windows?: QuotaWindow[]` to `QuotaSnapshotSchema` and `ProfileDiscoverySchema.quota`. Existing single-object snapshots remain 100% compatible.
- **`packages/bridges/src/antigravity/index.ts`:**
  - Preserve top-level `usedPct` / `resetsAt` / `summary` from the weekly bucket (backwards-compatible).
  - Also attach `windows` containing every real bucket from `agy usage --json` that has a numeric `remaining_fraction` (so both session and weekly windows surface whenever the CLI reports them).
- **`apps/server/src/runtime/harness-updater.ts`:**
  - Add pure `parseHarnessUpdateNotice(text)` to extract real update notices / target semvers emitted in CLI output (returns `null` when absent — never fabricates).
  - Maintain an ephemeral in-memory `HarnessUpdateNoticeStore` keyed by `harnessId`: populated when CLI output includes a real update notice and cleared on successful update.
  - Extend `HarnessVersionInfo` with optional `latestVersion: string | null`, `updateAvailable: boolean`, and `updateNotice: string | null`.
  - Add `updateAllHarnesses(deps?)` to sequentially update installed, updatable harnesses via `updateHarness` (reuses the nvm-prefix fix cleanly).
- **`apps/server/src/app.ts`:**
  - Keep `GET /api/harnesses/versions` and `POST /api/harnesses/:harnessId/update` compatible.
  - Add `POST /api/harnesses/update-all` returning `{ ok, results }` and recording an audit event.

## 3. Console Helpers (Pure, React-Free, Unit-Tested)

- **`apps/console/src/lib/prefs.ts`:**
  - `readAutoUpdateCheckPref()` / `writeAutoUpdateCheckPref()` (`noodlecup:auto-update-check`, default `true`).
  - `readLimitsPrivacyPref()` / `writeLimitsPrivacyPref()` (`noodlecup:limits-hide-sensitive`, default `true`).
- **`apps/console/src/lib/updates.ts` (+ `updates.test.ts`):**
  - `summarizeUpdates(harnesses)`: counts installed, updatable, notified, and update-available harnesses; produces honest overall status text.
- **`apps/console/src/lib/quotaSummary.ts` (+ `quotaSummary.test.ts`):**
  - `classifyQuotaWindow({ id, label, summary })`: classifies `"session" | "weekly" | "other"` strictly from explicit tokens.
  - `formatResetCountdown(resetsAt, nowMs)`: `"4h 27m"`, `"2d 17h"`, `"42m"`, `"<1m"`, `"now"`, or `null`.
  - `computeAccumulatedLimits(profiles, nowMs)`:
    - Computes honest `leftPct` / `usedPct` mean across reporting accounts per window (`null` when 0 accounts report that window — never fabricated).
    - Computes pool recovery at the soonest future reset event: `refreshPct = Math.round(soonestAccount.usedPct / reportingCount)` (exact pool delta when that account refreshes to 100%).
    - Formats `↻ +{refreshPct}% in {countdown}` strictly when both `refreshPct > 0` and `countdown` exist.
  - `maskSensitiveText(text)` & `maskAccountLabel(label, hidden)`: redacts emails (`f•••@•••.com` / `Hidden account`) and suppresses raw `accountLabel` when hidden.
- **`apps/console/src/api.ts`:**
  - Extend `parseQuota(p)` to return `{ usedPct, resetsAt?, summary?, windows? }` (keeping finite-number validation intact).
  - Extend `HarnessVersionInfo` with optional notice fields and add `api.updateAllHarnesses()`.

## 4. Console UI

- **`apps/console/src/components/settings/UpdatesSection.tsx`:**
  - Single unified **Updates** card showing:
    - Noodlecup version (`v{NOODLECUP_VERSION}`)
    - Automatic update check switch (checks on mount + window focus when enabled)
    - Overall status driven by harness update notifications
    - Single **Update all** button (no separate "Check versions" button, no per-harness Update buttons)
    - Compact read-only harness version & notification summary
    - Concise post-run overall result summary (with expandable output on failure)
  - Existing desktop app update note remains concise and honest.
- **`apps/console/src/components/modules/usage/AccumulatedLimitsView.tsx`:**
  - Clean 2-column hero cards for **Session** and **Weekly** (`XX% left`, OKLCH progress bar, `↻ +YY% in Xh Ym`, or honest `"Not reported"` state).
  - Compact per-account rows below with optional email/account masking.
- **`apps/console/src/components/modules/usage/QuotaCards.tsx`:**
  - Accept optional `hideSensitive?: boolean` and `nowMs?: number`; render remaining `%`, reset countdown, and real window badges when reported.
- **`apps/console/src/components/modules/UsageView.tsx`:**
  - In the `Limits` panel, add `Accumulated` | `Accounts & Context` sub-tabs plus the persistent **Hide/Show details** toggle button.

## 5. Verification Gates

1. Static audits: zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`.
2. Unit tests: `updates.test.ts`, `quotaSummary.test.ts`, `harness-updater.test.ts`, `providerGroups.test.ts`, full `pnpm vitest run`.
3. `pnpm -r build` and `pnpm -r typecheck` clean.
4. Live `preview_evaluate` DOM check on `http://localhost:4317/`.
5. Commit, push `origin/main`, and run `pnpm --filter @noodlecup/desktop run pack`.

## 6. Addendum — Accumulated Limits Accuracy, Dropdown UX & Consistent 3-Tier Thresholds

### Root Cause
1. **`classifyQuotaWindow` false-positive (`day` token):** `SESSION_RE` matched `daily|day`, which falsely matched `"in 1 day, 18 hours"` inside a weekly summary string — classifying a weekly account (`47.7%` left) as `"session"` and leaving only the second weekly account (`0.2%` left) under `"weekly"`.
2. **Antigravity multi-group parsing:** `packages/bridges/src/antigravity/index.ts` only read `groups[0].buckets` and did not deduplicate identical buckets or clamp out-of-range `remaining_fraction`.
3. **Inconsistent bar & thresholds:** `QuotaBar` filled by `usedPct` with `>= 80` yellow / `>= 90` red instead of matching `% left` with the required 3-tier remaining thresholds.

### Design
- **`packages/bridges/src/antigravity/index.ts`:**
  - Read buckets from all `parsed.command.data.groups[]`, clamp `remaining_fraction` to `[0, 1]`, deduplicate identical buckets, and keep top-level `usedPct` / `resetsAt` / `summary` backwards-compatible (preferring a real weekly bucket by `id`, `label`, or `description`).
- **`apps/console/src/lib/quotaSummary.ts`:**
  - Tighten `classifyQuotaWindow` so `"session"` strictly matches 5-hour session tokens (`session`, `5h`, `5-hour`, `five-hour`, `short-term`) — never `daily`/`day`.
  - Add pure `quotaRemainingTone(leftPct)` + CSS-token helpers (`quotaToneBarClass`, `quotaToneTextClass`):
    - `100` to `40` (`>= 40`) → `"blue"` (`var(--primary)`)
    - below `40` and above `10` (`> 10 && < 40`) → `"yellow"` (`var(--warning)` / `var(--warning-text)`)
    - `10` and below (`<= 10`) → `"red"` (`var(--destructive)` / `var(--destructive-text)`)
    - `null` / non-finite → `"muted"`
  - Deduplicate repeated `(profileId, windowId)` entries in `computeAccumulatedLimits`.
  - Track `sumLeftPct`, `capacityPct`, `hasExpiredReset`, and sorted per-window `entries` on `AccumulatedWindowSummary`.
  - For expired resets (`resetsAt <= nowMs`), report `"Reset passed — refresh discovery"` honestly instead of hiding stale status.
  - When 0 accounts report a 5h session limit, return `null` with `"No 5h session limit reported (typically available on Pro & Ultra plans)."`.
- **`apps/console/src/components/modules/usage/QuotaCards.tsx`:**
  - Update `QuotaBar` to accept `leftPct`, fill width by remaining `%`, and color via `quotaRemainingTone`.
  - Apply matching tone classes to remaining `%` labels in `QuotaCards`.
- **`apps/console/src/components/modules/usage/AccumulatedLimitsView.tsx`:**
  - Render **Session (5h)** and **Weekly** (plus **Other limits** when non-empty) as accessible `Collapsible` dropdown metric cards with rotating `ChevronDown`.
  - Expanding each metric reveals only the contributing accounts for that window, sorted by soonest future reset then lowest remaining `%`.
  - Default **Weekly** open when populated; **Session (5h)** collapsed when empty.
  - Preserve full `hideSensitive` privacy masking.
- **`apps/console/src/components/modules/usage/UsageKpiStrip.tsx` & `UsageView.tsx`:**
  - Support optional `valueClassName` on `UsageKpi`.
  - Switch the Limits KPI from `"Highest quota used"` to `"Lowest quota left"` colored with `quotaRemainingTone`.

## 7. Addendum — Explicit Provider Quota Fields & Stale Snapshot Refresh

### Root Causes
1. **Dropped explicit provider fields:** `agy usage --json` emits structured `bucket.window` (`"weekly"`, `"5h"`), `bucket.name` (`"Weekly Limit Remaining"`, `"Five Hour Limit Remaining"`), and `group.name` (`"Gemini Models"`). `AntigravityBridge.discover()` previously dropped `bucket.window` and `group.name` and read non-existent `bucket.label` instead of `bucket.name ?? bucket.label`.
2. **Regex-only window grouping & plan assumptions:** `classifyQuotaWindow` relied solely on regexes because `window` was missing, and `AccumulatedLimitsView` hardcoded plan-tier copy (`"typically available on Pro & Ultra plans"`).
3. **Stale DB snapshots on Limits open/refresh:** Existing persisted `quota_snapshot_json` rows captured before `windows` existed never refreshed when entering or refreshing `Usage → Limits`.

### Design (Zero DB Migrations)
- **`packages/domain/src/schemas.ts`:**
  - Extend `QuotaWindowSchema` with optional `window?: string` and `group?: string`.
- **`packages/bridges/src/antigravity/index.ts`:**
  - Capture `group.name` alongside each bucket from all `groups[]`.
  - Preserve `bucket.window` as `window`, `bucket.name ?? bucket.label` as `label`, and `group.name` as `group`.
  - Include `window` and normalized `label`/`name` in the deduplication key.
  - Prefer explicit `bucket.window` matching `"weekly"` when selecting the backwards-compatible top-level summary bucket, falling back to regex only when `window` is absent.
- **`apps/console/src/api.ts`:**
  - Extend `ParsedQuotaWindow` and `parseQuota()` to preserve `window`, `group`, `label`, `resetsAt`, and `summary` verbatim.
- **`apps/console/src/lib/quotaSummary.ts`:**
  - Add `window` and `group` on `QuotaAccountEntry` and `windowKey` on `AccumulatedWindowSummary`.
  - `classifyQuotaWindow()` checks explicit `meta.window` first (zero regex guessing when provided) and falls back to regex only for legacy snapshots lacking `window`.
  - Group entries dynamically by normalized provider `window` key (`weekly`, `5h`, or any other provider window such as `monthly`), exposing both backwards-compatible `session`/`weekly` and ordered `windows` + `otherWindows`.
  - Preserve exact 3-tier remaining color rule (`quotaRemainingTone`: 100–40% blue, <40% to >10% yellow, ≤10% red).
- **`apps/console/src/components/modules/usage/AccumulatedLimitsView.tsx`:**
  - Render `Collapsible` dropdown cards from `result.windows` (honestly supporting arbitrary provider windows like `"monthly"`), remove hardcoded plan-tier assumptions (`"Not reported by connected accounts."`), and preserve privacy masking.
- **`apps/console/src/components/modules/UsageView.tsx`:**
  - Add a guarded `discoverLimitsProfiles(force)` helper calling `api.discover(profile.id)` via `Promise.allSettled` for `ready` profiles, then `refreshAll?.()`.
  - Auto-discover once per profile per 5-minute cooldown when entering `Limits` if a profile lacks `quota.windows` or `Date.now() - profile.updatedAt > 5 * 60_000`.
  - Explicit **Refresh** click while on `Limits` always re-discovers ready profiles.
  - Show a subtle `"Refreshing provider limits…"` hint while discovery is in flight.

## 8. Addendum — Completing Settings → Updates Gaps (Persistent Notices, Live Capture, Global Badge, App Release Check)

### Remaining Gaps Addressed
1. **Persistent update notices (`packages/db`):** `DEFAULT_UPDATE_NOTICES` was an ephemeral in-memory `Map` lost on server restart.
2. **Live session update-notice capture (`packages/domain`, `packages/bridges`, `apps/server`):** `recordHarnessUpdateNotice()` only ran inside `getHarnessVersions()` (`--version` output); update banners emitted on live child process `stderr` during sessions were ignored.
3. **App-wide checks & subtle badges (`apps/console`):** Auto-checks only ran while `Settings → Updates` was mounted, with no indicator on the Settings rail gear or the `Updates` nav item.
4. **Honest Noodlecup app update check (`apps/server`, `apps/console`):** `UpdatesSection` showed a static `"Not configured yet"` placeholder with no real check against published releases.

### Design
- **`packages/db` (`MIGRATION_013_SQL`, append-only):**
  - Add `harness_update_notices` table (`harness_id TEXT PRIMARY KEY`, `latest_version TEXT`, `message TEXT NOT NULL`, `source TEXT NOT NULL DEFAULT 'cli'`, `detected_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`).
  - Add `"013"` to `MIGRATION_VERSIONS` and execute `MIGRATION_013_SQL` in `migrate()`.
  - Add `HarnessUpdateNoticesRepository` (`list`, `get`, `upsert`, `clear`) exposed as `repos.harnessUpdateNotices`. Zero SQL outside `packages/db/`.
- **`packages/domain/src/bridge.ts`:**
  - Add optional `onStderrLine?(cb: (line: string) => void): () => void` seam on `HarnessSession` (backwards-compatible for all mocks/bridges).
- **`packages/bridges/src/acp/client.ts` & `packages/bridges/src/pi/index.ts`:**
  - Line-buffer child `stderr` chunks (capped at `4096` chars per buffered line, flushed on `\n` or process close) and notify `onStderrLine` listeners.
  - Raw stderr is **never** emitted to the timeline, persisted verbatim, or returned to the console; only parsed update-notice metadata may be stored.
- **`apps/server/src/runtime/harness-updater.ts`:**
  - Add `HarnessUpdateNoticeStore` interface (`get`, `set`, `delete`, `list`) with `createMemoryNoticeStore()` (unit tests/default) and `createDbNoticeStore(repo)` (production).
  - Add optional `source?: "cli" | "session"` on `HarnessUpdateNotice` and `updateSource?: "cli" | "session" | null` + `updateDetectedAt?: number | null` on `HarnessVersionInfo`.
  - Redact any incidental token-like strings (`sk-*`, `ghp_*`, `Bearer ...`, etc.) inside `parseHarnessUpdateNotice()` before persisting the 240-char snippet.
  - Wire `noticeStore` through `getHarnessVersions`, `updateHarness` (clears on success), and `updateAllHarnesses`.
- **`apps/server/src/runtime/session-manager.ts` & `apps/server/src/app.ts`:**
  - Add optional `onHarnessOutputLine?: (harnessId: string, line: string) => void` on `SessionManagerOptions`; subscribe to `session.onStderrLine` and unsubscribe in `live` teardown.
  - Only scan real process `stderr` lines (never LLM/assistant text) to avoid false update notifications.
  - Wire `createDbNoticeStore(repos.harnessUpdateNotices)` into `app.ts` for both `SessionManager` and the `/api/harnesses/*` routes.
- **`apps/server/src/runtime/app-update-checker.ts` (+ `.test.ts`):**
  - Pure `compareSemver(current, latest)` and `checkAppUpdate(deps)` querying GitHub Releases (`https://api.github.com/repos/chromecodes/noodlecup/releases/latest`, 5s timeout, 15m TTL cache, `?refresh=1` bypass, `NOODLECUP_RELEASE_REPO` override).
  - Strictly honest statuses: `"up_to_date" | "update_available" | "no_releases" | "unavailable" | "disabled"`. Never fabricates availability or runs unverified remote binaries. Validates `releaseUrl` strictly as `https:`.
  - Expose `GET /api/app/update-check?refresh=0|1`.
- **`apps/console/src/lib/updateStore.ts` (+ `.test.ts`):**
  - Shared cooldown-guarded store (`10m` passive TTL) + `useHarnessUpdates()` hook synced across `ActivityRail`, `SettingsNavList`, and `UpdatesSection` without modifying `App.tsx` (zero overlap with parallel icon-themes worktree).
  - Respects `readAutoUpdateCheckPref()` and notifies subscribers when toggled.
  - Shows subtle warning indicator on the Settings gear (`ActivityRail.tsx`, honoring `showBadges`) and count pill on the `Updates` nav item (`SettingsView.tsx`).
- **`apps/console/src/components/settings/UpdatesSection.tsx`:**
  - Reuse `useHarnessUpdates()`, display notification source (`CLI check` / `live session`) and timestamp honestly, and replace the static desktop app placeholder with live `GET /api/app/update-check` status + safe external release link (via existing `window.noodlecupDesktop.window.openExternal` fallback or standard `target="_blank" rel="noreferrer"`).

### Verification Gates
- `pnpm -r build && pnpm -r typecheck`
- `pnpm vitest run` (including new tests for `MIGRATION_013_SQL` repository, `onStderrLine` buffering, secret redaction in notices, `app-update-checker`, and `updateStore`)
- Static audits: zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`
- `pnpm --filter @noodlecup/desktop run pack`
