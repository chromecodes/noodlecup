# API Key Validation & SecretStore Concurrency Blueprint

**Status:** Active  
**Scope:** `@noodlecup/bridges` (`util.ts`, `pi/index.ts`, `opencode/index.ts`), `@noodlecup/server` (`secrets/store.ts`, `app.ts`), `apps/console` (`SigninDialog.tsx`) + unit tests  
**No DB migrations required. No mobile changes.**

---

## 1. Root Causes (Verified Live)

1. **`PiBridge.discover()` never validated API keys** (`packages/bridges/src/pi/index.ts`):
   - Returned `authenticated = Object.values(resolvedSecrets).some((v) => v.length > 0)`, so literally any non-empty string (e.g. a 4-char corrupted key on `PI782`) showed `status: "ready"` ("OK").
2. **`NVIDIA_API_KEY` probe hit an unauthenticated endpoint** (`packages/bridges/src/opencode/index.ts`):
   - `GET https://integrate.api.nvidia.com/v1/models` returns `200 OK` even for garbage keys (`PI782`, 4 chars) and rejected keys (`PInoodle`, 75 chars).
   - Verified live against `POST https://integrate.api.nvidia.com/v1/chat/completions` with `{ model, messages: [{ role: "user", content: "." }], max_tokens: -1, stream: false }` using a real model from the profile/catalog:
     - `PI782` (4 chars) → `401 Unauthorized` in `128 ms` (`Invalid JWT serialization: Missing dot delimiter(s)`)
     - `PInoodle` (75 chars) → `403 Forbidden` in `201 ms` (`Authorization failed`)
     - `PIflow` (valid 70-char key) → `400` in `244 ms` (gateway auth passed; rejected `max_tokens: -1` before inference — zero tokens billed)
3. **Inconsistent secret trimming:** `AddAccountWizard.tsx` trimmed secrets before `POST /api/profiles/:id/secret`, whereas `SigninDialog.tsx` and the server route did not.
4. **`EncryptedFileStore` concurrent read-modify-write race** (`apps/server/src/secrets/store.ts`):
   - Concurrent `set()` / `delete()` calls read the same JSON vault snapshot, so the later write silently dropped earlier updates.

---

## 2. Design

### 2.1 Shared Provider Key Probe (`packages/bridges/src/util.ts`)
- Move `PROBE_RESULT` / `ProviderProbeSpec` / `probeProviderModelsEndpoint` into `packages/bridges/src/util.ts` (re-export from `opencode/index.ts` and `index.ts` for backwards compatibility — zero duplication).
- Add `probeProviderApiKey(envVarName, apiKey, opts?)` returning `{ ok: boolean | null; status?: number; detail?: string }` (with `probeProviderModelsEndpoint` wrapping it and returning `result.ok`).
- Provider table:
  - `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`: unchanged `GET` models-list probes (`2xx -> true`, `401/403 -> false`, other/error -> `null`).
  - `NVIDIA_API_KEY`: `POST https://integrate.api.nvidia.com/v1/chat/completions` using up to 3 real model candidates (`opts.modelCandidates` — `profile.defaultModel` first, then discovered NVIDIA models; never hardcoded).
    - Strip a single leading `nvidia/` only when double-prefixed (`^nvidia/[^/]+/`).
    - Body: `{ model, messages: [{ role: "user", content: "." }], max_tokens: -1, stream: false }` (4s timeout).
    - `401` / `403` → `{ ok: false, status, detail }` (detail redacted via `redactSecrets`).
    - `2xx` or `400`/`422` (unless body mentions auth failure) → `{ ok: true, status }`.
    - `404` → try next candidate; if all candidates `404` or none provided, return `{ ok: null }` (fail open).
    - `429` / `5xx` / timeout / network error → `{ ok: null }` (fail open).
- Never log, echo, or embed the key in returned errors.

### 2.2 Reuse in `PiBridge` & `OpencodeBridge`
- **`PiBridge.discover()`** (`packages/bridges/src/pi/index.ts`):
  - Inject optional `probeImpl` in constructor (matching `OpencodeBridge`).
  - Collect model candidates (`profile.defaultModel` first, then `models.map((m) => m.id)`).
  - For every non-empty secret in `resolvedSecrets` with a known probe, run `probeImpl(envVar, value, { modelCandidates })`.
  - If all resolved secrets are definitely rejected (`ok === false`) and no `auth.json` fallback is present, return `authenticated: false` and a concise redacted `error` describing the provider rejection (e.g. `API key rejected (HTTP 401): ...`).
  - If probe returns `true` or `null` (inconclusive/offline/custom env var), fail open (`authenticated: true`).
- **`OpencodeBridge.discover()`** (`packages/bridges/src/opencode/index.ts`):
  - Reuse shared `probeProviderModelsEndpoint` / `probeProviderApiKey` from `../util.js` (re-export `probeProviderModelsEndpoint` for compatibility).
  - Pass `nvidia` model candidates from `profile.defaultModel` and `allModels`.
  - Preserve redacted rejection detail in `error` when every configured secret fails auth.

### 2.3 Secret Trimming & Atomic `EncryptedFileStore`
- **`apps/server/src/secrets/store.ts`**:
  - Serialize `set()` and `delete()` through a private `writeChain: Promise<void>` promise queue.
  - Write atomically to a `0o600` temp file in the same directory, then `rename()` over `this.vaultFile` (`chmod 0o600` best-effort). Clean up temp file on write error.
- **`apps/server/src/app.ts` (`POST /api/profiles/:id/secret`)**:
  - Trim incoming `p.data.secret`; reject empty-after-trim with `400`.
- **`apps/console/src/components/settings/providers/SigninDialog.tsx`**:
  - Pass `secret.trim()` to `api.setSecret(profile.id, secret.trim())` (matching `AddAccountWizard.tsx`).

---

## 3. Verification Plan
- `packages/bridges/src/bridges.test.ts`:
  - `NVIDIA_API_KEY` probe: `401` / `403` → `false`, `200` / `400` → `true`, `404` fallback to next candidate, no candidates / `429` / timeout → `null`, never echoes key.
  - `PiBridge.discover()`: rejects invalid key with `authenticated: false` + redacted `error`; fails open on `null`.
  - Existing `OpencodeBridge` probe tests continue passing.
- `apps/server/src/secrets/store.test.ts`:
  - Concurrent `set()`/`delete()` preserves every non-deleted key with mode `0o600` and no leftover `.tmp` files.
- `pnpm -r build && pnpm -r typecheck` + targeted Vitest runs + live `POST /api/profiles/:id/discover` verification on `PI782`, `PInoodle`, and `PIflow`.
