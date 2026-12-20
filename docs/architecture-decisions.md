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

## OpenCode `--standalone` rejected by `acp` (Phase 2, live finding)

Blueprint §2/§5 assumes `opencode acp --standalone`. Verified live on
opencode v2.6.4: `opencode acp` rejects `--standalone` in any position
(`Unrecognized flag: --standalone in command opencode acp`, exit 1),
while `opencode --standalone models` / `auth list` accept it.

Decision: the OpenCode bridge spawns plain `opencode acp` with isolated
`XDG_DATA_HOME`/`XDG_CONFIG_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME`.
Verified: each profile gets its own `opencode.db` under its data dir and
`opencode debug paths` reports disjoint trees; two env-clean profiles
both report stored auth `[]` (no cross-talk). Caveat: provider
connections of type `env` (e.g. inherited `NVIDIA_API_KEY`) appear in
every profile because they come from the inherited process environment,
not stored credentials — child env is constructed per profile with
`resolvedSecrets` applied on top.

## Antigravity discover/login flags (Phase 2, live finding)

agy 1.6.1: `--gemini-dir`/`--app-data-dir` are accepted only by
`agy acp`. `agy models`, `agy login`, and `agy usage --json` reject
them. Decision: ACP sessions use per-profile dirs; `discover()` and
`startLogin()` run the ambient-account subcommands. Multi-profile agy
isolation therefore applies to sessions; a second Google login cannot
be separated at the `agy login` layer in this CLI version.

## Pi permission gating (Phase 2)

Pi RPC (`pi --mode rpc`) exposes no permission-request channel, so
`permissionMode: "prompt"` cannot gate pi tool calls in v1.0. Pi
sessions emit tool_call/tool_result events; `respondPermission` is a
no-op for pi. ACP harnesses (agy/opencode) gate via
`session/request_permission`.

## SecretStore location

Implemented in `apps/server/src/secrets/` per blueprint §4, usable from
Phase 1 tests before the HTTP server exists (Phase 3).
