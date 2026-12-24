# Model Discovery & Working-Model Filtering Blueprint

## Root Causes Diagnosed (Live)
1. **Missing `qwen/qwen4-35b-a3b` under `PI782` (`pi`):**
   - `PI782` runs with an isolated `--agent-dir ~/.noodlecup/profiles/<id>/`, which starts with an empty `models-store.json` (`{}`) and no `models.json`.
   - `pi --list-models` therefore falls back to its stale built-in list (13 NVIDIA models, missing `qwen/qwen4-35b-a3b` and with older context-window metadata).
   - The host's `~/.pi/agent/models-store.json` (20 kB) and `~/.pi/agent/models.json` contain the full catalog including `qwen/qwen4-35b-a3b` (`1.0M` context).
2. **Unusable `anthropic/*` models (and missing `nvidia/*`) under `Opencode782` (`opencode`):**
   - `Opencode782` is saved in SQLite with `env_var_name = 'ANTHROPIC_API_KEY'`, so `childEnv` injects that key and strips `NVIDIA_API_KEY`.
   - `OpencodeBridge.discover()` blindly returns every model line from `opencode --standalone models` without checking whether each provider's API key actually authenticates (`200 OK`) — so invalid/misconfigured providers pollute the selector with unusable models.
   - `ProvidersView.tsx` currently does not display or let users edit a profile's `envVarName`.

## Non-Goals
- **Never** copy `auth.json`, `mcp-auth.json`, or any credential/secret from `~/.pi/agent/` into a profile dir.
- **Never** print, log, or leak raw API keys in responses, errors, or tests.
- **Never** silently mutate the user's existing SQLite profile secret or `env_var_name`.

## 1. Non-Secret Catalog Seeding in `PiBridge` (`packages/bridges/src/pi/index.ts`)
Add `seedPiCatalogIfEmpty(agentDir: string, hostAgentDir?: string): void`:
- Source defaults to `join(homedir(), ".pi", "agent")`.
- For **`models-store.json`**: if target file is missing or its trimmed content is empty / `"{}"`, and source exists & parses as a non-empty JSON object, copy it with mode `0o600`.
- For **`models.json`**: if target file is missing and source exists, parse JSON and copy **only if** every provider's `apiKey` (when present) is an env-var reference (`$VAR`), never a literal secret string.
- Never copy `auth.json`, `mcp-auth.json`, `settings.json`, or any other file.
- Call `seedPiCatalogIfEmpty(agentDir)` in both `discover()` and `openSession()` (guarded by `try/catch` so missing host dir is harmless).
- Also parse the optional context-window column from `pi --list-models` (`parts[2]`) if available (keeping `{ id, label }` backward compatible).

## 2. Real Provider Key Verification & Model Filtering in `OpencodeBridge` (`packages/bridges/src/opencode/index.ts`)
Add a clean, injectable probe helper `probeProviderModelsEndpoint(envVarName: string, apiKey: string, fetchImpl?: typeof fetch): Promise<boolean>` (exported in `packages/bridges/src/util.ts` or `opencode/index.ts`):
- Maps known API key env vars via a **data table** (`PROVIDER_PROBES`):
  - `ANTHROPIC_API_KEY` → `https://api.anthropic.com/v1/models` with header `x-api-key` + `anthropic-version: 2023-06-01`
  - `OPENAI_API_KEY` → `https://api.openai.com/v1/models` with `Authorization: Bearer <key>`
  - `NVIDIA_API_KEY` → `https://integrate.api.nvidia.com/v1/models` with `Authorization: Bearer <key>`
  - `GEMINI_API_KEY` / `GOOGLE_API_KEY` → `https://generativelanguage.googleapis.com/v1beta/models?key=<key>`
- Uses `AbortSignal.timeout(4000)`. Returns `true` ONLY on HTTP `2xx`; returns `false` on `401`/`403` (definite auth failure); returns `null` (inconclusive — keep provider!) on network error/timeout so offline/transient blips never hide working models.
- In `OpencodeBridge.discover()`:
  - Check each resolved secret via the probe.
  - Exclude models whose provider prefix (`id.split("/")[0]`) corresponds to a **definitely rejected (`false`)** provider key.
  - Keep free `opencode/*` models (`*-free` or `opencode` prefix) and any provider returned as connected by `auth list` whose key was not rejected.
  - If an env-var key was rejected (`false`), set `authenticated = false` when no other working connection exists (and leave `accountLabel` unset for the rejected provider so the UI never claims `"Anthropic"` is connected when the key fails!).

## 3. Show & Edit `envVarName` in `ProvidersView.tsx` (`apps/console/src/components/ProvidersView.tsx`)
- Display `profile.envVarName` subtly on `api_key` profile cards (e.g. `api_key · ANTHROPIC_API_KEY`).
- Provide a small `Select` on `api_key` profiles allowing the user to switch `envVarName` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `NVIDIA_API_KEY`) via `api.patchProfile(profile.id, { envVarName })` and refresh discovery immediately — no manual DB editing ever needed!

## 4. Tests & Verification
- Unit tests in `packages/bridges/src/bridges.test.ts`:
  - `seedPiCatalogIfEmpty`: copies `models-store.json` + safe `$ENV` `models.json`, **refuses** to copy inline literal `apiKey`, **never** copies `auth.json`.
  - `OpencodeBridge` / probe helper: `401` excludes `anthropic/*` models while keeping `opencode/*` free models; `200` keeps `nvidia/*`; network error (`null`) fails open without hiding models.
- `pnpm -r build && pnpm -r typecheck && pnpm test`
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
