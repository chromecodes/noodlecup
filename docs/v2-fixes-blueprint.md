# Noodlecup — v2 Stabilization Fixes Blueprint

> Branch: `v2-fixes` (branched from `main` `23ff01c`).
> Release slot: **v2 (even = stabilization & bug fixes)** per [`roadmap.md`](roadmap.md).
> Scope: Fixes the 6 queued code-review & launch bugs cleanly without touching mobile-connect Phase 0–4 files (`schema_migrations`, pairing/devices/push tables, PWA shell) so parallel branch `mobile` merges cleanly.

---

## Fixes & Root Causes

| # | Area | Root Cause | Systematic Fix | Test Verification |
|---|---|---|---|---|
| 1 | `packages/db/src/client.ts` | `openDb(path)` calls `new DatabaseSync(path)` directly without creating parent directories, crashing first run when `~/.noodlecup/` does not exist (`ERR_SQLITE_ERROR`). | Call `mkdirSync(dirname(path), { recursive: true })` whenever `path !== ":memory:"` and `path !== ""`. | Test opening a DB inside a deeply nested nonexistent directory. |
| 2 | `apps/server/src/secrets/store.ts` | `defaultExec(cmd, args)` ignores its 3rd `input` argument, so Linux `secret-tool store` never receives the secret on stdin (hangs/times out). macOS `security add-generic-password` also swallows errors silently. | Implement `defaultExec` with `spawn` piping `input` directly to `child.stdin` (closing stdin cleanly even when `input` is omitted) and preserving exit codes/stderr; stop swallowing macOS `set()` failures. | Unit test `defaultExec` stdin piping via `node -e` (and keep existing KeychainStore + encrypted-file round-trip tests). |
| 3 | `apps/server/src/app.ts` | `POST /api/profiles/:id/login` passes `broadcastLogin` to `loginRunner.start(...)`, *and* `login_subscribe` adds another per-socket listener calling `broadcastLogin`. Result: 1 subscriber receives 2× events, N subscribers receive (N+1)× events. Empty subscriber `Set`s also leak. | Rely solely on the single `broadcastLogin` hook registered in `loginRunner.start(...)`. On `login_subscribe`, add `ws` to `loginSubs.get(loginId)` and replay `loginRunner.log(loginId)` directly; prune empty `Set` entries from `loginSubs` and `threadSubs` on close. | Integration test with 2 concurrent WS subscribers asserting each receives every login event **exactly once**. |
| 4 | `apps/server/src/app.ts` | `DELETE /api/projects/:id` calls `sessionManager.closeAll()`, killing unrelated live sessions in other projects. | Close only sessions whose threads belong to `id` (`for (const t of repos.threads.list(id)) await sessionManager.close(t.id)`). | Integration test with two projects and active mock sessions verifying deleting project A leaves project B's session alive. |
| 5 | `packages/bridges/src/util.ts` | `childEnv()` spreads all of `process.env`, leaking ambient provider API keys (e.g., `NVIDIA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) into isolated profiles. | Maintain a documented `AMBIENT_SECRET_ENV_VARS` allowlist of known provider API-key env vars to scrub from inherited `process.env` (plus `profile.envVarName` if present), then layer `resolvedSecrets` and `extra` explicitly. | Unit test verifying ambient keys in `process.env` are stripped while `resolvedSecrets`, `PATH`, and `extra` are preserved. |
| 6 | `apps/server/src/app.ts` | `POST /api/threads/:id/permissions/:reqId` does not warm `secretCache` before calling `sessionManager.respondPermission(...)` (which may call `getOrCreate` if a session closed/reopened). | Look up `thread.profileId` and call `await resolveSecretsAsync(profile)` before `sessionManager.respondPermission(...)`, matching `POST /api/threads/:id/messages`. | Integration test verifying `respondPermission` refreshes `secretCache` after clearing cache / restarting session path. |
| 7 | `packages/db/src/repositories.ts`, `apps/server/src/app.ts`, `apps/console/src/App.tsx` | `ProfilesRepository.delete()` executes `DELETE FROM profiles WHERE id=?` with no FK check or cascade, throwing `500 ERR_SQLITE_ERROR: FOREIGN KEY constraint failed` when threads reference the profile. Worse, `DELETE /api/profiles/:id` deletes the `SecretStore` entry **before** the DB delete fails, silently wiping the API key. | Add `ThreadsRepository.listByProfile(profileId)` + `ProfilesRepository.delete(id, { cascade })` (transactional `thread_events → threads → profiles` when `cascade: true`). Return `409` with `{ threadCount }` when threads exist and `cascade` is not set (without touching `SecretStore` or live sessions). Only delete secret & close sessions after DB delete succeeds (or close before cascade delete). Console prompts with `window.confirm` on `409` and retries with `?cascade=true`. | DB tests for non-cascade refusal vs transactional cascade; server tests verifying `409` preserves secret & thread, and `?cascade=true` removes profile + threads + events + secret cleanly. |

---

## Non-Goals (Deferred / Parallel)
- `schema_migrations` versioning → handled in **v3 Phase 0** on branch `mobile`.
- Console Vite chunk splitting → tracked in `roadmap.md` (low priority).
- Upstream CLI quirks (`agy 1.6.1`, `pi --mode rpc` permissions) → tracked in `architecture-decisions.md`.
