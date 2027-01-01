# Blueprint: Noodlecup Mobile — Standalone Companion UI Rework

Status: planned → implementing on the shared `main` working tree (`946c812` + the
uncommitted Keystore / default-relay work, which is **not** reverted or touched).
Scope is strictly `apps/noodlecup-mobile/{index.html, src/theme.css, src/main.tsx,
src/App.tsx, src/components/**, src/modules/**, README.md}` plus new pure helpers and
colocated tests under `src/lib/`. `src/transport/*`, `android/*`, `packages/*`,
`apps/server/*`, `apps/console/*`, `apps/relay/*` are untouched. No commit, no push,
no device install.

## 1. Goal

Make the companion app feel smooth, modern, calm, tactile and crisp on a phone —
same product, same wire behavior. **100% of transport, pairing, security and RPC
behavior stays byte-identical**: every `RelayClient` call, RPC path/payload, prop,
`prefs` field, `threadEvents` parse, offline-queue action and permission flow keeps
working exactly as shipped.

## 2. Real references consulted (2025–2026, live web, not invented)

Web research was available and used. URLs actually consulted:

| Source | Takeaways applied |
|---|---|
| Material 3 — Color system & roles (`https://m3.material.io/styles/color/system`, `https://m3.material.io/styles/color/roles`) | Tone-based surface hierarchy instead of decorative tinting; color roles mapped to elements; algorithmically paired dark-surface/label contrast. |
| Material 3 — Tone-based surfaces & elevation tokens (`https://m3.material.io/blog/tone-based-surface-color-m3`, `https://m3.material.io/styles/elevation/tokens`) | Surfaces differentiate by *tone* (our 950/850/900 OKLCH ramp), not muddy shadows; elevation as a small token set (0–5) → we keep shadows subtle/optional, borders carry structure. |
| Linear mobile redesign, Oct 2025 (`https://linear.app/changelog/2025-10-16-mobile-app-redesign`, `https://linear.app/now/linear-liquid-glass`) | Frosted/translucent bar material for depth + contrast; bottom toolbar for core workflows; primary create action pinned top-right of every screen; calm dark hierarchy. |
| Attuna — AI chat interface design (`https://attuna.design/blog/ai-chat-interface-design`) | Composer states: send button becomes Stop while busy, disable only when empty, keep draft on failure; user messages as quiet right-aligned bubbles vs assistant replies as full-width unboxed markdown; message actions quiet and hidden while streaming; avoid scroll hijacking — stop auto-scroll when the user scrolls up and offer a jump-to-bottom. |
| Motion & micro-interaction durations (`https://saglitz.com/design/motion-microinteractions`, `https://ui-patterns.stereobooster.com/docs/native/motion`) | Micro feedback 100–150 ms ease-out; sheets/modals 250–300 ms emphasized-decelerate; exits ≈ 2/3 of enters; CSS transitions reverse without jumps; springs only for expressive moments. |
| Material 3 motion (`https://m3.material.io/styles/motion/overview/how-it-works`) | One default motion scheme; motion communicates hierarchy, never decorates. |
| Mobile dark-mode adoption trends (`https://actionsprout.com/blog/dark-mode-gesture-navigation-and-other-mobile-design-trends-for-2025`) | Dark mode is the expected default on Android/iOS; gesture navigation ⇒ respect safe-area insets edge-to-edge. |

## 3. Honest critique of the current UI (1,431 lines / 10 files)

What works: honest copy everywhere, defensive event parsing, real two-step
confirmations, SheetSelect/ConfirmDialog already replace native controls, safe-area
padding exists, `jsqr` + native detector with photo fallback is solid engineering.

What feels unfinished:

1. **Flat hierarchy** — `App.tsx` header is a plain bordered strip; the bottom nav is
   a static bordered bar with no elevation, blur, or active affordance beyond color.
   Everything reads as one plane of zinc.
2. **No motion system** — zero transitions anywhere: sheets snap open, tabs snap,
   no press feedback, no skeletons, no pulses. Feels brittle on a phone.
3. **Recessed tone is wrong** — `--surface-recessed` equals the canvas (950), so
   inputs/hover pills don't read as *recessed*; the 3-tone ramp (950 canvas / 900
   raised / 850 recessed) collapses to 2 tones.
4. **Chat is undifferentiated** — user and assistant messages render identically as
   full-width markdown; tool rows use text arrows (`▸`), permission cards are plain;
   per-message action buttons are wordy and shouty; auto-scroll hijacks the user.
5. **Dense, unscannable lists** — thread/note rows are default-styled boxes; quota
   bars are 10 px with big rounded ends; the overview is a wall of cards with no
   hero strip or tabular alignment; `tabular-nums` is never used (numbers jitter).
6. **Forms are clunky** — a permanently visible "New note" editor card dominates
   NotesView; thread creation is an inline card; the QR sheet has no viewfinder
   affordance; Settings is a stack of open cards with a always-expanded diagnostics
   dump and a Button-as-toggle ("On"/"Off") instead of a switch.
7. **Small ergonomics** — many tap targets below 44 px in practice (tiny ghost
   buttons), no focus-visible rings, no `active:scale` press feel, ratings as five
   text buttons, `role="alert"` paragraphs floating mid-list.

## 4. Design system & visual language

### 4.1 Color — strict 3-tone OKLCH zinc + status tokens (zero hex anywhere)

- **950 canvas** `oklch(0.141 0.005 285.823)` — app background.
- **900 elevated** `oklch(0.21 0.006 285.885)` — cards, nav bar, sheets, popovers.
- **850 recessed** `oklch(0.176 0.006 286)` — inputs, hover fills, pills, wells
  (new value; was incorrectly 950).
- Soft-white ink `oklch(0.92 0.003 286)` with muted/subtle/readback tiers.
- Hairlines as alpha strokes over the canvas (`color-mix(in oklch, ink …%)`),
  `--border-strong` for sheet lips and primary outlines.
- Status only via tokens: `--destructive*`, `--warning*`, `--success*`, `--primary`
  (restrained high-contrast accents — never neon). Chart tokens unchanged.
- Elevation = tone + hairline; optional single soft shadow token for floating
  surfaces (nav bar, FAB) — small y-offset, large blur, low alpha; never muddy.
- **Audit**: `grep -rnE "#[0-9a-fA-F]{3,8}" src index.html` must return 0 matches.

### 4.2 Typography

- System sans stack (unchanged) + existing mono stack for code/SAS.
- Type ramp (px): 11 section labels (uppercase, letterspaced), 12 metadata,
  13 secondary, 15 body, 16 inputs (prevents iOS zoom), 17 titles, 20 screen titles,
  22 pair hero. Line-height 1.45 for body; 1.2 for titles.
- `.tnum { font-variant-numeric: tabular-nums; }` applied to: quota percentages,
  reset countdowns, RTT, cache bytes, SAS code, agent counts, relative times,
  rating digits, badges with counts.

### 4.3 Spacing & touch ergonomics

- 4 px base grid; screen gutter 16; card padding 14–16; section gap 14–18.
- Tap targets ≥ 44×44 everywhere (`.nc-touch` kept, enforced in primitives);
  primary actions full-width in the thumb zone; destructive actions never adjacent
  to primary ones; edge-to-edge `env(safe-area-inset-top/bottom)` padding on the
  header, nav bar, sheets and composer; floating nav bar adds bottom inset margin.
- Focus-visible rings (`outline: 2px solid var(--ring); outline-offset: 2px`) on all
  interactive primitives.

### 4.4 Motion & smoothness (GPU-composited only)

- Only `transform` / `opacity` animate. Defined once in `theme.css`:
  - `nc-press` — 120 ms ease-out `scale(0.98)` while active (all buttons/rows).
  - `nc-sheet` / `nc-scrim` — 280 ms cubic-bezier decelerate slide-up + scrim fade;
    exits are faster via the same token set.
  - `nc-view-in` — 220 ms 8 px rise + fade on view/tab switch.
  - `nc-shimmer` — skeleton highlight sweep (1.4 s loop).
  - `nc-pulse` — 2.4 s subtle status-dot pulse (connected / running states only).
  - `nc-scan` — QR viewfinder scan line sweep (2.6 s loop).
- Strict `@media (prefers-reduced-motion: reduce)`: animations/transitions disabled
  globally (`animation-duration: 0.01ms; transition-duration: 0.01ms`), pulse and
  scan loops off.
- `-webkit-tap-highlight-color: transparent` kept; thin custom scrollbar (850 thumb).

### 4.5 Controls & primitives (`src/components/ui/primitives.tsx`, full rewrite)

Existing exports keep their names/props (callers depend on them): `Button`,
`Badge`, `Card`, `Input`, `Textarea`, `SegmentedControl`, `EmptyState`,
`SheetSelect`/`SheetOption`, `ConfirmDialog`. New primitives (zero duplication —
nothing equivalent exists in mobile-core or the app): `IconButton`, `SectionLabel`,
`StatusDot`, `ListRow`, `SheetHeader`, `BottomSheet` (shared shell: grab handle,
safe-area padding, slide-up), `ToggleRow` (custom `role="switch"`), `Skeleton`,
`ProgressBar`, `Banner`.

- `Button`: 44 px min, radius 12, variants primary/secondary/destructive/ghost,
  press scale, focus ring, disabled 0.5 opacity. Icon support unchanged.
- `SegmentedControl`: recessed pill track, primary-tinted active segment, same
  `role="tablist"` API.
- `BottomSheet`: one implementation powering `SheetSelect`, `ConfirmDialog`
  (two-step armed confirm kept verbatim), the thread action menu, note editor.
- `ToggleRow`: iOS-style 50×30 switch, destructive-off styling where relevant —
  replaces Settings' Button-as-toggle (behavior identical: `aria-pressed` semantics
  via `role="switch"` + `aria-checked`).
- Zero native `<select>`, zero `window.confirm`/`window.alert` (grep-audited).

## 5. Screen-by-screen rework plan

Behavior contract per file: same props, same RPC paths/payloads, same state flow;
only presentation changes.

- **`index.html`** — add `<meta name="color-scheme" content="dark">` and
  `<meta name="theme-color" content="oklch(0.141 0.005 285.823)">` (Chromium parses
  theme-color as a CSS color; oklch is valid, keeps the zero-hex audit green),
  keep `viewport-fit=cover`.
- **`theme.css`** — full token sheet per §4 (fix 850 recessed), hairline alpha
  borders, shadows, type ramp, `.tnum`, safe-area helpers, blur-bar material,
  skeleton shimmer, all keyframes, reduced-motion block, markdown/code styling for
  chat (tables, lists, code blocks with recessed background + hairline).
- **`App.tsx`** — crisp sticky header: wordmark row + honest live E2EE pill
  (`StatusDot` pulses when connected; STATE_LABEL text unchanged), relay host label
  (pure helper, falls back to raw URL). Approval banner → warning-tinted card with
  icon + chevron, same tap-through. Bottom nav → floating frosted bar (blur, radius,
  safe-area inset, soft shadow) with primary-tinted active pill behind the icon and
  a count badge for pending approvals. View switches animate `nc-view-in`.
- **`PairScreen.tsx`** — calm centered onboarding: shield tile + wordmark, one-line
  E2EE value prop, prominent primary "Scan pairing QR" (52 px), "Paste link" bottom
  sheet (textarea + inline validation + honest fragment note), revoked + error
  states as honest cards. Gains optional `error` prop from App (same message).
- **`QrScannerSheet.tsx`** — detection code untouched (mount-race guard, native
  BarcodeDetector → jsqr loop, photo fallback, cleanup). Shell restyled: full-bleed
  dark, corner-bracket viewfinder reticle with animated scan line, IconButton close,
  crisp permission/camera error card, photo + hint fallbacks.
- **`OverviewView.tsx`** — compact host-status hero strip (E2EE + derived counts
  from real data only); quota cards with slim 6 px `ProgressBar`, `tabular-nums`
  percentages, reset countdown, reporting count; profile rows with IconButton
  refresh; running agents as pulsing-dot rows with tap-through; subagent forest with
  indent guides; skeleton shimmer while first load; honest empty/offline/error
  states. Stop-agent ConfirmDialog kept verbatim.
- **`ThreadsView.tsx`** — search pill (icon + recessed field), filter chips from the
  real `ThreadFilter` union (Active / All / Archived / Project — we do not invent
  Pending/Idle chips that `filterThreads` doesn't implement; pending threads surface
  via the Needs-approval group), grouped sections with count labels, scannable rows
  (title, relative time, status dot, approval/unread badges, chevron, press
  affordance), New-thread form moves into a bottom sheet (same fields, same
  `discoverModels` + create RPC), skeletons + empty states.
- **`ThreadDetailView.tsx`** — sticky header (back IconButton, title/status, action
  menu sheet: Stop turn when running · Fork latest reply · Listen to last reply ·
  Thread info — every item reuses an existing function/RPC, nothing new on the
  wire). Transcript: `user_message` events (real shipped type) as right-aligned
  quiet bubbles; assistant text as full-width flat markdown; tool/thinking as
  chevron collapsible rows with mono content; permission requests as tactile
  warning banner card with Approve/Deny; quiet per-message action row (copy,
  1–5 star rating kept verbatim, listen, fork). No scroll hijack: auto-scroll only
  when already at bottom, jump-to-latest pill otherwise. Composer: sticky, recessed
  auto-grow pill with Send/Steer (send disabled only when empty or sending, draft
  preserved on failure — existing behavior), safe-area padding, notice/error as
  `Banner`s.
- **`NotesView.tsx`** — notes as crisp tinted preview cards (title, body preview,
  checklist progress `tabular-nums`, tag chips, pin/archived/unsynced badges), FAB
  (New note) opening a full-height editor sheet (same fields + checklist editor +
  `SegmentedControl`), quiet per-note actions row, delete via ConfirmDialog, 409
  conflict card kept, honest offline-queue copy kept.
- **`SettingsView.tsx`** — grouped inset cards (Linear/iOS style): Connection & E2EE
  (status row + `StatusDot`, SAS code `tabular-nums` + copy, device ID + copy, relay
  URL truncated + copy, Test connection with `tabular-nums` RTT, unpair row →
  two-step ConfirmSheet); Appearance (Theme `SheetSelect` unchanged, Font scale +
  Density as `SegmentedControl`s); Audio/TTS (engine/voice/speed sheets, cellular
  guard `ToggleRow`, Load host voices); Alerts & behavior (`ToggleRow`s + honest
  Phase-4 push row kept); Diagnostics collapsed behind an expandable row (copy +
  clear-cache inside). Hosts 0.2 disabled card kept honest.
- **`src/lib/format.ts`** (new, pure) — `formatBytes(n)` for the cache-size line and
  `relayHostLabel(url)` for the header; colocated `format.test.ts`. Nothing similar
  exists in mobile-core (checked: no `formatBytes`), so no duplication.
- **`README.md`** — add a short "UI rework" note (design system, blueprint link).

## 6. Static verification & build plan

1. `grep -rnE "#[0-9a-fA-F]{3,8}" apps/noodlecup-mobile/src apps/noodlecup-mobile/index.html`
   → 0 matches; same for `<select`, `window.confirm`, `window.alert`.
2. `git status -sb` / `git diff --stat` → edits only inside the allowed file set.
3. `pnpm --filter @noodlecup/noodlecup-mobile typecheck` (strict, `noUncheckedIndexedAccess`).
4. `pnpm --filter @noodlecup/noodlecup-mobile build` (vite).
5. `pnpm exec vitest run apps/noodlecup-mobile` (all existing + new helper tests).
6. `pnpm --filter @noodlecup/noodlecup-mobile run build:android` (cap sync + gradle
   assembleDebug). No install on any device.
