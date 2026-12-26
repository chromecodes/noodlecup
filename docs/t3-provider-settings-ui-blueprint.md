# T3 Code–Style Provider Settings UI — Noodlecup Blueprint

**Status:** Plan — written, not yet started. **Planning artifact only; no implementation code was touched to produce it.**
**Scope (strict):** `apps/console/src/**` for P0/P1. P2 backend seams are *specified but explicitly out of P0/P1 scope* (they would touch `packages/domain`, `packages/db`, `apps/server` and need their own migration append in `packages/db/src/migrations.ts` — never SQL outside `packages/db/`).
**Do NOT modify:** held branches (`mobile` @ `c2cf985`, `e4d1c47`/`thr_gtm3474ty8`), prior migrations, or any file outside the plan's file list.

---

## 0. Provenance & honesty notes

Every T3 Code claim below is **verified** against public sources fetched on the day this blueprint was written. Anything labeled **Noodlecup adaptation** is our design decision, not a T3 Code feature. No screenshots, exact pixel values, or internal T3 file paths are fabricated.

**Verified T3 Code sources** (`pingdotgg/t3code`, public GitHub):

| # | Source | What it verifies |
|---|---|---|
| V1 | `apps/web/src/components/settings/ProviderSettingsPanel.tsx` (main, fetched in full) | Panel structure: header actions ("Checked … ago" `aria-live`, refresh icon button with `aria-busy`, updates action, "Add provider" outline button), two-pane list+detail grid via container queries (`@min-[48rem]/providers`, `grid-cols-[15rem_minmax(0,1fr)]`, list height `h-[min(48rem,calc(100dvh-16.5rem))]`), `<nav aria-label="Providers">` row list, `ProviderInstanceDetail` editor, `Empty` empty state ("No providers yet. Add one to start working with an agent."), read-only `Alert variant="info"` notice, Advanced section (auto-update `Switch`, health-check interval seconds field + reset), per-instance model prefs (`hiddenModels`, `favoriteModels`, `modelOrder`), optimistic-save pattern ("Shows a change at once and takes it back if it fails"), removal confirm via destructive dialog with question + consequence, default-instance "reset to defaults" vs "remove". |
| V2 | `apps/web/src/components/settings/AddProviderInstanceDialog.tsx` (search-indexed) | Add-provider wizard dialog: `WizardPopup size="wide"`, `WizardHeader` with title/description, identity step with instance-ID validation (`/^[a-zA-Z][a-zA-Z0-9_-]*$/`, ≤64 chars), `holdHeight` to stop dialog jump on step 0, `signInAfterAdding` flag, `onCreated(instanceId)` → open the new instance after close. |
| V3 | `docs/user/providers-acp.md` (main, fetched in full) | Flow copy: **Settings → Providers → Add provider**; registry search vs. local command; **Sign in** opens the agent's account section (browser sign-in / terminal sign-in / API keys via instance **Environment variables**); **Custom models** for unlisted IDs; **Executable override** for custom binaries; per-instance env vars; native session import. |
| V4 | PR #11171 "feat(web): redesign provider settings" | "Group accounts by provider, add account filtering, and give the selected account more room. Wide windows show the list beside the editor; narrow windows open one account at a time." |
| V5 | PR #2452 "Refactor provider settings to declarative metadata" | Generic `ProviderSettingsForm` renders text/password/textarea/switch controls from declarative provider definitions, shared by the add-instance dialog **and** provider cards. |
| V6 | PR #53585 "provider sign-in opens in its own dialog, and the Account row keeps one action" | "Sign in opens a dialog. A single method starts immediately. Multiple methods get a picker. Close leaves the sign-in running, Continue sign-in …" |
| V7 | PR #9354 "feat(web): reorganize settings pages" | Settings hierarchy made compact: shorter descriptions, tighter spacing, scannable rows. |

**Noodlecup adaptations** (our calls, marked inline): grouped sections instead of T3's environment-scoped instances (Noodlecup profiles ≈ T3 provider instances, but our harness set is fixed — `pi | antigravity | opencode | mock` — no ACP registry, no remote environments); expandable detail rows for P0 (T3's two-pane is P1, see §3.3); client-side localStorage favorites for P1 (T3 persists them server-side); no enable/disable flag until a P2 backend decision (§5.4, §8-Q3).

---

## 1. Current State Audit (verified by reading the code)

### 1.1 Component inventory

| File | LOC | What it does today |
|---|---|---|
| `apps/console/src/components/settings/ProvidersSection.tsx` | 230 | Entry section rendered by `SettingsSectionContent` (`case "providers"`). Renders: notice/error `Alert`s; a 3-column grid of static harness summary cards (`displayName`, profile count, auth-method labels); one "Add Account / Key" `Button`; a **flat** list of profile `Card`s. Each card: `StatusDot` + `ProviderIcon` + name + `(harnessId · authMethod)`; a dot-joined meta line (`envVar`, `accountLabel`, `planLabel`, `quota N% used`, `model: X`, `status: Y`); optional quota summary line; then **five inline controls on one row**: Refresh (`api.discover`), Re-auth (`api.startLogin` → only shows a message telling the user to go use the Add wizard to see the URL — dead-end UX), `EnvVarEditor` (`Select`, api_key profiles only, PATCH `envVarName` + re-discover), `DefaultModelEditor` (`Select`, calls `api.discover` on mount to populate models, PATCH `defaultModel`), Delete (`window.confirm` → `api.deleteProfile`, with a 409 cascade re-confirm using `e.json.threadCount`). Shared `act(label, fn)` busy/error wrapper. |
| `apps/console/src/components/AddAccountWizard.tsx` | 331 | 5-step `Dialog` wizard: ① harness radio cards → ② auth-method radio cards (`kind`, `envVarOptions`, `supportsNoBrowser`) → ③ name `Input` → ④ api_key: env-var `Select` + password `Input` + "Save key & Test & Discover" (`createProfile` → `api.setSecret` → `discover`); oauth_cli: optional no-browser checkbox, `api.startLogin` → WebSocket (`wsUrl()`, `login_subscribe`, `login_event` output/url/exit, `login_input` code paste) with live log `<pre>` → ⑤ result (`authenticated` Check/X, account, plan, model IDs, quota or "not exposed by this harness", error `Alert`, retry/Done). Step chips are bare "Step N" labels. WS logic lives inline in this file. |
| `apps/console/src/components/ProviderIcon.tsx` | 39 | Official full-color SVG logos bundled locally (`src/assets/logos/`: `pi.svg`, `antigravity.svg`, `opencode-dark/light.svg`), `FlaskConical` for `mock`, `Terminal` fallback. Dark/light variant handling for opencode. **Compliant with the "official provider logos stay full-color" rule — reuse as-is.** |
| `apps/console/src/components/settings/SettingsView.tsx` | ~190 | Legacy 2-pane settings page + `SettingsSectionContent` (data-driven `switch`) + `SettingsNavList`. |
| `apps/console/src/components/settings/sections.ts` | 131 | `SETTINGS_SECTIONS` registry; `providers` entry: label "Providers", icon `KeyRound`, description "Provider profiles, API keys, default models, and quotas." |
| `apps/console/src/components/modules/SettingsModule.tsx` | 151 | Shell-module slots; workspace column is `mx-auto w-full max-w-3xl p-6` (**width constraint that shapes §3.3**). |
| `apps/console/src/components/ProvidersView.tsx` | ~30 | Thin compat wrapper → `<SettingsView {...props} />`. |
| `apps/console/src/App.tsx` | — | Owns `harnesses`, `profiles`, `discoveries: Record<string, ProfileDiscovery>`, `discoverLoading: Set<string>` (passed to `ModelSelector` today, **not** to `ProvidersSection`); `renderNoProfiles()` empty start page; line 567 uses `profile.defaultEffort ?? null` as the composer's initial effort. |

### 1.2 Data layer (what exists and works today)

**HTTP** (`apps/console/src/api.ts` + `apps/server/src/app.ts`, all verified):

- `GET /api/harnesses` → `HarnessInfo[]`: `{ harnessId, displayName, capabilities{manualCompaction, contextUsage, fork, editMessage}, authMethods[{id, label, kind, envVarOptions?, supportsNoBrowser?}] }`.
- `GET/POST /api/profiles`; `POST` auto-creates `credentialDir = ~/profiles/<id>` and mkdirs it.
- `PATCH /api/profiles/:id` (`PatchProfileSchema`): `name`, `defaultModel`, **`defaultEffort`**, `envVarName`, `accountLabel`, `planLabel`, `quotaSnapshotJson`, `status`, `secretRef`, `credentialDir` — all nullable/optional. **`defaultEffort` is fully supported by the API but never surfaced in the Providers UI today** (only consumed at App.tsx:567 as composer initial effort).
- `DELETE /api/profiles/:id` with `?cascade=1|true`; without cascade and with dependent threads → **409** `{ threadCount }`; cascade also closes sessions, deletes attachments, deletes the SecretStore ref.
- `POST /api/profiles/:id/secret` → write-only SecretStore (`profile:<id>:secret`); flips status to `needs_auth` if not ready. **Value is never returned.**
- `POST /api/profiles/:id/login` `{noBrowser?}` → `{loginId}`.
- `POST /api/profiles/:id/discover` → `ProfileDiscovery` `{authenticated, accountLabel?, planLabel?, models[{id,label}], quota?, error?}`; server recomputes `status` (`needs_auth` / `error` / `ready`), **clears stale account/plan labels on sign-out**, snapshots quota, and seeds `defaultModel` from the first discovered model when unset.

**WebSocket login streaming** (verified `app.ts` ~3080–3130): `login_subscribe {loginId}` **replays the buffered log** (`loginRunner.log(loginId)`) synchronously before live events, then streams `login_event {loginId, event:{type: "output"|"url"|"exit"|…, text?, url?, code?}}`; client sends `login_input {loginId, text}`. ⇒ **A resumable sign-in dialog is fully supported by the existing server with zero backend changes** (close dialog → login keeps running server-side → reopen + resubscribe replays everything). This is the seam for T3 PR #53585's "Close leaves the sign-in running, Continue sign-in" pattern (V6).

**Domain** (`packages/domain/src/schemas.ts`): `HarnessIdSchema = pi|antigravity|opencode|mock`; `ProfileStatusSchema = ready|needs_auth|rate_limited|error`; `AuthMethodKindSchema = oauth_cli|api_key`; `ProfileRecord` includes `credentialDir`, `secretRef`, `defaultEffort`, `accountLabel`, `planLabel`, `quotaSnapshotJson`, timestamps; `QuotaSnapshotSchema = {usedPct, resetsAt?, summary?}`.

**Helpers:** `parseQuota(p)` (api.ts) → `{usedPct, summary?} | null`; `profileSummary.ts` → `readyProfiles`, `profileSummaryText` (honest summary sentence, reused by Profile section); `models.ts` → `EFFORT_LEVELS` (`Default/Low/Medium/High/XHigh/Max`, `null` = clear), `flattenModels`, `filterModels`, `mergeModelsForDisplay`, effort-suffix parsing; `prefs.ts` → localStorage read/write pattern (`noodlecup:*` keys, try/catch); `CopyButton`, `StatusDot`, `cn`, `clipboard`.

### 1.3 Reusable primitives (all exist, all token-styled)

`ui/alert.tsx` (info/warning/destructive), `ui/badge.tsx` (muted/accent/success/warning/destructive/outline), `ui/button.tsx` (default/secondary/outline/ghost/destructive/destructiveSolid/success × xs/sm/md/lg/icon/icon-sm), `ui/card.tsx`, `ui/collapsible.tsx`, `ui/dialog.tsx` (Base-UI, `DialogContent title/onClose`), `ui/input.tsx` (Input/Textarea), `ui/menu.tsx` (Base-UI Menu), `ui/popover.tsx`, `ui/select.tsx` (Base-UI Select, `items`/`toSelectItems`, `""` key carries placeholder). Plus `CopyButton`, `StatusDot`, `ProviderIcon`.

### 1.4 Gap analysis vs. verified T3 Code patterns

| # | Gap (Noodlecup today) | T3 reference | Severity |
|---|---|---|---|
| G1 | Flat profile list — no grouping by harness/provider | V4: "Group accounts by provider" | High |
| G2 | No search / filter over profiles or models | V4: "add account filtering"; V1 searchable settings | High |
| G3 | Five controls crammed onto one row per profile (env Select + model Select + 3 buttons) — overflows and mis-clicks at narrow widths | V4: "give the selected account more room"; V1: config lives in the detail editor | High |
| G4 | `defaultEffort` supported by schema + PATCH but **not exposed** in the UI | T3 exposes per-instance model/effort prefs (V1 `providerModelPreferences`) | Medium |
| G5 | Delete uses native `window.confirm` — off design system, no consequence framing | V1: destructive confirm dialog with question + consequence | High |
| G6 | Re-auth is a dead end: starts login but tells user to go open the Add wizard to see the URL | V6: dedicated sign-in dialog; single method starts immediately; multiple → picker; resumable | High |
| G7 | Discovered model catalog visible once in wizard step 5, then gone; not browsable/searchable per instance | V3: models reported automatically, **Custom models**; V1: model prefs (favorites/hidden/order) | Medium |
| G8 | `credentialDir` exists on every record but is never displayed | V3: env/paths surfaced per instance (our adaptation: display + `CopyButton`) | Low |
| G9 | No honest "last checked / updated" indicator; harness cards are static | V1: "Checked … ago" `aria-live` + refresh button with `aria-busy` | Medium |
| G10 | `StatusDot` collapses `rate_limited` into generic states; no textual status vocabulary | V1: account status text (`providerAccountStatus`) | Medium |
| G11 | No enable/disable per instance | V1: `resolveProviderInstanceEnabled` + project overrides | **Backend needed — P2** (§5.4) |
| G12 | No favorite models anywhere (ModelSelector included) | V1: `favoriteModels` per provider | Medium (P1, client-only first) |
| G13 | Wizard step chips are bare "Step N"; dialog jumps between steps | V2: `WizardHeader` title/description + `holdHeight` | Low |
| G14 | Rows not keyboard-navigable; no `aria-expanded`/`aria-live` around status changes | V1: `aria-label`, `aria-busy`, `aria-live` usage | Medium |
| G15 | No empty-state design inside the section (only "No profiles yet." text); App has a separate start-page empty state | V1: `Empty`/`EmptyTitle`/`EmptyDescription` block + CTA | Medium |

---

## 2. Target: T3-style Provider Settings layout & flows

All of this lives inside the existing **Providers** settings section (registry entry unchanged; description may be shortened per V7's compact-hierarchy direction). No new settings section, no new route.

### 2.1 Section structure (top → bottom)

```
┌ notice / error Alerts (existing pattern, unchanged) ─────────────────────┐
│ Toolbar: [🔍 Search Input] [harness filter Select] [⟳ Refresh all] [+ Add provider] │
│ Summary strip (aria-live="polite"): "3 of 4 ready · 1 needs sign-in"     │
├ Harness group: [ProviderIcon] Pi ····················· [2 accounts] Badge ┤
│   ▸ instance row (status Badge, account/plan, quota chip, model)  [⋮]    │
│   ▾ instance row EXPANDED → detail inspector (§2.3)                      │
│   + "Add account to Pi" ghost row                                        │
├ Harness group: [ProviderIcon] Antigravity …                               │
├ Harness group: [ProviderIcon] OpenCode …                                  │
└ (mock group only when a mock profile exists)                              │
```

- **Toolbar** — `Input` with `Search` icon (aria-label "Search providers"); harness filter via the `Select` primitive (**never native `<select>`**): options "All harnesses" + one per harness in `harnesses` order; "Refresh all" icon button (`RefreshCw`, `aria-label="Refresh provider status"`, `aria-busy` while running — V1 pattern) that loops `api.discover` per profile sequentially and reports one honest aggregated error; primary "Add provider" `Button variant="default"` with `Plus` icon (V1 uses outline+xs; Noodlecup keeps `default` since it's the section's primary action — adaptation).
- **Summary strip** — pure helper output (`profileSummaryText` extended, §3.1): counts by status, honest pluralization, `aria-live="polite"`. Reuses `lib/profileSummary.ts` — no duplication.
- **Grouping** — one section per harness that has ≥1 profile, in `harnesses` array order; unknown/legacy harnessIds append last with `ProviderIcon` fallback. Group header: full-color `ProviderIcon` (h-4), `displayName`, count `Badge variant="muted"`, auth-method labels in `--subtle-foreground` (V7: short, scannable). Groups with zero profiles render **only** when the harness filter selects them (then they show the empty-group CTA).
- **Search/filter** — pure `filterProfiles(profiles, {query, harnessId})` (§3.1) matching name / accountLabel / planLabel / defaultModel / envVarName, case-insensitive; empty result → "No providers match …" + "Clear search" ghost button (G2, V4).

### 2.2 Instance row (collapsed)

One calm row per profile inside the group (`Card` or bordered row, `--border-hairline`, hover `--state-hover`):

```
[StatusDot] [ProviderIcon h-3.5]  work-pi  [Badge: Ready]        ← name + status
                                 pi · oauth_cli · me@example.com · Pro · quota 42% · gpt-5-high   ← meta line (existing dot-join, cleaned)
                                                              [⟳] [⋮ Menu] [▾ expand]
```

- **Status Badge vocabulary** (pure `statusBadgeMeta`, G10): `ready` → `success` "Ready"; `needs_auth` → `warning` "Needs sign-in"; `rate_limited` → `warning` "Rate limited"; `error` → `destructive` "Error"; unknown → `muted` "Unknown". `StatusDot` remains for the rail-style dot; Badge adds the textual honesty.
- **Quota honesty:** `parseQuota` → chip `quota 42% used` only when `usedPct` is a finite number; `null` → chip omitted entirely (never `0%`, never a fabricated bar). `resetsAt`/`summary` shown in the detail, not the row.
- **Row actions:** icon-only Refresh (`RefreshCw`, `aria-label="Refresh <name>"`, spins/`aria-busy` while discovering) + kebab `Menu` primitive (monochrome lucide items): **Sign in / Re-authenticate** (opens `SigninDialog`, §2.5), **Update API key…** (api_key profiles only, §2.4), **Remove…** (opens `DeleteProfileDialog`, §2.6). The env-var and model `Select`s **leave the row** and move into the detail (fixes G3; V4's "more room").
- **Expand affordance:** whole row header is a button (`aria-expanded`, Enter/Space toggles — G14); chevron `ChevronDown` rotates. Keyboard: rows are in the tab order; `Menu`/dialogs are Base-UI (focus trap, Esc).

### 2.3 Instance detail inspector (expanded, inside the group)

Expandable panel under the row (P0: `Collapsible`/conditional render — works at every width inside `max-w-3xl`; P1 option: T3-style two-pane master-detail via container queries, §3.3). Sections, each a labeled block with `--muted-foreground` captions:

1. **Status & health** — status Badge; `Updated <relative> ago` (pure `relativeUpdatedLabel(profile.updatedAt, now)` — honest, client-computed from the server timestamp; G9); last discovery `error` in a `Alert variant="destructive"` when present; "Refresh & discover" button (same as row refresh, but also refetches the catalog below).
2. **Account** — `accountLabel` / `planLabel` or honest "Not signed in"; **Sign in** button → `SigninDialog` (§2.5). Single-action row per V6 (the kebab also offers it; the detail keeps the one prominent action).
3. **Credentials** —
   - api_key: env-var `Select` (moved `EnvVarEditor`, same PATCH + re-discover behavior) + **Update API key** write-only flow (§2.4) + note "Stored in SecretStore — the value is never shown again."
   - oauth_cli: `credentialDir` path in mono text + `CopyButton` (G8; path is not a secret — it's a directory path, safe to display).
4. **Defaults** — default-model `Select` (options from the latest discovery; current value kept even when absent from catalog — existing pattern) + **default-effort `Select`** built from `EFFORT_LEVELS` in `lib/models.ts` (`Default` = `null` clears) → `api.patchProfile(id, {defaultEffort})` (G4; zero new backend). Both write-on-change with the existing busy wrapper; failures surface in the section-level error `Alert`.
5. **Model catalog** — search `Input` + list of `{id, label}` rows from the latest `ProfileDiscovery` (P1: threaded from App's `discoveries`; P0: populated by the "Refresh & discover" action, cached in section state — never auto-fires a mutating discover on expand). Each row: model id (mono), label, and a "Set default" ghost action (PATCH `defaultModel`). Quota line when present: `usedPct% used · summary · resets <resetsAt>`; when quota is `null`: honest "Quota not exposed by this harness" (existing wizard copy, reused). G7 fixed; catalog search reuses the pure filter pattern from `lib/models.ts` where shapes allow, else a tiny local pure helper (§3.1 `discoveryCatalogRows`).
6. **Danger zone** — "Remove profile" `Button variant="destructive"` → `DeleteProfileDialog` (§2.6).

### 2.4 API-key write-only update (G5-adjacent honesty rule)

`UpdateApiKeyDialog` (or inline block in the detail — P0 inline): password `Input` (`autoComplete="off"`, placeholder "New API key — stored in SecretStore only"), Save → `api.setSecret(id, value)` → **clear the input state immediately** → optional immediate `discover`. The value exists in React state only for the lifetime of the submit; it is never logged, never echoed, never persisted client-side (mirrors the existing wizard step 4 behavior — reuse that exact pattern).

### 2.5 Sign-in / re-auth dialog (replaces the dead-end Re-auth; G6, V6)

`SigninDialog` + shared `LoginFlowPanel` (extracted from `AddAccountWizard` step 4 so the wizard and the dialog share **one** implementation — rule 4):

- Open from row kebab or detail **Sign in**. If the profile's harness offers a single auth-method kind → start immediately (`api.startLogin`); multiple → method picker first (V6).
- WS: `login_subscribe {loginId}` → buffered replay + live `login_event`. Render: log `<pre>` (mono, `--surface-recessed`), URL lines with `CopyButton` when `event.type === "url"`, code/callback `Input` + Submit when `supportsNoBrowser` (sends `login_input`), honest instruction line (existing wizard copy).
- **Resumable (V6 pattern, server-verified):** the section holds `activeLogin: {profileId, loginId}`; closing the dialog does **not** cancel the server-side login (it keeps running); reopening the dialog for that profile resubscribes and the replayed log restores full context; button reads "Continue sign-in" when `activeLogin` matches. "Start over" starts a fresh `loginId`.
- Exit handling (existing): `code === 0` → auto `discover` → success state ("Sign-in completed") + Done; non-zero → error + "Start over". On success the server's discover already refreshes status/labels/quota; `onChanged()` re-syncs the section.

### 2.6 Delete with dependent-thread warning (G5)

`DeleteProfileDialog` replaces `window.confirm` entirely:

1. User clicks Remove (row kebab or detail danger zone) → dialog opens showing the profile name and an honest intro ("Delete this provider account? Its stored credential and secret will be removed.").
2. Attempt `api.deleteProfile(id)` (no cascade). On **409** (existing server contract, `e.json.threadCount`): dialog transitions to the warning state — "`<name>` is used by **N** thread(s). Deleting it also deletes their history." — with a `Button variant="destructiveSolid"` "Delete profile & N threads" and a cancel. On confirm → `api.deleteProfile(id, true)` (`?cascade=true`).
3. 404 → honest "Profile no longer exists" + refresh. No other status is swallowed.
4. Optional P1: client-side pre-count (`countThreadsForProfile(threads, profileId)` pure helper) **only if** threads are threaded into the section — the 409-driven flow is the primary path and needs zero new plumbing.

### 2.7 Add provider / instance flow (wizard restructure, V2/V5-informed)

Keep the proven 5-step flow and all its API behavior; restructure the chrome (G13):

- Steps get **titled headers** inside the dialog ("Choose provider" → "Choose sign-in method" → "Name this account" → "Connect" → "Result") with one-line descriptions (V7 compact copy), replacing bare "Step N" chips; a slim progress indicator (existing chip row, restyled with tokens) keeps position honest.
- Step 4's login branch is rendered by the shared `LoginFlowPanel` (§2.5) — single implementation.
- Name step: keep free-text (Noodlecup profiles are user-named, not slug instance IDs — adaptation; T3's slug validation V2 doesn't map to our `name: z.string().min(1)` contract). Optional inline hint: "Shown in the picker and thread composer."
- After api_key save or successful OAuth: discover → step 5 result (existing), then "Done" closes + `onChanged()`. On create-from-wizard, optionally auto-open the new profile's detail row (V2's `onCreated` → open-instance behavior; adaptation).

### 2.8 States & accessibility

- **Empty (no profiles at all):** centered block in the section — `ProviderIcon` cluster or `Terminal` icon in `--muted-foreground`, title "No provider accounts yet", one-line description, primary CTA "Add provider / key" (mirrors App's `renderNoProfiles` tone; V1's `Empty` pattern adapted to our primitives). G15.
- **Empty search results:** "No providers match …" + Clear-search ghost button.
- **Loading:** per-action busy state (existing `act()` wrapper); icon buttons get `aria-busy`; Refresh-all disables itself while running (V1 re-entry guard pattern).
- **Error:** section-level `Alert variant="destructive"` (existing `msg`) + inline field errors; discovery `error` also rendered in the detail status block so it survives scroll position.
- **Needs-auth:** `warning` Badge + prominent Sign-in CTA in both row and detail (never a silent broken state).
- **Keyboard/a11y (G14):** row header buttons with `aria-expanded`; `focus-visible:ring-2 ring-[var(--ring)]` on every interactive element (existing token pattern); dialogs/menus Base-UI (trap + Esc); summary strip `aria-live="polite"`; search `Input` `aria-label`; icon-only buttons always carry `aria-label` + `title`.

### 2.9 Two-pane master-detail rework (P1 — §8-Q1 decided: ship two-pane)

The P0 expandable-accordion row (above) is **replaced** by T3 Code's two-pane
master-detail Provider Settings layout (V1/V4: "Wide windows show the list
beside the editor; narrow windows open one account at a time"):

1. **Container width** — `SettingsView.tsx` / `SettingsModule.tsx` widen the
   workspace to full width (`w-full px-6 py-5`, no `max-w-3xl`)
   **only when `active === "providers"`**; every other Settings section keeps
   `max-w-3xl` untouched.
2. **Compact toolbar** — left: `Providers` title + honest summary strip
   (`4 of 6 ready · 2 needs sign-in`, `aria-live="polite"`, `· showing X of Y`
   while filtering); right: search `Input`, harness filter `Select`,
   Refresh-all icon button (`aria-busy`), `+ Add provider` primary button.
3. **Grid** — `lg:grid lg:grid-cols-[290px_minmax(0,1fr)] lg:gap-4`.
   - **Left master list** — bordered `Card` (`bg-[var(--surface-recessed)]`),
     independently scrollable (`lg:sticky lg:top-2 lg:self-start`,
     `lg:max-h-[calc(100dvh-13rem)]`), groups compacted by harness
     (full-color `ProviderIcon`, count `Badge`, subtle `+` add-account
     button). Rows are tight and scannable: status dot
     (`--success`/`--warning`/`--destructive` per `statusBadgeMeta`), profile
     name, secondary line (`accountLabel`/`envVarName` + `defaultModel`).
     Selection = `bg-[var(--surface-selected)]` + 2px left accent bar +
     `aria-current`. Clicking a row selects immediately — **no accordion**.
     Auto-selects the first `ready` profile (or the first profile) on mount
     and whenever the selected profile is deleted; a freshly created profile
     is selected after the wizard completes.
   - **Right detail inspector** — always populated on desktop. Header row:
     `ProviderIcon` + name + status `Badge` + ticking `"Updated … ago"`
     (`useNow`) + `Refresh & discover` + `Sign in` (oauth_cli, labeled
     `Continue sign-in` when a resumable login is running) + `Remove`
     (`DeleteProfileDialog`); `discovery.error` renders as a destructive
     `Alert` directly under the header. Sections: ① **Account &
     Credentials** `Card` (oauth_cli: account/plan label or "Not signed in"
     + `credentialDir` code box + `CopyButton`; api_key: env-var `Select`
     + write-only `UpdateApiKeyBlock`; quota row at the card foot — finite
     `usedPct` only, else honest "Quota not exposed by this harness" /
     "appears after the first discovery", never fabricated), ② **Defaults**
     `Card` (side-by-side `defaultModel` + `defaultEffort` `Select`s,
     `"default"` sentinel clears), ③ **Model Catalog** `Card` — **always
     visible**, search `Input` + count `Badge`, scrollable favorites-first
     list (`noodlecup:provider-favorites`, shared with `ModelSelector`),
     mono model id + label, `default` badge / `Set default` ghost button,
     honest empty states ("No discovery data yet — click Refresh &
     discover" / "No models match your search").
4. **Narrow (< lg)** — single-pane toggle: list OR detail, with a
   `← All providers` ghost back button (`lg:hidden`) atop the detail.
5. **Preserved** — `localDiscoveries[id] ?? discoveries?.[id] ?? null` +
   `onDiscoveryUpdated` wiring, `LoginFlowPanel`, `SigninDialog`,
   `AddAccountWizard` (+ new optional `onCreated` for post-create select),
   `DeleteProfileDialog`, `providerFavorites`, `providerGroups`, `useNow`,
   zero `window.confirm`, `ProvidersView.tsx` compat wrapper.

---

## 3. Noodlecup design-system compliance (mandatory, grep-enforceable)

1. **3-tone OKLCH zinc only.** Every color comes from `apps/console/src/theme.css` tokens: `--foreground`, `--muted-foreground`, `--subtle-foreground`, `--border`, `--border-hairline`, `--surface-raised`, `--surface-recessed`, `--surface-selected`, `--surface-selected-border`, `--state-hover`, `--state-active`, `--primary`, `--primary-foreground`, `--destructive`, `--destructive-text`, `--surface-destructive`, `--surface-destructive-border`, `--warning`, `--warning-text`, `--surface-warning`, `--surface-warning-border`, `--success`, `--ring`, `--attention`, `--popover`, `--canvas`, `--radius`. **Zero hardcoded hex in any new/modified component file** (the only hex values in the repo live in `theme.css` token definitions — untouched by this plan).
2. **Zero native `<select>`.** All dropdowns use `ui/select.tsx` (`items` + `toSelectItems`; `""` key = placeholder label). Grep gate in §5.
3. **Status colors via tokens only:** success/warning/destructive Badge variants + `color-mix` surfaces already defined in `badge.tsx`/`alert.tsx`. No new color literals.
4. **Icons:** monochrome `lucide-react` for all actions; official full-color provider logos **only** through the existing `ProviderIcon` (bundled SVGs, zero network). No new icon libraries, no emoji.
5. **Honest metrics & secrets (rule 5):** quota `null` stays hidden/`—`; no fabricated counts, versions, or "checked" times (relative labels derive from real `updatedAt`); API-key values exist only in the submitting input's state and are cleared immediately; nothing secret is logged or stored client-side.
6. **Zero duplication (rule 4):** shared login WS logic extracted once (`LoginFlowPanel`); status/quota/summary/filter/relative-time logic lives in pure `lib/` helpers with colocated tests; `profileSummary.ts`, `models.ts` (`EFFORT_LEVELS`), `CopyButton`, `StatusDot`, `ProviderIcon` reused, never re-implemented.
7. **Blueprint before code (rule 1):** this file is the blueprint; implementation PRs reference it.

---

## 4. Exact file & architecture plan

### 4.1 Pure React-free helpers — `apps/console/src/lib/` (+ colocated tests)

| File | Exports | Notes |
|---|---|---|
| `providerGroups.ts` + `providerGroups.test.ts` | `groupProfilesByHarness(profiles, harnesses): {harness, profiles}[]` (harnesses order; unknown harnessIds appended last); `filterProfiles(profiles, {query?, harnessId?}): ProfileRecord[]` (name/accountLabel/planLabel/defaultModel/envVarName, case-insensitive, empty query = all); `statusBadgeMeta(status): {variant: "success"\|"warning"\|"destructive"\|"muted", label: string}`; `quotaChip(p): string \| null` (finite `usedPct` only, else `null`); `relativeUpdatedLabel(updatedAt, now): string` ("just now / Xm / Xh /Xd ago", injectable `now`); `discoveryCatalogRows(discovery): {id,label}[]` (trimmed, deduped); `countProfilesByStatus(profiles)` for the summary strip. | All pure; no React/DOM/fetch. Tests cover: grouping order + unknown harness, filter matching, status mapping incl. unknown, quota null/NaN/0 handling, relative-label boundaries. |
| `profileSummary.ts` (existing — extend, don't duplicate) | add `summaryStripText(profiles): string` only if `profileSummaryText` can't compose (reuse `readyProfiles`); keep existing exports untouched for `ProfileSection`. | +2–3 test cases. |

### 4.2 Component decomposition — `apps/console/src/components/settings/providers/`

| File | Role | Reuses |
|---|---|---|
| `ProviderToolbar.tsx` | search Input + harness filter Select + Refresh-all + Add provider | `ui/input`, `ui/select`, `Button` |
| `ProviderGroupSection.tsx` | group header + rows + "Add account to \<harness\>" ghost row | `ProviderIcon`, `Badge`, `Card` |
| `ProviderInstanceRow.tsx` | collapsed summary row: StatusDot, name, status Badge, meta line, quota chip, Refresh icon button, kebab Menu, expand toggle (`aria-expanded`) | `StatusDot`, `Badge`, `ui/menu`, `Button` |
| `ProviderInstanceDetail.tsx` | expanded inspector (§2.3): status/health, account, credentials (env Select + update-key inline block + credentialDir `CopyButton`), defaults (model + effort Selects), catalog (search + rows + set-default), quota line, danger zone | `ui/select`, `Input`, `CopyButton`, `Badge`, `Alert`, helpers from `lib/models.ts` (`EFFORT_LEVELS`) |
| `LoginFlowPanel.tsx` | **the one** interactive-login implementation (WS subscribe/replay, log, URL+CopyButton, code input, exit handling) — extracted from `AddAccountWizard` step 4; hosted by both the wizard and `SigninDialog` | `wsUrl()`, `ui/input`, `Button`, `CopyButton` |
| `SigninDialog.tsx` | resumable sign-in dialog wrapper (§2.5): method picker when >1 kind, "Continue sign-in" when `activeLogin` matches | `ui/dialog`, `LoginFlowPanel` |
| `UpdateApiKeyDialog.tsx` *(or inline block — see §6 P0 note)* | write-only key update (§2.4) | `ui/dialog`/`Input`, `api.setSecret` |
| `DeleteProfileDialog.tsx` | 409-driven cascade confirm (§2.6), replaces `window.confirm` | `ui/dialog`, `Button destructiveSolid` |
| `AddAccountWizard.tsx` | **moved** from `components/` root (single importer: `ProvidersSection`); step titles per §2.7; step 4 delegates to `LoginFlowPanel` | `ui/dialog`, `LoginFlowPanel` |
| `ProviderEmptyState.tsx` | §2.8 empty block + CTA | `Button`, `ProviderIcon`/`Terminal` |

`settings/ProvidersSection.tsx` **stays as the entry file** (zero churn in `SettingsView.tsx`, `SettingsModule.tsx`, `settings/index.ts` exports) and becomes a thin orchestrator: props unchanged (`harnesses`, `profiles`, `notice`, `onDismissNotice`, `onChanged`) + optional new `discoveries?` prop (§4.3); owns toolbar state (query, filter, expandedId, activeLogin, busy) and composes the components above. Old `components/AddAccountWizard.tsx` is deleted after the move (its only importer is updated) — no re-export shim needed.

### 4.3 Wiring & props seam

- **Today, zero wiring changes are required** — `ProvidersSection`'s current props are sufficient for all P0 features (discovery catalog populated by explicit "Refresh & discover" in the detail, cached in section state).
- **P1 (optional, additive):** thread `discoveries: Record<string, ProfileDiscovery>` + `discoverLoading: ReadonlySet<string>` from `App.tsx` (already owns both) through `SettingsView`/`SettingsModule` → `SettingsSectionContent` → `ProvidersSection` as **optional** props (default `undefined` → lazy-fetch behavior). Additive only; no existing caller breaks.

### 4.4 Backend seam check — works TODAY vs. optional later

**Works today (verified in `apps/server/src/app.ts`), no backend changes for P0/P1:**

| Need | Route/mechanism |
|---|---|
| Harness list + auth methods + env-var options + noBrowser support | `GET /api/harnesses` |
| Create / rename / set default model / **set default effort** / env var | `POST /api/profiles`, `PATCH /api/profiles/:id` (`defaultEffort` already in `PatchProfileSchema`) |
| Write-only API key | `POST /api/profiles/:id/secret` (SecretStore; value never returned) |
| Interactive login with replayable log | `POST /api/profiles/:id/login` + WS `login_subscribe` (replays `loginRunner.log`) / `login_input` / `login_event` |
| Discover models / quota / account / plan + honest status recompute | `POST /api/profiles/:id/discover` |
| Delete with dependent-thread guard | `DELETE /api/profiles/:id` → 409 `{threadCount}` → `?cascade=true` |
| Credential dir path | `ProfileRecord.credentialDir` (display + copy; never written from UI) |

**Optional P2 extensions (each needs `packages/domain` schema + append-only migration in `packages/db/src/migrations.ts` + server route — separate blueprint/thread, listed here only so P0/P1 don't accidentally depend on them):**

1. **Enable/disable per profile** (T3 V1 enablement) — needs an `enabled` column; *until then the UI must not show a disable toggle* (honesty: no fake controls).
2. **Server-persisted favorites / hidden models / model order** (T3 V1) — P1 alternative is client-only localStorage favorites via the `prefs.ts` pattern (honest scope note: per-browser, not per-server).
3. **Custom CLI/binary path per instance** (T3 V3 "Executable override") — new field; `credentialDir` is not a substitute.
4. **Server-side provider health scheduler** ("Checked X ago" from a real probe loop, T3 V1) — P0/P1 use the honest client-computed `updatedAt` label instead; a real probe interval is a server feature.
5. **Provider version updates** (T3 `ProviderUpdatesAction`) — bridge-level; out of scope entirely.

---

## 5. Phased build plan

### P0 — Core rebuild (console-only, zero backend changes)

1. `lib/providerGroups.ts` + tests (TDD: red → green).
2. `ProviderToolbar`, `ProviderGroupSection`, `ProviderInstanceRow`, `ProviderEmptyState`.
3. `ProviderInstanceDetail` (all §2.3 blocks; env Select + effort Select + model Select + credentialDir/CopyButton + catalog + quota line).
4. `DeleteProfileDialog` (409-driven) — **remove every `window.confirm`** from the providers flow.
5. Move `AddAccountWizard` → `providers/`; add step titles; extract `LoginFlowPanel` from its step 4 (same behavior, no regression); wire `SigninDialog` to replace the dead-end Re-auth message (resumable via `activeLogin`).
6. `ProvidersSection` orchestration rewrite (props unchanged; optional `discoveries` ignored in P0).
7. a11y pass (§2.8): aria-expanded/labels/live, focus rings, keyboard row toggle.

**P0 acceptance:** all §6 checklist items pass; visual parity of *behavior* with today (no lost functions: refresh, re-auth, env var, default model, delete-cascade, wizard, quota display all still work).

### P1 — T3 polish

1. Thread `discoveries`/`discoverLoading` through the settings seam (§4.3) so the detail catalog is live without manual discover.
2. Optional two-pane master-detail at wide widths via container queries (T3 V1/V4 pattern) with the expandable row as the narrow fallback — decide per §8-Q1.
3. Client-only favorite models (`prefs.ts` pattern + `Star`/`StarOff` lucide icons) in the detail catalog **and** `ModelSelector` (shared pure helper for the prefs read/write).
4. Wizard progress polish (titled steps done in P0; add `holdHeight`-style stable dialog height — measure tallest step, set min-height via token-safe inline style).
5. Summary strip `aria-live` + relative "Updated … ago" ticking (interval-driven re-render of the label only, V1's subscribe-in-label pattern).

### P2 — Optional backend extensions (separate blueprints; do not start without user go-ahead)

Enable/disable flag; server-persisted model prefs; custom binary path; health-probe scheduler. Each: domain schema change → append `MIGRATION_00N_SQL` → server route → console UI. **Zero SQL outside `packages/db/`.**

---

## 6. Verification checklist (run all before declaring done)

**Automated:**

```sh
pnpm --filter @noodlecup/console typecheck        # strict TS
pnpm --filter @noodlecup/console build            # vite build
pnpm vitest run apps/console                      # colocated lib tests (root vitest.config.ts includes apps/*/src)
pnpm test                                         # full suite — no regressions elsewhere
```

**Grep gates (must be zero matches in new/changed files):**

```sh
rg -n "#[0-9a-fA-F]{3,8}\b" apps/console/src/components/settings/providers apps/console/src/lib/providerGroups.ts
rg -n "<select[\s>]" apps/console/src/components/settings/ apps/console/src/components/settings/providers
rg -n "window\.confirm" apps/console/src/components/settings/
rg -n "console\.(log|error|warn)" apps/console/src/components/settings/providers   # no secret/metric logging
```

**Manual UI checks (desktop ≥1280px and mobile 390px width):**

1. Empty state → CTA opens wizard → full 5-step flow works for an api_key profile (key saved, discover runs, catalog shows) **and** an oauth_cli profile (log streams, URL copyable, code paste or browser flow, exit 0 → auto-discover).
2. Start a login, **close the SigninDialog mid-flow**, reopen → log replays ("Continue sign-in"), login still completes.
3. Delete a profile used by threads → 409 dialog shows real thread count → confirm → cascade deletes; delete an unused profile → no dialog warning path.
4. Quota: profile with `quotaSnapshotJson: null` shows **no** quota chip and the honest "not exposed" line in the detail; a real snapshot shows `%` + summary. Never a fabricated number.
5. API key: type a key, save, reopen the update block → input empty; browser devtools/network show the value once, never in any list/tooltip/log.
6. Keyboard-only: Tab to a row → Enter expands detail → Tab through Selects (Base-UI keyboard) → Esc closes dialogs/menus; focus ring visible on every stop.
7. Search "xyz" with no matches → honest empty result + Clear; filter by harness groups correctly; Refresh-all disables while running and reports one honest error if a profile fails.
8. Effort Select writes `defaultEffort` (verify via PATCH in network tab) and composer picks it up on next thread (App.tsx:567 path).
9. Mobile 390px: toolbar wraps, rows don't overflow, detail blocks stack, kebab Menu reachable.
10. `pnpm --filter @noodlecup/console typecheck && pnpm --filter @noodlecup/console build` clean on the final commit.

---

## 7. Out of scope (explicit)

- ACP-registry-style provider discovery, remote environments, provider CLI version updates, native session import (T3 features with no Noodlecup backend analogue).
- Any change to held branches (`mobile`, `e4d1c47`), to `packages/db` migrations, or to server routes in P0/P1.
- Renaming/restructuring other settings sections (only the Providers section content changes; registry entry text may be trimmed per V7).

## 8. Open decisions for the user (confirm before implementation)

| # | Decision | Recommendation |
|---|---|---|
| Q1 | Detail inspector: **expandable-in-row (P0)** vs. T3-style **two-pane master-detail** (needs width; settings column is `max-w-3xl`) | **DECIDED (P1):** ship two-pane master-detail — `max-w-3xl` lifted for `providers` only (§2.9); the P0 accordion is retired |
| Q2 | Favorites: **client-only localStorage** (P1, per-browser) vs. wait for server persistence (P2) | Client-only now, honest label; server persistence later |
| Q3 | Enable/disable per profile: defer to P2 backend, or omit the concept entirely? | Defer — never render a fake toggle |
| Q4 | Register this blueprint in `docs/agent-history/blueprints-index.md` during implementation (not now — planning-only task) | Yes, at first implementation commit |
| Q5 | Keep or retire the `ProvidersView.tsx` compat wrapper | Keep until `App.tsx` migrates off it; retire in a later cleanup |
| Q6 | Effort semantics: profile-level `defaultEffort` (what the API already supports) as the home for the new selector — confirm this is right vs. per-thread-only | Profile-level; composer already seeds from it (App.tsx:567) |
