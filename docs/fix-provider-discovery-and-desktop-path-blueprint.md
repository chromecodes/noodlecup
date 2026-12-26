# Fix Provider Model Discovery & Desktop CLI `PATH` Blueprint

**Status:** Executing (bug fix from live desktop app report 2026-12-26)
**Scope:** `packages/bridges/src/**`, `apps/console/src/**`. Zero SQL changes, zero secrets touched.

## 1. Verified Root Causes
1. **GUI desktop `PATH` missing user CLI directories:** Running `env -i HOME=$HOME PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin which opencode pi agy` returned empty. Inside `@noodlecupdesktop` launched from a `.desktop` entry (no interactive `~/.bashrc`), `pi` (`~/.nvm/versions/node/*/bin/pi`) and `opencode` (`~/.opencode/bin/opencode`) fail with `ENOENT`.
2. **Silent `ENOENT` swallowing in bridge `discover()`:** Both `PiBridge.discover` (`packages/bridges/src/pi/index.ts:410`) and `OpencodeBridge.discover` (`packages/bridges/src/opencode/index.ts:181`) ignored `res.code !== 0` when listing models, returning `{ authenticated: true, models: [], quota: null }` with no error.
3. **Stale discovery cache shadowing in `ProvidersSection.tsx` & `useWorkspace.ts`:** `ProvidersSection.tsx:198` read `discoveries?.[profile.id] ?? localDiscoveries[profile.id] ?? null`, so an explicit **"Refresh & discover"** wrote `localDiscoveries` without ever overriding the shell's stale `discoveries[profile.id]` (and never refreshed `ModelSelector`).

## 2. Systematic Fixes
1. **Pure cross-platform CLI `PATH` augmentation (`packages/bridges/src/util.ts`):**
   - Add `augmentPath(currentPath?: string, home?: string): string` appending only existing user CLI bin dirs (`~/.local/bin`, `~/.opencode/bin`, `~/.bun/bin`, `~/.cargo/bin`, newest `~/.nvm/versions/node/*/bin`, `/opt/homebrew/bin`, `/usr/local/bin`) with deduplication.
   - Apply `augmentPath` in `childEnv()`, `runCommand()`, `spawnLogin()`, and `binaryExists()` — works identically in Electron desktop, headless servers, and systemd services without spawning a login shell.
   - Note: `PiBridge.discover` and `OpencodeBridge.discover` also use `resolveBinary` via the augmented `PATH`.
2. **Honest `discover()` error reporting (`packages/bridges/src/pi/index.ts`, `packages/bridges/src/opencode/index.ts`):**
   - When the model-list CLI returns `code !== 0` and `models.length === 0`, return `error` with the concise trimmed stderr/reason (never silently claim success with zero models).
3. **Single fresh discovery cache (`ProvidersSection.tsx`, `useWorkspace.ts`, `App.tsx`, `SettingsModule.tsx`, `SettingsView.tsx`, `modules/types.ts`):**
   - Reverse precedence in `ProvidersSection.tsx` to `localDiscoveries[profile.id] ?? discoveries?.[profile.id] ?? null`.
   - Add `setDiscovery(profileId, discovery)` on `useWorkspace` and wire optional `onDiscoveryUpdated` from `App` → `ModuleContext` → `SettingsModule` → `SettingsView` → `ProvidersSection` so explicit refreshes update `Settings → Providers` **and** `ModelSelector` together.

## 3. Verification Criteria
- `pnpm -r build && pnpm -r typecheck && pnpm test` green (incl. new `augmentPath` + non-zero `discover()` error unit tests).
- Zero hardcoded hex colors, zero native `<select>`.
- Repack desktop app (`pnpm --filter @noodlecup/desktop run pack`), restart `@noodlecupdesktop`, and verify live `POST /api/profiles/:id/discover` returns real models for **all 3** harnesses (`PI782`, `Opencode782`, `Gravity782`).
