# Mobile Responsive UI Fixes — Blueprint

**Status:** Implemented — all 7 items fixed in `apps/console` (see §Verification).
**Target:** Mobile Connect viewports `360px–412px` (OnePlus Nord / Android WebView).
**Goal:** zero horizontal page overflow, zero clipped headers, visible touch controls — desktop (`>= 1024px`, and `sm:`/`md:`/`lg:` proportions) untouched.
**Scope:** `apps/console/**` + this document only. No server/package/desktop/mobile/web changes, no pushes/merges.

Every root cause below was inspected in live code before fixing.

---

## Item 1 — Nav panel header, body & footer have different widths on mobile

**Root cause (inspected):**
- `components/shell/FourColumnShell.tsx` (mobile branch): the left slide-over nav drawer is a single
  `w-[min(88vw,320px)]` flex column, but its **body** renders `<Sidebar width={activeLayout.navWidth}>`
  (`App.tsx` line ~1560). `components/Sidebar.tsx` applies that as a **fixed inline style**
  (`style={{ width: width ?? 260 }}`, default 260px, user-resizable 180–420px). Inside the 320px drawer the
  260px (or up to 420px) aside no longer matches the drawer width, so the drawer **header** (drawer edge),
  **body** (aside edge) and **footer** show three different left/right edges; a saved `navWidth` > 320px even
  spills the aside past the drawer's right edge because the drawer had no `overflow-x-hidden`.
- The right sub-actions sheet (`w-[min(94vw,420px)]`) had the same missing clamp.

**Fix:**
- `FourColumnShell.tsx`: both mobile drawers keep their one canonical width and gain
  `max-w-full overflow-x-hidden`, so header/body/footer always share exact edges and no child can leak out.
- `Sidebar.tsx`: the `width` prop becomes optional — when omitted the aside renders fluid `w-full`
  (no inline width); desktop keeps the exact inline-width behavior.
- `App.tsx`: pass `width={isMobile ? undefined : activeLayout.navWidth}` — the mobile drawer owns the single
  width, the desktop nav column keeps its resizable width.

## Item 2 — Text-to-speech bar extends beyond screen

**Root cause (inspected):**
- `components/TtsPlayer.tsx`: the fixed floating bar (all 4 positions, both `classic`/`compact` modes) had
  **no viewport-width clamp**. Classic mode's fixed row (play · title · ±15s · `elapsed / ~duration` timer ·
  speed · settings · close + 4 dividers + 11 gaps ≈ 360px of non-shrinkable content) exceeds the ~344px
  available at a 360px viewport; `bottom-center` (`left-1/2 -translate-x-1/2`) then overflows **both** screen
  edges. The title span lacked `min-w-0`, so it could not truncate cleanly; the settings `PopoverContent`
  was a rigid `w-[310px]`.

**Fix:**
- Bar root (player + error alert): `w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] sm:w-auto sm:max-w-none`
  (uniform 16px gutters with the existing `left-4`/`right-4`/centered positions), tighter
  `gap-1 px-2` on mobile relaxing to `sm:gap-1.5 sm:px-2.5`.
- Title: `min-w-0` added so it truncates cleanly; timer duration (` / ~total`) hidden below `sm:` (elapsed
  time stays) so all controls fit at 360px without clipping.
- Error alert span gains `min-w-0`; settings popover gains `max-w-[calc(100vw-1rem)]`.

## Item 3 — Response action icons invisible on mobile (Copy, Rating, TTS, Fork, Loop Analyse)

**Root cause (inspected):**
- `components/MessageActionBar.tsx` root row: `opacity-0 transition group-hover:opacity-100
  focus-within:opacity-100` — touch screens never hover, so the whole Copy → Rating → TTS → Fork → Loop
  Analyse row stayed invisible on Mobile Connect.
- `components/Timeline.tsx`: the user-message action row (Copy · Edit & resend) used the same hover-only
  pattern, as did the raw-events `{}` JSON toggle.
- `components/TaskRatingControl.tsx` inspected: pill + inline editor are always visible (`w-[240px]` editor
  fits 360px) — no change needed.
- Same hover-only invisibility hit the Sidebar section actions (+ new thread / delete project) inside the
  mobile nav drawer; fixed with the identical pattern since the file was already touched for Item 1.

**Fix (single consistent pattern, icon order untouched):**
`opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100
[@media(hover:none)]:opacity-100` — always visible on touch/narrow viewports, hover-reveal preserved on
desktop (`sm:` + `hover:hover`). Applied in `MessageActionBar.tsx`, `Timeline.tsx` (both spots),
`Sidebar.tsx` (3 section-action buttons). Rows already `flex-wrap` with `gap-1.5`/`gap-1`, so they fit 360px.

## Item 4 — Remove notification settings from workspace header

**Root cause (inspected):**
- `components/WorkspaceTopBar.tsx` (~line 238) rendered `<ThreadNotificationSelect compact>` inside the
  fixed `h-10` right-hand control cluster — clutter plus an extra rigid control on narrow headers.

**Fix:**
- Removed the `<ThreadNotificationSelect>` JSX and its import from `WorkspaceTopBar.tsx`.
- `onPatch` stays (still used by `ThreadMenu`), so `App.tsx` callers and prop typing are unchanged.
- `components/mobile/ThreadNotificationSelect.tsx` itself is **kept** (per instructions — not deleted);
  global Notification settings inside Settings are untouched.

## Item 5 — Calendar page overflows horizontally on mobile

**Root cause (inspected):**
- `components/modules/CalendarModule.tsx` `CalendarWorkspaceBody`: the **Month** branch wrapped the grid in
  `overflow-x-auto` + an inner rigid `min-w-[560px]` (and `md:min-w-0`) wrapper — forcing a 560px-wide
  scroll strip although the 7 fractional `grid-cols-7` month cells fit any viewport.
- `components/modules/calendar/CalendarMonthView.tsx`: day-header labels `px-2 py-1.5 text-[10px]
  tracking-wider` are wide for ~51px columns at 360px.
- Week branch's `min-w-[640px]` is a *legitimate* internal time-grid scroll (48px gutter + 7 day columns);
  kept, but its wrappers lacked `min-w-0 max-w-full` clamps. Day/Agenda branches lacked clamps too.
- Header toolbar already `flex-wrap`; period label already `min-w-0 truncate`. Dialogs use the shared
  `Dialog` primitive (`w-[calc(100%-2rem)] max-w-xl`) — safe.

**Fix:**
- Month branch: dropped the 560px scroll wrapper; wrapper is now
  `flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-x-hidden` — all 7 day columns fit 360px with
  zero page overflow.
- Month view: header labels tighten on mobile (`px-1 py-1 text-[9px] tracking-wide`, restoring
  `sm:px-2 sm:py-1.5 sm:text-[10px] sm:tracking-wider` on desktop); cells/chips unchanged (already
  `px-1` + `truncate`).
- Week branch keeps internal `overflow-x-auto` + `min-w-[640px] md:min-w-0` (time grid genuinely needs it);
  wrappers gain `min-w-0 max-w-full`. Day/Agenda branches gain the same clamps. Header gains
  `max-w-full overflow-x-hidden`.

## Item 6 — Git module workspace header breaks outside section

**Root cause (inspected):**
- `components/modules/GitModule.tsx` `GitWorkspaceHeaderSlot` renders inside the shell's fixed `h-10`
  `ColumnHeader`; with `flex-wrap` + `py-1` it wrapped to 2+ rows at 360px and **overflowed the 40px bar**
  (clipped/broken-out header). Its `Git · {project}` title span was `shrink-0` (long names pushed siblings
  past the right edge instead of truncating).
- `components/modules/git/GitGraphPanel.tsx` toolbar: rigid `h-9` + non-wrapping row with `w-40` branch
  `Select` + `w-48` search `Input` + match count + Simplify/Branches/refresh/count cluster ≈ 500px+ →
  overflowed the right edge at 360px (the exact "fixed h-9 + whitespace-nowrap" failure mode).

**Fix:**
- `FourColumnShell.tsx` (mobile workspace header only): `ColumnHeader` gets `h-auto min-h-10` so a wrapped
  module header grows the bar instead of clipping (desktop branch keeps fixed `h-10`).
- `GitWorkspaceHeaderSlot`: `w-full min-w-0 max-w-full flex-wrap overflow-x-hidden` (kept `md:flex-nowrap`);
  title becomes `min-w-0 max-w-[50%] truncate` + `title` tooltip; branch-selector wrapper `min-w-0`;
  tabs group already `max-w-full overflow-x-auto` (wraps to its own row, scrolls internally).
- `GitGraphPanel` toolbar: `h-9 shrink-0` → `min-h-9 max-w-full shrink-0 flex-wrap`; branch `Select`
  wrapper `min-w-0 flex-1 sm:w-40 sm:flex-none` (trigger `w-full`, `sm:w-40`), search `Input`
  `min-w-0 flex-1 text-xs sm:w-48 sm:flex-none`, match count `shrink-0`. Controls stack cleanly at 360px;
  desktop proportions unchanged.

## Item 7 — Settings page fixed widths extending beyond sections

**Root cause (inspected, all files under `components/settings/` audited):**
- `ConnectionsSection.tsx:334`: nested rigid `grid grid-cols-3 gap-2` (User/Port/spacer) inside the SSH-host
  form — ~82px cramped columns at 360px.
- `SecretsSection.tsx:162`: `min-w-[220px] flex-1` secret-value input — rigid min-width inside a deeply
  nested card (~262px available); relies on wrapping alone.
- `MobileConnectSection.tsx` lines ~501/~722: `Host: {nativeServerUrl}` and `Base domain: …` mono spans have
  **no break opportunity** (URLs contain no spaces) → long hosts overflow their narrow cards.
- Audited and found already-safe (flex-wrap + fractional widths, no change): `SettingsView.tsx` /
  `SettingsPrimitives.tsx` (`SettingsRow`/`SettingsGroup`/`SettingsToolbar` all wrap; content columns are
  `w-full max-w-3xl/4xl`), `SettingsSwitchRow.tsx`, `TailscaleHttpsCard.tsx` (URL rows already
  `min-w-0 truncate`), `AppearanceSection.tsx` (percent-based mockup, `sm:`-gridded cards),
  `IntegrationsSection.tsx` / `MemorySection.tsx` (`min-w-[200px] flex-1` inside wrapping toolbars, 200px <
  328px available), `ThreadsSection.tsx` / `threads/ThreadImportSection.tsx` (`w-[144px]`/`w-[148px]`/
  `min-w-[160–180px]` rows all inside `flex-wrap` and < 328px), `HealthMonitorsCard.tsx`,
  `TimeDateSection.tsx`, `ServicesSection.tsx`, `ToolsSection.tsx`, `AutomationsSection.tsx`,
  `PluginsSection.tsx` (`sm:grid-cols-2/3` grids, wrapping rows, `overflow-x-auto` process table),
  `providers/ProviderToolbar.tsx` (documented 390px wrap; `w-[150px]` filter < 328px).

**Fix:**
- `ConnectionsSection.tsx`: `grid grid-cols-3` → `grid grid-cols-2 sm:grid-cols-3`; removed the now-pointless
  empty spacer div (desktop layout identical: User | Port | empty).
- `SecretsSection.tsx`: input becomes `w-full font-mono text-xs sm:w-auto sm:min-w-[220px] sm:flex-1`
  (full-width row on mobile, exact desktop behavior at `sm:`+).
- `MobileConnectSection.tsx`: `break-all` on both mono URL spans so long hosts wrap inside their cards.

---

## Verification

- `pnpm -r build` — exit 0 (all 12 workspaces).
- `pnpm -r typecheck` — exit 0 (strict TS across all workspaces).
- `pnpm vitest run apps/console` — **90 test files passed, 1128 tests passed, 0 failed** (5.7s).
- Built-CSS cascade check: `@media (hover:none){.\[@media\(hover\:none\)\]\:opacity-100{opacity:1}}` is
  emitted **after** `.sm\:opacity-0` in `apps/console/dist/assets/*.css`, so wide touch devices also get
  visible action icons (show-wins), while desktop mouse hover-reveal is preserved.
- Grep audit across all 14 touched files: no risky fixed widths without `max-w-`/breakpoint guards (the two
  remaining flags are pre-existing and safe: desktop-only `min-w-[320px]` workspace column, portaled
  `MenuContent min-w-[160px]`), zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`,
  zero SQL outside `packages/db/`, zero secrets.
- Single commit on branch `t3/fix-7-mobile-responsive-ui-sizing-2`; `git status -s` empty. No push/merge.

**Honest note:** physical-device visual verification happens after the updated Android APK is rebuilt and
installed (Mobile Connect loads the console over Tailscale/LAN); CSS-level verification here is build +
typecheck + unit tests + static audit.