# Noodlecup — Custom Model Selector Blueprint

> Branch base: `refactor/console-modular-ui` (`5be76b9`).
> Owner: `pi` / `nvidia/qwen/qwen4-35b-a3b`.
> Zero backend/schema changes required — `PatchThreadSchema` already supports `{ profileId, model, effort }`.

---

## 1. Visual Structure (Popover anchored above the Composer model button)

Uses `@base-ui/react/popover` (copy-owned wrapper in `apps/console/src/components/ui/popover.tsx`) styled with BB OKLCH tokens (`--popover`, `--border`, `--surface-selected`, `--surface-raised`, `--muted-foreground`, `--subtle-foreground`, `--primary`, `--ring`).

```text
┌───────────────────────────────────────────────────────────────────┐
│  [All]  [agy · GravityUae]  [agy · Gravity782]  [pi · Work]  …   │  ← Top: horizontal provider/profile icon tabs (scrollable)
├───────────────────────────────────────────────────────────────────┤
│  Model A                                      GravityUae  ✓      │  ← Middle: vertical model list, FIXED height
│  Model B                                      GravityUae         │     (e.g. h-[220px] overflow-y-auto)
│  Model C                                      pi-work            │     Each row shows model label + profile.name
│  Model D                                      Gravity782         │     (the name entered when adding the profile!)
│  …                                                                │
├───────────────────────────────────────────────────────────────────┤
│  Effort:  [Default]  [Low]  [Medium]  [High]  [XHigh]  [Max]     │  ← Horizontal effort level selector
├───────────────────────────────────────────────────────────────────┤
│  🔍  Search models across all providers…                          │  ← Bottom: search input across ALL profiles/providers
└───────────────────────────────────────────────────────────────────┘
```

## 2. Exact Requirements

1. **Trigger button (in `Composer.tsx` next to `+`):**
   - Replaces the native `<select aria-label="Model">`.
   - Compact borderless ghost trigger showing active model label (or default model), subtle effort badge when set (e.g. `high`), and `ChevronDown`.
   - Accessible (`aria-label="Select model"`, opens upward above composer).
2. **Top — Horizontal Provider / Profile Icon Selector:**
   - Displays every configured profile horizontally (`overflow-x-auto`) with a distinct monochrome harness icon (`lucide-react`: e.g. `Sparkles`/`Globe` for `antigravity`, `Terminal` for `pi`, `Code2` for `opencode`, `FlaskConical` for `mock`) + short label (**showing `profile.name`**, the name entered while adding the profile!).
   - Include an active selection pill (`--surface-selected` + `--surface-selected-border`). Clicking a profile filters the model list to that profile.
3. **Middle — Vertical Model List (Fixed Height + Overflow):**
   - Fixed height container (`h-[220px] overflow-y-auto`) so the popover never jumps in height while filtering or switching providers.
   - Each model row displays:
     - Model label / ID on the left.
     - **`profile.name`** (the exact custom name given when adding the provider profile) as a crisp badge/meta label on the right (always visible when searching across all providers or viewing `All`).
     - `Check` icon on the currently active `(profileId, model)` match.
   - Clicking a row atomically calls `onSelectModel({ profileId, model })` (switches both profile & model cleanly via `ws.patchActive`) and closes the popover.
4. **Effort Levels — Horizontal Listing:**
   - Compact horizontal pill row below the model list: `Default` (`null`), `Low` (`low`), `Medium` (`medium`), `High` (`high`), `XHigh` (`xhigh`), `Max` (`max`).
   - Selecting an effort calls `onEffortChange(effort)` (persists via `ws.patchActive({ effort })` immediately without closing the popover so users can tweak model + effort together).
5. **Bottom — Search Filter Across ALL Providers:**
   - Search `<input>` pinned at the bottom of the popover (`placeholder="Search models across providers…"`).
   - **Critical behavior:** When search query is non-empty, filter **across ALL profiles/providers** (ignoring the active top tab filter) matching model `id`, model `label`, `profile.name`, or `profile.harnessId` case-insensitively.
   - Results display **`profile.name`** clearly on every row so duplicate models across different accounts (e.g., `GravityUae` vs `Gravity782`) are unambiguously distinguishable!
   - When search is empty, respect the selected top provider/profile tab (defaulting to the active thread's profile).
   - Show a friendly empty state if no models match, and lazily trigger discovery for profiles missing from `discoveries` when the popover opens (non-blocking, with a subtle loading indicator).

## 3. Clean Module Boundaries (Agent-Friendly)

- `apps/console/src/components/ui/popover.tsx` — copy-owned `@base-ui/react/popover` wrapper (~40L).
- `apps/console/src/lib/models.ts` — pure helpers: `EFFORT_LEVELS`, `flattenModels(profiles, discoveries)`, `filterModels(entries, { query, profileId })` (~60L).
- `apps/console/src/lib/models.test.ts` — Vitest unit tests covering cross-provider search ignoring active tab, `profile.name` preservation on duplicate model IDs, empty-query scoping, and effort constants.
- `apps/console/src/components/ModelSelector.tsx` — custom popover component (~180–220L).
- `apps/console/src/state/useWorkspace.ts` — expose `discoveries`, `discoverProfile(id)`, and `ensureAllDiscovered()` so the selector searches across **all** profiles cleanly.
- `apps/console/src/components/Composer.tsx` & `apps/console/src/App.tsx` — swap native `<select>` for `<ModelSelector>` and wire `onSelectModel({ profileId, model })` + `onEffortChange(effort)`.

## 4. Verification Criteria
- `pnpm --filter @noodlecup/console typecheck && pnpm --filter @noodlecup/console build && pnpm test` all pass.
- No SQL or backend schema edits.
- Headless Chrome screenshot verifying the open/closed selector renders cleanly on dark BB theme (check no overflow clipping or z-index bugs).
