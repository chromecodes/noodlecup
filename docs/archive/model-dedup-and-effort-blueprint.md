# Noodlecup — Model Effort Deduplication & Working Effort Control Blueprint

> Branch base: `refactor/console-modular-ui`.
> Root causes verified live:
> 1. **`agy models` returns 4 effort-variant rows per model** (`gemini-helium-low/medium/high/xhigh`, `gemini-4-hydrogen-low/medium/high/xhigh`), causing duplicate rows inside `ModelSelector`.
> 2. **`SessionManager.getOrCreate()` caches the live session forever** without checking whether `model`, `effort`, `profileId`, or `permissionMode` changed — so changing effort/model mid-chat did **nothing** on already-open sessions.
> 3. **`openAcpSession()` in `packages/bridges/src/acp/client.ts` never forwarded `opts.effort`** to ACP agents (unlike Pi, which already passes `--thinking <effort>`).

---

## 1. Deduplication & Canonical Variant Mapping (`apps/console/src/lib/models.ts`)

- Recognize effort suffixes on model IDs & labels:
  - ID suffix regex: `-(minimal|none|low|medium|high|xhigh|max)$` (case-insensitive)
  - Label suffix regex: `\s*\((Minimal|None|Low|Medium|High|XHigh|Max)\)\s*$` (case-insensitive)
- Extend `ModelEntry` with:
  - `baseModelId: string` (e.g. `gemini-helium`, `gemini-4-hydrogen`, or unchanged `qwen/qwen4-35b-a3b`)
  - `label: string` (clean base label, e.g. `Gemini Helium`, `Gemini Hydrogen`)
  - `variants: Partial<Record<EffortValue, string>>` (non-empty only when the provider actually encodes efforts in model IDs)
  - `modelId: string` (default representative wire ID, e.g. `medium` -> `high` -> first available)
- **Grouping key:** `${profileId}:${baseModelId}` — keeps identical models on **different profiles** (`GravityUae` vs `Gravity782`) as separate rows so account ownership stays explicit!
- **Pure resolver helpers:**
  - `resolveModelForEffort(entry, effort)`:
    - If `entry` has `variants`:
      - If `effort` is set and `entry.variants[effort]` exists -> return `{ model: entry.variants[effort], effort }`.
      - Else pick preferred fallback (`medium` -> `high` -> `low` -> first variant key) and return `{ model: fallbackWireId, effort: fallbackEffort }`.
    - If `entry` has no `variants` (e.g. `pi`, `opencode`): return `{ model: entry.modelId, effort }`.
  - `detectModelEffort(entry, wireModelId)`: returns the effort key matching `wireModelId` inside `entry.variants`, or `null`.
  - `availableEffortsForEntry(entry)`: returns `Object.keys(entry.variants)` when grouped, or `null` (meaning all standard effort pills enabled) for non-grouped models.

## 2. `ModelSelector.tsx` UX Updates
- Render **one row per base model per profile** (8 `agy` rows collapse cleanly into 2 rows: `Gemini Helium` and `Gemini Hydrogen`!).
- Trigger label displays the **clean base label** (`Gemini Helium`) + effort badge (`HIGH`) — never redundant `Gemini Helium (High)` + `HIGH`!
- Clicking a model row calls `onSelectModel({ profileId, model, effort })` resolved via `resolveModelForEffort(entry, currentEffort)`.
- Clicking an **Effort** pill:
  - If the active model has `variants`: calls `onSelectModel({ profileId, model: variantWireId, effort: level.value })` so the **wire model ID updates immediately**!
  - Dims/disables effort pills not present in `availableEffortsForEntry(activeEntry)` (with tooltip `"Not offered for this model"`).
  - For non-grouped models (`pi`, `opencode`): calls `onEffortChange(level.value)`.

## 3. Working Effort Propagation (`packages/bridges` + `apps/server`)
- **`packages/bridges/src/acp/client.ts` (`openAcpSession`):**
  - After `session/set_model`, if `sessionId && opts.effort`, check whether `opts.model` already ends with `-${opts.effort}` (variant-encoded model like `agy`). If **not**, send best-effort `session/set_config_option` (`configId: "reasoning_effort"`, fallback `configId: "thought_level"`, `value: opts.effort`) inside a `try/catch` so agents that lack the option still open cleanly.
- **`apps/server/src/runtime/session-manager.ts`:**
  - Store `configKey` (`${profile.id}|${thread.model ?? ""}|${thread.effort ?? ""}|${thread.permissionMode}`) on `LiveSession`.
  - In `getOrCreate(threadId)`: if an existing idle session (`!existing.running`) has a **different** `configKey`, close it cleanly and open a fresh session with the updated `model` / `effort` / `profile` / `permissionMode` (preserving `resumeSessionId` when `profileId` is unchanged!).

## 4. Tests & Verification
1. `apps/console/src/lib/models.test.ts`:
   - 8 `agy` rows collapse into 2 base models (`Gemini Helium`, `Gemini Hydrogen`) with 4 variants each.
   - Same base model on 2 different `agy` profiles stays as 2 distinct rows (distinct `profileName`).
   - Selecting `Low` / `High` / `XHigh` resolves exact wire IDs (`gemini-helium-low` / `-high` / `-xhigh`).
   - Non-grouped `pi`/`opencode` models preserve `modelId` unchanged and leave all effort pills enabled.
   - Cross-provider search matches base label, model ID, and variant IDs.
2. `packages/bridges/src/bridges.test.ts`:
   - Fake-ACP test asserts `session/set_config_option` sends `reasoning_effort` when `opts.effort` is set on a non-variant model, and skips it when `opts.model` already encodes `-${opts.effort}`.
3. `apps/server/src/server.test.ts`:
   - Updating `thread.effort` or `thread.model` on an idle thread reopens the session with the **new** `opts.effort` / `opts.model` (verified via spy bridge).
4. Full suite: `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`.
