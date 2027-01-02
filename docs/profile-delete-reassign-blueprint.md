# Profile Delete with Thread Reassignment Blueprint

**Status:** Active  
**Scope:** `@noodlecup/db`, `@noodlecup/server`, `@noodlecup/console`  
**No DB migrations required. No mobile changes.**

---

## 1. Problem

`DELETE /api/profiles/:id` previously offered only two outcomes when a profile had dependent threads:
- `409 Conflict` (`{ threadCount }`) blocking deletion, or
- `?cascade=true`, permanently deleting the profile **and** all dependent threads, events, and attachments.

Users replacing or cleaning up an account (e.g. removing `Opencode782` while keeping its 5 threads on `opencodeUae`) had no safe way to delete the profile without losing thread history.

---

## 2. Design

### 2.1 Database Repository (`packages/db/src/repositories.ts`)
Extend `profiles.delete(id: string, opts?: { cascade?: boolean; reassignToProfileId?: string })`:
- When `reassignToProfileId` is set:
  - Reject if `reassignToProfileId === id` or if the target profile does not exist (returns `false` or throws).
  - Inside one `BEGIN IMMEDIATE ... COMMIT` transaction:
    1. `DELETE FROM thread_sessions WHERE profile_id = ?` (drops native session rows owned by the deleted profile; keeps any target-profile sessions and lets `SessionManager` synthesize a clean cross-profile handoff summary on next turn).
    2. `UPDATE threads SET profile_id = ?, harness_session_id = NULL, updated_at = ? WHERE profile_id = ?`
    3. `DELETE FROM profiles WHERE id = ?`
  - Zero `thread_events`, `thread_attachments`, or `thread_queue` rows are deleted.

### 2.2 Server Route (`apps/server/src/app.ts`)
Extend `DELETE /api/profiles/:id` query params to accept optional `reassignTo`:
- Reject with `400` if both `cascade` and `reassignTo` are passed, or if `reassignTo === id`.
- Reject with `404` if `reassignTo` does not refer to an existing profile.
- When `reassignTo` is valid:
  1. Close live harness sessions for dependent threads (`sessionManager.close(t.id)`). Do **not** delete thread attachments.
  2. Call `repos.profiles.delete(id, { reassignToProfileId: reassignTo })`.
  3. Delete `profile.secretRef` from `secretStore` and `secretCache.delete(id)`.
  4. Broadcast `thread_updated` for each reassigned thread so open console views update immediately.
  5. Return `204`.

### 2.3 Console API & Dialog (`apps/console/src/api.ts`, `DeleteProfileDialog.tsx`, `ProvidersSection.tsx`)
- Keep `api.deleteProfile(id, cascade?)` backwards compatible by accepting `opts?: boolean | { cascade?: boolean; reassignTo?: string }`.
- Pass `profiles` into `DeleteProfileDialog`.
- In the `cascade` warning state (triggered by server `409 { threadCount }`):
  - Render a shared `Select` (`apps/console/src/components/ui/select.tsx` — zero native `<select>`) letting the user choose either:
    - Any other profile (`p.id !== profile.id`, same-harness profiles sorted first, displaying name + harness + optional `accountLabel`), OR
    - `"Delete threads & history"` (`__delete__`).
  - Default selection: first same-harness `ready` profile, else first same-harness profile, else `"__delete__"`.
  - Honest copy & button label update dynamically (`Move N threads & delete` vs. `Delete profile & N threads`).
- Zero hardcoded hex colors, zero native `<select>`, zero `window.confirm`.

---

## 3. Verification Plan
- `apps/server/src/server.test.ts`: test `DELETE /api/profiles/:id?reassignTo=<target>` preserves threads & `thread_events`, clears `harness_session_id` and deleted `thread_sessions`, removes deleted profile secret, broadcasts cleanly, and returns `400` on self-reassign / `cascade+reassignTo` and `404` on unknown target.
- `pnpm --filter @noodlecup/db build && pnpm --filter @noodlecup/server build && pnpm --filter @noodlecup/console build && pnpm -r typecheck`.
- Targeted Vitest run on `apps/server/src/server.test.ts` + commit, push, repack & restart `@noodlecupdesktop`.
