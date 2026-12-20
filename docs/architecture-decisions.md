# Architecture decisions

## SQLite driver: `node:sqlite` (Phase 1)

Blueprint §3/§4 calls for Drizzle SQLite WAL. Verified on Node v26.14.0:

- `node:sqlite` `DatabaseSync` works natively (stdlib, no native build).
- `drizzle-orm@0.45.4` ships no `node-sqlite` driver subpath; its supported
  local driver is `better-sqlite3`, a native addon gated by pnpm
  `allowBuilds` and at risk on Node 26.

Decision: `packages/db` defines the Drizzle schema (`src/schema.ts`, the
source of truth for table shapes used by future `drizzle-kit` migrations)
and executes hand-written migration SQL + repositories via `node:sqlite`
prepared statements — still zero SQL outside `packages/db`. WAL +
foreign keys + busy timeout are set on open. Repositories are synchronous,
matching `DatabaseSync`; the server wraps them without exposing SQL.

## Mock harness id

`HarnessId` adds `"mock"` to the blueprint's three live harnesses. The
mock bridge is test-only (registered by the server only when
`NOODLECUP_ALLOW_MOCK=1` or `NODE_ENV=test`); live harness lists never
include it unless enabled.

## SecretStore location

Implemented in `apps/server/src/secrets/` per blueprint §4, usable from
Phase 1 tests before the HTTP server exists (Phase 3).
