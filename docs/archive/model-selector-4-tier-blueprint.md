# Custom Model Selector — 4-Tier Fixed Layout Blueprint

## Goal
Redesign the custom `ModelSelector` popover into **4 clean, fixed-height tiers** (+ bottom search) and deduplicate duplicate provider tabs/models:

```
| Provider Icon List |  (h-10, horizontal, icons only — 1 icon per unique harnessId)
| Config Name List   |  (h-9,  horizontal — profile names for selected provider)
| Model Name List    |  (h-[220px], vertical scroll — merged per harnessId:baseModelId when viewing multiple configs)
| Reasoning Selector |  (h-9,  horizontal — effort pills)
| Search Input       |  (cross-provider search)
```

## Non-Goals
- Do NOT edit `ProviderIcon.tsx`, `Sidebar.tsx`, `ProvidersView.tsx`, `Composer.tsx`, `NewThreadView.tsx`, `App.tsx`, `theme.css`, or any backend/domain/db files.
- Do NOT break existing `flattenModels` / `filterModels` / `resolveModelForEffort` / `detectModelEffort` / `availableEffortsForEntry` exports or tests in `models.test.ts`.
- Zero hardcoded hex colors — use BB OKLCH tokens only.

## 1. Pure Helpers (`apps/console/src/lib/models.ts` + `apps/console/src/lib/models.test.ts`)
Add (keeping all existing exports intact):

1. `uniqueHarnesses(profiles: readonly ProfileRecord[]): Array<{ harnessId: string; profiles: ProfileRecord[] }>`
   - Groups profiles by `harnessId` preserving first-seen order (so two `antigravity` profiles become **one** `antigravity` entry with `profiles: [Gravity782, GravityUae]`).
2. `mergeModelsForDisplay(entries: readonly ModelEntry[], preferredProfileId?: string | null): MergedModelEntry[]`
   - Where:
     ```ts
     export interface MergedModelEntry {
       key: string;                 // `${harnessId}:${baseModelId}`
       harnessId: string;
       baseModelId: string;
       label: string;
       primary: ModelEntry;         // chosen representative (preferredProfileId match first, else first)
       configs: ModelEntry[];       // all underlying per-profile entries owning this model
     }
     ```
   - Collapses identical `${harnessId}:${baseModelId}` across multiple profiles of the same provider into **one** row, so e.g. `Gemini Helium` on `Gravity782` + `GravityUae` renders **once** when viewing `All` configs under `antigravity`.
   - When filtering to a single specific `profileId`, `configs` naturally has length `1` and `primary` is that profile's entry.
3. Extend `ModelFilter` with optional `harnessId?: string | null`:
   - When `query` is empty:
     - If `profileId` is set (and not `"all"`), filter to `entry.profileId === profileId`.
     - Else if `harnessId` is set (and not `"all"`), filter to `entry.harnessId === harnessId`.
     - Else return all entries.
   - When `query` is non-empty: search across ALL providers/profiles (unchanged).

Add unit tests in `apps/console/src/lib/models.test.ts`:
- `uniqueHarnesses` merges two `antigravity` profiles into one harness group.
- `mergeModelsForDisplay` merges duplicate `gemini-helium` across two `antigravity` profiles into 1 row, preferring `preferredProfileId` as `primary`.
- `filterModels` with `harnessId` scopes to that provider when `profileId` is `"all"`, and still searches globally when `query` is non-empty.

## 2. `apps/console/src/components/ModelSelector.tsx`
State:
- `providerTab`: `ALL_TAB` or a `harnessId` (e.g. `"antigravity"`, `"pi"`, `"opencode"`).
- `configTab`: `ALL_TAB` or a specific `profile.id`.
- On open: initialize `providerTab` to `activeProfile?.harnessId ?? ALL_TAB` and `configTab` to `activeProfileId ?? ALL_TAB` (so reopening highlights the user's current provider & config immediately!).

Exact 4 fixed-height rows (+ bottom search):
1. **Provider Icon List (`flex h-10 items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] px-2`):**
   - **Icons ONLY — zero text labels!**
   - `All` button (`<Layers className="h-4 w-4" />`, `title="All providers"`, `aria-label="All providers"`).
   - One icon button per `uniqueHarnesses(profiles)` item (`<ProviderIcon harnessId={h.harnessId} className="h-4 w-4" />`, `title={h.harnessId}`, `aria-label={h.harnessId}`, spinner if any profile in `h.profiles` is discovering).
   - Clicking sets `providerTab = h.harnessId` and resets `configTab` to `h.profiles.length === 1 ? h.profiles[0]!.id : ALL_TAB`.
2. **Config Name List (`flex h-9 items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] px-2`):**
   - Shows configs belonging to `providerTab` (or all profiles when `providerTab === ALL_TAB`).
   - When `configsForProvider.length > 1`, show an `"All"` pill first, then one compact text chip per `profile.name` (`Gravity782`, `GravityUae`, etc.).
   - When `configsForProvider.length === 1`, show that single config's name chip selected (keeps row height locked at `h-9`).
3. **Model Name List (`h-[220px] overflow-y-auto p-1.5`):**
   - Renders `mergeModelsForDisplay(visible, preferredConfigId)`:
     - Each row shows clean base `entry.label` (single line, truncated).
     - Subtle right badge: if `entry.configs.length > 1` show `${entry.configs.length} configs`; else show `entry.primary.profileName`.
     - Check mark when `activeEntry` belongs to this row (`entry.configs.some(c => c.key === activeEntry.key)` when `configTab === ALL_TAB`, or `entry.primary.key === activeEntry.key`).
     - Clicking selects `entry.primary` with `resolveModelForEffort(entry.primary, effectiveEffort)` and closes the popover.
4. **Reasoning Selector (`flex h-9 items-center gap-1 overflow-x-auto border-t border-[var(--border-hairline)] px-2`):**
   - Existing `EFFORT_LEVELS` horizontal pills (stays fixed height `h-9`, popover stays open on click).
5. **Bottom Search Input** (unchanged cross-provider search).

## 3. Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm vitest run apps/console/src/lib/models.test.ts`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/ModelSelector.tsx apps/console/src/lib/models.ts` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
