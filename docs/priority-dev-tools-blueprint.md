# Blueprint: Priority Dev Tools Batch (`pg`/`mysql2`, `perf_smoke`, Health Monitor, Waitlist)

> Status: **Implemented and SHIPPED** — worktree branch `t3/build-priority-dev-tools-pg-mysql2` (base `2bd8622`), commit `331d6df`, **merged into `main` via `72442d1`** (2026-12-29; verified: `git merge-base --is-ancestor 72442d1 main`)
> Base commit: `2bd8622` (`main`)
>
> Implementation notes (honest):
> - D1: `pg@^8` + `mysql2@^3` added to `packages/db` `dependencies`. Live verification: `runExternalReadonlyQuery` loaded `pg` and reached the real local Postgres on `127.0.0.1:5432`; the server answered `password authentication failed for user "hameed"` (probe holds no credentials — zero data accessed). No live MySQL server exists on this host, so mysql2 was verified at driver-load/interop level only.
> - D2: `perf_smoke` follows the first hop only (`redirect: "manual"`); latency percentiles describe completed HTTP responses — transport failures count under `statusCounts.error` and never fabricate latencies.
> - D3: health checks are loopback-only unless `NOODLECUP_HEALTH_ALLOW_REMOTE=1` on the server; scheduler self-pauses under `NODE_ENV=test`/`VITEST`.
> - D5: `TestsTab.tsx` already renders `kind: "perf"` runs cleanly (vitals row hides itself when absent), so it needed zero edits.
> Scope: `packages/domain/**`, `packages/db/**`, `apps/server/**`, `apps/console/src/**`, `apps/web/src/**` (zero edits to held branches `mobile` / `c2cf985`, `e4d1c47`, or live `~/.noodlecup/noodlecup.db`).

---

## 1. Goals & Mandatory Invariants
- Close the 4 highest-ROI remaining `0.1` dev-tool gaps from `docs/roadmap.md` without duplicating existing primitives.
- **Zero SQL outside `packages/db/`.** Append-only `MIGRATION_017_SQL` (never rewrite `001..016`).
- **Strict UI tokens:** 3-tone OKLCH zinc, zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`.
- **Honest metrics & secrets:** zero fabricated timings, sizes, or DB statuses; DSNs/passwords live strictly in `SecretStore` and are scrubbed via `sanitizeDbError`.
- **SSRF & network safety:** reuse existing loopback/allowlist rules from `apps/server/src/runtime/http-request.ts` for both `perf_smoke` and `health-monitor`.
- **No shell interpolation:** always `spawn(cmd, args, { cwd })` if invoking external processes.

---

## 2. Deliverables

### D1 — Live `pg` & `mysql2` Optional Drivers (`packages/db/`)
- Add `pg` and `mysql2` to `packages/db/package.json` `optionalDependencies` (or `dependencies` if cleaner with pnpm + `electron-builder` — check `apps/desktop/scripts/build.mjs` so bundling never fails when `pg`/`mysql2` are imported dynamically; mark external if needed!).
- Verify `packages/db/src/external-readonly.ts` loads `pg` and `mysql2` cleanly at runtime (handling both ESM default/named exports and CJS interop).
- Keep strict read-only enforcement (`validateReadonlySql`, read-only transaction + `ROLLBACK`, `clampReadonlyLimit`, `sanitizeDbError`).
- Keep injectable `drivers` / `loadDriver` unit tests passing (`driver_not_installed` still reported honestly when mocked absent).
- Ensure `apps/server` `db_schema` / `db_query_readonly` and `POST /api/connections/databases/:id/test` benefit automatically with zero duplicate query code.

### D2 — `perf_smoke` HTTP Benchmark & Bundle-Size Delta (`apps/server/`, `devtools-mcp-server.ts`)
- Create `apps/server/src/runtime/perf-smoke.ts` (+ `perf-smoke.test.ts`):
  - **`runPerfSmoke(opts)`:** executes bounded HTTP requests (`requests`: `1..50`, default `10`; `concurrency`: `1..10`, default `2`; `timeoutMs`: `500..15000`, default `5000`; `method`: `"GET" | "HEAD"`, default `"GET"`).
  - Enforces loopback or explicitly allowlisted origin via the same SSRF validation helper used by `http-request.ts` (never unguarded external SSRF).
  - Computes honest `completed`, `failed`, `errorRate`, `minMs`, `p50Ms`, `p95Ms`, `maxMs`, `avgMs`, `statusCounts` (using nearest-rank percentile; `null` when zero completed).
  - **`measureBundleSizes(dir, opts?)`:** reads a built `dist/` directory recursively (bounded depth/entries, traversal-safe), sums raw bytes and real gzip bytes (`zlib.gzipSync` level 6) per file extension and total, and computes exact byte/percent deltas against an optional previous baseline snapshot (`null` when no baseline exists).
- Add MCP tools in `apps/server/src/runtime/devtools-mcp-server.ts`:
  - `perf_smoke` (persists to `test_runs` with `kind: "perf"` when `testRunService` is present).
  - `bundle_size_check` (persists to `test_runs` with `kind: "perf"` when `testRunService` is present).
- Add REST route in `apps/server/src/app.ts`:
  - `POST /api/test-runs/perf-smoke` (records result into `test_runs` and returns the summary + run record).
  - `POST /api/test-runs/bundle-size` (project-root contained path, records into `test_runs` and returns summary + deltas).

### D3 — Uptime / Endpoint Health Monitor (`packages/domain/`, `packages/db/`, `apps/server/`)
- **Domain (`packages/domain/src/schemas.ts`):** `HealthMonitorRecordSchema`, `CreateHealthMonitorSchema`, `PatchHealthMonitorSchema`.
- **DB (`packages/db/`):**
  - Append idempotent `MIGRATION_017_SQL` creating `health_monitors` (`id`, `actor_id`, `project_id`, `name`, `url`, `expected_status`, `interval_ms`, `timeout_ms`, `enabled`, `last_status`, `last_latency_ms`, `last_ok`, `last_error`, `last_checked_at`, `created_at`, `updated_at`) + index on `(enabled, last_checked_at)`.
  - Add `"017"` to `MIGRATION_VERSIONS` in `packages/db/src/client.ts`.
  - Mirror table in `packages/db/src/schema.ts` and add `HealthMonitorsRepository` in `packages/db/src/repositories.ts`.
- **Server (`apps/server/src/runtime/health-monitor.ts` + `health-monitor.test.ts`):**
  - Safe periodic checker (paused when `NODE_ENV === "test"` or `VITEST` is set; clean `stop()` on server close).
  - Reuses `http-request.ts` SSRF/allowlist validation so unallowlisted non-loopback targets fail honestly.
  - Emits WS `{ type: "health_monitor_updated", monitor }` on status updates.
- **REST routes (`apps/server/src/app.ts`):**
  - `GET /api/health-monitors`, `POST /api/health-monitors`, `PATCH /api/health-monitors/:id`, `DELETE /api/health-monitors/:id`, `POST /api/health-monitors/:id/check`.
- **MCP tools (`devtools-mcp-server.ts` + `internal-mcp-bridge.ts`):**
  - `health_monitors_list`, `health_check_now` (wired via live server bridge!).

### D4 — Landing Page Waitlist Wiring (`apps/web/src/`)
- Extract pure helper `apps/web/src/waitlist.ts` (+ `waitlist.test.ts`) with `normalizeWaitlistEmail` and `submitWaitlistEmail(email, { fetchImpl, endpoint })` calling `POST /api/waitlist` (`{ email }`).
- Handles honest outcomes: `200/201` ok, `duplicate: true` when server reports already registered, `429` rate-limit message, and honest error (`persisted: false`) when offline/unreachable — **no silent fake `localStorage` success**.
- Wire `apps/web/src/main.ts` to call the extracted helper.

### D5 — Minimal Console UI (`apps/console/src/`)
- Add pure formatters/types if needed (no duplication with `perfFormat.ts`!).
- Add a clean **Health Monitors** `SettingsGroup` inside `apps/console/src/components/settings/ServicesSection.tsx` (add URL/name/expected status, enable/disable `Switch`, `Check now` button, honest status/latency/last-error badge, two-step `Dialog` delete confirm — zero `window.confirm`, zero native `<select>`, zero hardcoded hex).
- Keep `TestsTab.tsx` displaying `perf` runs (`perf_smoke` / `bundle_size_check`) cleanly from existing `test_runs` (add a compact `Run perf smoke` trigger if clean and minimal).

---

## 3. Verification Matrix
- `pnpm -r build` (exit 0 across all workspaces, incl. `apps/desktop` esbuild bundle)
- `pnpm -r typecheck` (exit 0)
- `pnpm test` (exit 0 — update `t8-routes.test.ts` `MIGRATION_VERSIONS` expectation to include `"017"`, plus new tests `perf-smoke.test.ts`, `health-monitor.test.ts`, `waitlist.test.ts`)
- Static audits: zero hex/rgb/hsl in touched console files, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero secrets in logs/SQLite.
- Note honestly whether a live Postgres/MySQL server test was executed (only report live DB verification if actually connected!).
