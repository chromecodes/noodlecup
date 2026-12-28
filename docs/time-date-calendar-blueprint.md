# Time, Date & Calendar Module — Blueprint

Status: **Implemented**  
Scope: `packages/domain`, `packages/db`, `apps/server`, `apps/console`

## 1. Goals

1. **Agent time, date & calendar awareness:**
   - Give every connected harness (ACP, Pi, OpenCode) real, timezone-accurate awareness of the current date/time, working hours, upcoming calendar events, and scheduled prompts.
   - Add dedicated MCP tools (`time_now`, `calendar_list`, `calendar_create_event`, `calendar_update_event`, `calendar_delete_event`) inside the existing `noodlecup-devtools` server, reusing `scheduled_tasks` for executable prompts.
   - Optionally prepend a single compact, honest local-timestamp line to outgoing turns when enabled in Time & Date Settings (`injectTimeContext`, default `true`), so agents never hallucinate today's date or weekday.
2. **Time & Date Settings (`Settings → Time & Date`):**
   - Persisted singleton settings (`time_settings` table in SQLite — zero `localStorage`-only stubs).
   - Real IANA timezone list from `Intl.supportedValuesOf("timeZone")` (with auto-detect option), 12h/24h format, date format, week start day, working days & hours, `injectTimeContext`, `agentCanModifyCalendar` permission guard, and default reminder lead time.
3. **Calendar Module (`id: "calendar"`, 4-column workspace):**
   - Dedicated **Calendar** module showing unified **calendar events** + **scheduled agent tasks (`scheduled_tasks`)** in the user's configured timezone, format, week start, and working hours.
   - Views: **Month**, **Week**, **Day**, and **Agenda**, plus quick creation directly from any day/slot (with optional linked agent prompt/schedule that creates a real `scheduled_tasks` row via `SchedulerService`).
   - Full CRUD + jump-to-linked-thread/project actions.

## 2. Mandatory Architecture & Safety Rules

- **Zero SQL outside `packages/db/`:** Drizzle schema in `packages/db/src/schema.ts`, append-only `MIGRATION_014_SQL` in `migrations.ts`, `"014"` in `MIGRATION_VERSIONS`.
- **Zero hardcoded timezones, locales, colors, or dates:** Use `Intl.DateTimeFormat`, `Intl.supportedValuesOf("timeZone")`, and pure calendar helpers in `apps/console/src/lib/calendar.ts` (colocated `calendar.test.ts`).
- **OKLCH tokens only:** Zero hardcoded hex/rgb/hsl colors. Event color tags use semantic token keys (`"primary" | "success" | "warning" | "destructive" | "neutral"`) mapped to theme-isolated `--chart-*` / semantic CSS tokens.
- **Zero native `<select>`** (use shared `apps/console/src/components/ui/select.tsx`) and **zero `window.confirm`** (use `Dialog`).
- **Agent permission guard:** `calendar_create_event`, `calendar_update_event`, and `calendar_delete_event` respect `time_settings.agentCanModifyCalendar` honestly (return a clear structured error when disabled).
- **Honest metrics & timezone correctness:** All timestamps stored as epoch ms UTC (`INTEGER`); timezone formatting/boundaries computed strictly via `Intl.DateTimeFormat` for the configured IANA timezone. Never fabricate events or mutate `scheduled_tasks` silently.
- **Zero overlap with parallel worktrees:** Do **not** touch `packages/plugin-sdk/**`, `fileIconThemes*`, `fileIcons.ts`, `FileReferenceLink.tsx`, `FilesTab.tsx`, `AppearanceSection.tsx`, `App.tsx`, `Git*`, `git-info*`, or `gitGraph*`. Keep edits to shared registration files (`packages/domain/src/schemas.ts`, `apps/server/src/app.ts`, `apps/console/src/api.ts`, `apps/console/src/modules/registry.tsx`) strictly minimal and additive.

## 3. Domain Schemas (`packages/domain/src/calendar.ts`, re-exported from `index.ts`)

- `TimeFormatSchema`: `z.enum(["12h", "24h"])`
- `DateFormatSchema`: `z.enum(["YYYY-MM-DD", "MM/DD/YYYY", "DD/MM/YYYY", "medium"])`
- `CalendarColorTokenSchema`: `z.enum(["primary", "success", "warning", "destructive", "neutral"])`
- `CalendarEventStatusSchema`: `z.enum(["scheduled", "completed", "cancelled"])`
- `TimeSettingsSchema`:
  - `timezone`: string (valid IANA timezone, e.g. `"UTC"` / system zone via `Intl.DateTimeFormat().resolvedOptions().timeZone`)
  - `autoDetectTimezone`: boolean (default `true`)
  - `timeFormat`: `"12h" | "24h"` (default `"24h"`)
  - `dateFormat`: `DateFormat` (default `"medium"`)
  - `weekStartsOn`: `0 | 1 | 6` (Sun / Mon / Sat; default `1`)
  - `workingHoursStart`: string `HH:mm` (default `"09:00"`)
  - `workingHoursEnd`: string `HH:mm` (default `"18:00"`)
  - `workingDays`: array of integers `0..6` (default `[1, 2, 3, 4, 5]`)
  - `injectTimeContext`: boolean (default `true`)
  - `agentCanModifyCalendar`: boolean (default `true`)
  - `defaultReminderMinutes`: integer `0..10080` or `null` (default `15`)
- `defaultTimeSettings(fallbackTimezone?)`: validated defaults.
- `CalendarEventRecordSchema`, `CreateCalendarEventSchema`, `PatchCalendarEventSchema`.
- `TimeNowSnapshotSchema`: `{ epochMs, utcIso, timezone, localDate, localTime, localDateTime, weekday, isoWeek, utcOffset, withinWorkingHours, timeFormat, dateFormat }`.
- `CalendarFeedItemSchema`: unified read model pairing `kind: "event"` (from `calendar_events`) and `kind: "schedule"` (from `scheduled_tasks` with `nextRunAt` / `runAt`).

## 4. Database (`packages/db`, `MIGRATION_014_SQL`)

```sql
CREATE TABLE IF NOT EXISTS time_settings (
  id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  thread_id TEXT,
  scheduled_task_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL,
  color_token TEXT NOT NULL DEFAULT 'primary',
  reminder_minutes INTEGER,
  status TEXT NOT NULL DEFAULT 'scheduled',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_range ON calendar_events(start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_project ON calendar_events(project_id, start_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_thread ON calendar_events(thread_id, start_at);
```

- Drizzle table definitions in `packages/db/src/schema.ts`.
- `"014"` appended to `MIGRATION_VERSIONS` in `packages/db/src/client.ts`; `db.exec(MIGRATION_014_SQL)` in `migrate()`.
- Repositories in `packages/db/src/repositories.ts`:
  - `TimeSettingsRepository` (`get()`, `put(next)`) mirroring `ThreadSettingsRepository`.
  - `CalendarEventsRepository` (`list({ from?, to?, projectId?, threadId?, status? })`, `get(id)`, `create(input)`, `patch(id, patch)`, `delete(id)`).
- Update `apps/server/src/t8-routes.test.ts` expected `appliedMigrations` list to include `"014"`.

## 5. Server Runtime & API (`apps/server`)

### Time helper (`apps/server/src/runtime/time-service.ts` + `.test.ts`)
- `isValidTimeZone(tz)`: validates using `Intl.DateTimeFormat(undefined, { timeZone: tz })`.
- `getEffectiveTimeSettings(repo)`: resolves `autoDetectTimezone` safely to host IANA timezone when enabled.
- `buildTimeNowSnapshot(settings, nowMs?)`: produces honest `TimeNowSnapshot` including ISO week number, UTC offset, formatted local date/time, and `withinWorkingHours`.
- `formatAgentTimeContext(settings, nowMs?)`: returns one concise line, e.g.:
  `[Current local time: Mon, Dec 28, 2026, 03:12 UTC+04:00 (Asia/Dubai) · Working hours: 09:00–18:00 (outside)]`
- `buildCalendarFeed({ events, schedules, fromMs, toMs })`: merges `calendar_events` overlapping `[fromMs, toMs]` and enabled/scheduled `scheduled_tasks` whose `nextRunAt` or `runAt` falls in `[fromMs, toMs]`.

### Modular Fastify routes (`apps/server/src/runtime/calendar-routes.ts`)
- `GET /api/time/now` — returns `TimeNowSnapshot` (plus `settings` summary).
- `GET /api/settings/time` — returns persisted `TimeSettings` (plus `detectedTimezone`).
- `PUT /api/settings/time` — validates `TimeSettingsSchema` + `isValidTimeZone`, rejects invalid IANA timezone or `workingHoursEnd <= workingHoursStart` with `400`, persists, audits.
- `GET /api/calendar/events?from=&to=&projectId=&threadId=&includeSchedules=1` — returns `{ events, items, schedules, time }`.
- `POST /api/calendar/events` — validates input (`endAt >= startAt`), optionally creates a linked `scheduled_tasks` row when `schedulePrompt` is provided (reusing `SchedulerService`), persists, broadcasts `calendar_updated`, audits.
- `PATCH /api/calendar/events/:id` — updates event fields, broadcasts `calendar_updated`, audits.
- `DELETE /api/calendar/events/:id` — deletes event (and optionally cancels linked `scheduled_task_id` when `?cancelSchedule=1`), broadcasts `calendar_updated`, audits.

### Agent Awareness Wiring
- **`apps/server/src/runtime/devtools-mcp-server.ts`:**
  - Add optional `timeSettings` + `calendarEvents` + `scheduler` accessors to server options.
  - Register 5 MCP tools (with strict JSON schemas, zero `additionalProperties`):
    - `time_now`
    - `calendar_list` (`from?`, `to?`, `projectId?`, `threadId?`, `includeSchedules?`)
    - `calendar_create_event` (`title`, `startAt`, `endAt`, `description?`, `allDay?`, `timezone?`, `projectId?`, `threadId?`, `colorToken?`, `reminderMinutes?`, `schedulePrompt?`)
    - `calendar_update_event` (`id`, partial fields)
    - `calendar_delete_event` (`id`, `cancelSchedule?`)
  - Enforce `agentCanModifyCalendar` on mutating calendar tools.
- **`apps/server/src/runtime/session-manager.ts`:**
  - Optional `formatTimeContext?: () => string | null` hook passed from `app.ts`.
  - When `injectTimeContext` is `true`, prepend the single `[Current local time: ...]` line to the outgoing harness turn text **without** polluting the persisted user message event shown in the timeline! (Pass cleanly as a transport-only prefix in `sendMessage`.)

## 6. Console Pure Helpers & UI (`apps/console`)

### Pure helpers (`apps/console/src/lib/calendar.ts` + `calendar.test.ts`)
- `listSupportedTimeZones()`: reads `Intl.supportedValuesOf("timeZone")` with safe fallback to `[detectedTz, "UTC"]`.
- `formatDateInZone(epochMs, settings)`, `formatTimeInZone(epochMs, settings)`, `formatDateTimeInZone(epochMs, settings)`.
- `buildMonthGrid(year, monthIndex, weekStartsOn)`: 42-cell (6×7) grid with `inCurrentMonth`, `dateKey` (`YYYY-MM-DD`), `isToday`.
- `buildWeekDays(anchorDateKey, weekStartsOn)`, `dayBoundsInZone(dateKey, timezone)`.
- `groupItemsByDateKey(items, timezone)`: buckets `CalendarFeedItem[]` across all overlapped day keys (multi-day events appear on every spanned day!).
- `eventColorClass(token)`: maps `"primary" | "success" | "warning" | "destructive" | "neutral"` to CSS OKLCH token classes (`--chart-*` / semantic tokens — zero hex).
- `upcomingItems(items, nowMs, limit)`.

### Settings → Time & Date (`apps/console/src/components/settings/TimeDateSection.tsx`)
- Registered in `sections.ts` (`id: "time"`, `group: "preferences"`, `Clock` icon) and `SettingsView.tsx` + `settings/index.ts`.
- Live clock preview card in the selected timezone & format (`12h`/`24h`, date format).
- Controls using existing `SettingsGroup`, `SettingsRow`, `SettingsField`, `SettingsSwitchRow`, `Select`, `Input`:
  - Auto-detect timezone switch + searchable/selectable IANA timezone `Select`.
  - Time format (`24h` / `12h`), Date format, Week starts on (`Mon` / `Sun` / `Sat`).
  - Working days toggle chips + Working hours start/end inputs.
  - Agent awareness switches: `Inject local time into agent turns` + `Allow agents to create & edit calendar events`.
  - Default reminder lead time (`None`, `5m`, `10m`, `15m`, `30m`, `1h`, `1d`).
  - Auto-saves via `PUT /api/settings/time` with honest inline saved/error status.

### Calendar Module (`apps/console/src/components/modules/CalendarModule.tsx` + `calendar/*`)
- Registered in `apps/console/src/modules/registry.tsx` (`id: "calendar"`, `CalendarDays` icon, `defaultPinned: true`, `defaultOrder: 4`, 4-column slots: `wrapSlots`, `renderNav`, `navHeader`, `workspaceHeader`, `render`).
- **`CalendarNavSlot`:** Live digital clock (updates cleanly every 30s), compact mini-month calendar picker, `Today` jump button, filter toggles (`Events`, `Agent schedules`, project filter via `Select`), and concise `Upcoming` list.
- **`CalendarWorkspaceSlot`:**
  - Header: `Calendar` + current period label + prev/next/Today controls + view switcher (`Month` / `Week` / `Day` / `Agenda`) + `New event` button.
  - **Month view:** clean 7-column grid respecting `weekStartsOn`, today ring, subtle shading for non-working days, clickable event/schedule chips (max 3 + `+N more`).
  - **Week view:** 7-column time grid highlighting working hours vs off-hours + all-day strip + clickable hour slots.
  - **Day view:** detailed single-day schedule timeline + working-hours indicator + quick slot creation.
  - **Agenda view:** chronological grouped day list showing both events and scheduled prompts.
  - **`CalendarEventDialog.tsx`:** Create / Edit / Delete modal (reusing `Dialog`, `Input`, `Select`, `Button`, zero `window.confirm`), with optional `"Also schedule agent prompt"` section (prompt text, target project/thread) that creates a real linked `scheduled_tasks` row!

## 7. Verification Gates

1. `pnpm -r build` (all workspaces clean)
2. `pnpm -r typecheck` (0 errors)
3. `pnpm vitest run` (new tests for `MIGRATION_014_SQL` repositories, `time-service`, `calendar-routes`, MCP tools `time_now` / `calendar_*` + permission guard, `lib/calendar.ts`, plus updated `t8-routes.test.ts` & `sections.test.ts`)
4. Static grep audits on all created/modified files: zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero edits to excluded files.
