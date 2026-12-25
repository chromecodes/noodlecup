# Phase T8 Backend — Security Hardening, Database Completeness, Audit Log, Waitlist & MCP OAuth PKCE Blueprint

**Status:** Queued — runs on `opencode` / `opencode/deepseek-v4.1-flash-free` (`variant: "max"`, `isolation: "worktree"`) **strictly after Track A (`phase-t4-t7-backend`) finishes cleanly and merges**.
**Hold policy (mandatory):** If the assigned model times out or hits a rate/quota limit, **DO NOT implement this blueprint in the parent loop and DO NOT switch models**. Leave the blueprint on `main` and hold for user review until the limit resets.
**Scope (strict):** `packages/domain/**`, `packages/db/**`, `apps/server/**` (ZERO edits to `apps/console/**`, `apps/web/**`, `apps/desktop/**`, `apps/extension/**`, or held branches).

---

## 1. Mandatory Repo Rules
1. **Zero SQL outside `packages/db/`** — ALL migrations, pragmas, backup/integrity SQL, read-only SQL checks, and repositories stay strictly inside `packages/db/src/`.
2. **Append-only migrations** — NEVER rewrite `MIGRATION_001_SQL`..`MIGRATION_008_SQL`. Append idempotent `MIGRATION_009_SQL` in `packages/db/src/migrations.ts` and record applied versions in `schema_migrations`.
3. **Zero secrets in SQLite, disk configs, logs, audit metadata, or API responses** — secret values live ONLY in `SecretStore`.
4. **No shell interpolation** — always `spawn(cmd, args, { cwd })`, never `exec`, never `--force`/`reset --hard`.
5. **Honest statuses** — missing optional drivers (`pg`, `mysql2`) report `driver_not_installed`; never fabricate backup results, integrity results, row counts, or OAuth tokens.

---

## 2. Database Completeness (`packages/db/`)

### 2.1 `MIGRATION_009_SQL` (+ matching Drizzle definitions in `packages/db/src/schema.ts`)
1. **`schema_migrations`:** `version TEXT PRIMARY KEY`, `applied_at INTEGER NOT NULL` — tracks applied migrations (`001`..`009`) idempotently for diagnostics and upgrades.
2. **`audit_events`:** append-only redacted security & ops audit trail:
   - `id TEXT PRIMARY KEY`
   - `actor_id TEXT NOT NULL`
   - `action TEXT NOT NULL` (e.g., `secret.fulfill`, `mcp.token.rotate`, `mcp.oauth.disconnect`, `ssh.exec`, `tailscale.serve.enable`, `lock.force_release`, `db.backup`, `pr.merge`)
   - `target_type TEXT`
   - `target_id TEXT`
   - `outcome TEXT NOT NULL` (`ok` | `denied` | `error`)
   - `meta_json TEXT NOT NULL DEFAULT '{}'` (strictly redacted; zero raw secrets/tokens/DSNs)
   - `created_at INTEGER NOT NULL`
   - Index: `idx_audit_events_created_at(created_at DESC)` and `idx_audit_events_action(action, created_at DESC)`.
3. **`waitlist_signups`:** closes the `TODO(db)` seam in `apps/web/src/main.ts`:
   - `id TEXT PRIMARY KEY`
   - `email TEXT NOT NULL UNIQUE` (normalized trimmed lowercase)
   - `source TEXT NOT NULL DEFAULT 'web'`
   - `created_at INTEGER NOT NULL`

### 2.2 SQLite Hardening, Maintenance & Backups (`packages/db/src/maintenance.ts`)
- Apply & verify safe SQLite pragmas on open (exported helper `applySqliteHardeningPragmas(db)` called in `client.ts`):
  - `PRAGMA foreign_keys = ON`
  - `PRAGMA journal_mode = WAL`
  - `PRAGMA busy_timeout = 5000`
  - `PRAGMA secure_delete = ON`
- Export pure/Sync DB maintenance helpers (zero SQL outside `packages/db/`):
  - `getDbStatus(db, dbPath)` → `{ engine: "sqlite", dbPath, sizeBytes, walMode, foreignKeys, secureDelete, appliedMigrations, tableCounts }` (real `COUNT(*)` over known allowlisted table names only — never user-interpolated table names!).
  - `runDbIntegrityCheck(db)` → `{ ok: boolean, messages: string[] }` via `PRAGMA integrity_check`.
  - `backupSqliteDb(db, destPath)` → validates safe destination path (refuses overwrite unless requested, creates parent dir mode `0o700`), runs parameterized/escaped `VACUUM INTO`, `chmod 0o600` on resulting file, returns `{ ok, path, sizeBytes, createdAt }`.
  - `pruneRetentionTables(db, opts)` → prunes old `audit_events` beyond `maxAuditRows` / `maxAuditAgeDays` and resolved `secret_requests` beyond `maxResolvedSecretAgeDays`.

### 2.3 Postgres / MySQL Read-Only Adapter Seam (`packages/db/src/external-readonly.ts`)
- Clean dynamic-import adapter seam for `postgres` (`pg`) and `mysql` (`mysql2/promise`):
  - Enforces `validateReadonlySql(sql)` before touching any connection.
  - Opens read-only transaction (`BEGIN TRANSACTION READ ONLY` / `SET TRANSACTION READ ONLY`), applies query timeout (`statement_timeout` / `MAX_EXECUTION_TIME`), caps returned rows to `100`, enforces `sslMode` rules, and always rolls back / closes cleanly in `finally`.
  - Returns honest `{ status: "driver_not_installed", driver: "pg" | "mysql2" }` when optional drivers are not installed — never fabricates results.
  - Fully unit-tested with injected mock drivers.

### 2.4 Repositories (`packages/db/src/repositories.ts`)
- Add `AuditEventsRepository` (`append`, `list` with `action`/`outcome`/`limit`/`beforeCreatedAt` filters, `prune`).
- Add `WaitlistRepository` (`add` idempotent returning `{ record, duplicate }`, `count`, `list`).
- Export `recordMigrationVersions(db)` in `client.ts` / `migrations.ts`.

---

## 3. Backend Security Hardening (`apps/server/src/security/`)

1. **`redact.ts` (+ `redact.test.ts`):**
   - Pure secret-redacting helper (`redactSecrets(input)` / `redactObject(obj)`): strips/masks values for keys matching `secret|token|password|api[_-]?key|authorization|cookie|dsn|private[_-]?key|client_secret|access_token|refresh_token` and masks common token prefixes (`sk-`, `ghp_`, `gho_`, `xox[baprs]-`, `Bearer ...`).
   - Safe error serializer ensuring raw secrets/DSNs never reach Fastify error payloads or audit logs.
2. **`http-guards.ts` (+ `http-guards.test.ts`):**
   - **Security headers hook (`onSend`):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (except explicitly allowed preview frames), `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, safe minimal `Cache-Control: no-store` on `/api/*` and `/mcp`.
   - **Host header / DNS-rebinding guard (`onRequest`):** when server listens on loopback (`127.0.0.1` / `localhost` / `::1`), reject unexpected `Host` headers (unless explicitly allowlisted via `NOODLECUP_ALLOWED_HOSTS` or Tailscale MagicDNS host).
   - **Origin / CSRF guard:** reject cross-origin mutating requests (`POST`/`PUT`/`PATCH`/`DELETE`) with mismatched `Origin` (allow same-origin, loopback console dev ports `5173`/`4317`, `file://`/`null` from Electron renderer, or explicitly allowlisted origins).
   - **In-memory sliding-window rate limiter:** per-IP + route-bucket caps (e.g., strict limits on `/api/waitlist`, `/api/secrets/*`, `/api/mcp/expose/rotate-token`, `/api/connections/ssh/*/exec`, `/mcp`). Returns `429` with `Retry-After`.
3. **`audit.ts`:**
   - Thin server helper `auditLog(repos, reqOrActor, action, target, outcome, meta)` that always runs `redactObject(meta)` before calling `repos.auditEvents.append(...)`.
   - Wire into sensitive routes in `app.ts`: secret request fulfill/cancel, MCP token rotate, MCP OAuth start/callback/disconnect, SSH exec, Tailscale serve on/off, lock force-release, DB backup, PR merge.

---

## 4. MCP OAuth 2.0 / PKCE Callback & Refresh (`apps/server/src/runtime/mcp-oauth.ts`)

- Generates CSPRNG `state` + PKCE `code_verifier` + S256 `code_challenge` (stored transiently in memory with 10-minute TTL and one-use deletion).
- Routes in `apps/server/src/app.ts`:
  - `POST /api/mcp/servers/:id/oauth/start` → returns `{ authUrl, state }` (validated `https://` or loopback `http://` only!).
  - `GET /api/mcp/oauth/callback` → validates `state` with `timingSafeEqual`, exchanges code using `code_verifier` + optional `client_secret` from `SecretStore`, writes `access_token` / `refresh_token` / `expires_at` strictly into `SecretStore`, sets `oauthConnected = true`, records redacted audit event, returns clean minimal HTML/JSON confirmation (zero tokens leaked!).
  - `refreshMcpOauthToken(server, secretStore)` helper (called safely before expiry).
- Unit tests covering PKCE generation, `state` mismatch rejection, expired state rejection, token exchange with mocked `fetch`, and zero token leakage in DB/audit.

---

## 5. New REST Endpoints (`apps/server/src/app.ts`)

| Method & Path | Purpose & Security |
|---|---|
| `POST /api/waitlist` | Rate-limited email signup (`WaitlistSchema`), returns `{ ok: true, duplicate: boolean }` |
| `GET /api/waitlist/count` | Returns `{ count }` (loopback only) |
| `GET /api/admin/db/status` | Returns `getDbStatus` (loopback / auth guarded) |
| `POST /api/admin/db/integrity-check` | Runs `PRAGMA integrity_check` |
| `POST /api/admin/db/backup` | Creates `0600` hot backup under `<NOODLECUP_HOME>/backups/` (traversal-safe!) + records audit event |
| `POST /api/admin/db/prune` | Runs `pruneRetentionTables` + records audit event |
| `GET /api/admin/audit` | Query redacted `audit_events` (`?action=&outcome=&limit=`) |
| `POST /api/mcp/servers/:id/oauth/start` | Begins OAuth 2.0 PKCE flow |
| `GET /api/mcp/oauth/callback` | One-use `state`-checked OAuth callback |

---

## 6. Verification Criteria
1. `pnpm -r build` → exits `0`
2. `pnpm -r typecheck` → exits `0`
3. `pnpm test` → ALL Vitest suites green (including new tests for `redact`, `http-guards`, `audit`, `mcp-oauth`, `db/maintenance`, `db/external-readonly`, `waitlist`, and `admin/db/*` routes)
4. Zero SQL outside `packages/db/` check → 0 matches
5. Zero conflict markers & zero real secrets in diff
6. Clean commit on worktree branch (`git status -s` empty). Do NOT push or merge into `main`.
