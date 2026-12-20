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

## Antigravity discover/login flags (Phase 2, live finding — superseded)

agy 1.6.1: `--gemini-dir`/`--app-data-dir` are accepted only by
`agy acp`. `agy models`, `agy login`, and `agy usage --json` reject
them. The original Phase 2 decision (sessions isolated, discover/login
on the ambient account) was WRONG in effect: live testing showed agy
stores its OAuth token in the OS keyring, which is per-USER, not
per-directory — so even `agy acp --gemini-dir <profile>` authenticated
every profile as the ambient account, and both profiles in the console
reported the same Google account.

## Antigravity auth isolation fix (supersedes the Phase 2 decision)

Verified live on agy 1.6.1:

- `HOME=<other> agy login --status` → still signed in (token is in the keyring).
- `HOME=<other> AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy login --status` →
  "Error: not signed in" (exit 1): file-token mode ignores the keyring.
- `agy login --status` exits 0 only when signed in; the signed-in line
  starts with "Signed in as <email>".

Decision: every agy child process for a profile runs with

1. `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` (token becomes a file under the
   gemini dir instead of the per-user keyring, and plugin secrets live
   under the profile's config dir), and
2. `HOME=<credentialDir>/home` — a profile-owned slot home containing only
   profile state: `.gemini` links to the profile's `<credentialDir>/gemini`
   (so subcommands without `--gemini-dir` resolve `$HOME/.gemini` there),
   and `.config` / `.local/share` / `.local/state` / `.cache` are real
   profile-owned directories with matching `XDG_*` env overrides. The real
   home is deliberately NOT mirrored: symlinking `~/.config`, `~/.local`,
   `~/.cache`, `~/.ssh`, `~/.aws`, `~/.noodlecup`, etc. would leak plugin
   secrets (`~/.config/antigravity/plugin-secrets.json`) and other
   credentials across concurrently running profiles. Legacy mirror-home
   symlinks are removed when preparing a slot home.

`openSession` keeps `--gemini-dir <credentialDir>/gemini` and passes
`--app-data-dir antigravity-cli` (agy's default CLI app-data directory).
`agy login` writes its OAuth token files under
`gemini/antigravity-cli/` (`antigravity-oauth-token` for legacy, or
`antigravity-oauth-token-unified` plus its `-unified-session` marker),
and `agy acp` resolves its token store as `<appDataDir>/antigravity-oauth-token`
(or `-unified` when the session marker exists). An earlier version passed
`--app-data-dir app-data` (→ `gemini/app-data`), so ACP never saw the
profile's login token and every `session/new` failed with
`Authentication required` even though `agy login --status` and `agy models`
succeeded. Keep the ACP app-data dir at `antigravity-cli`; legacy
`gemini/app-data` remnants from before this fix are unused.

Discovery separates "signed in" from "usable": `discover()` still reports
`authenticated: true` when `agy login --status` succeeds, but a failed
`agy models` (e.g. `Eligibility check failed` for an account Google will
not verify) populates `ProfileDiscovery.error`; `/api/profiles/:id/discover`
maps that state to profile status `error` instead of `ready`. Signed-out
profiles are `needs_auth` and have stale account/plan labels cleared.
`openSession` closes a failed ACP client and translates `session/new`
`Authentication required`; the message route maps such failures to
`needs_auth`/`error` with a 409 instead of leaving the profile ready.

Consequence: profiles start signed OUT even when the ambient CLI login
exists; each profile logs in once through its own flow. The ambient
keyring token cannot be migrated automatically (it is not readable as a
file), so pre-fix profiles need one re-login each. After that, multiple
agy profiles can run concurrently with isolated tokens, config and caches.

## Pi permission gating (Phase 2)

Pi RPC (`pi --mode rpc`) exposes no permission-request channel, so
`permissionMode: "prompt"` cannot gate pi tool calls in v1.0. Pi
sessions emit tool_call/tool_result events; `respondPermission` is a
no-op for pi. ACP harnesses (agy/opencode) gate via
`session/request_permission`.

## SecretStore location

Implemented in `apps/server/src/secrets/` per blueprint §4, usable from
Phase 1 tests before the HTTP server exists (Phase 3).

## Context management: harness capability declarations (Phases 0–3)

`HarnessBridge.capabilities()` must report real, verifiable flags — never
fabricated ones. Verified per harness:

- **pi 1.10.0** (RPC bundle inspection + live probes): native `compact` RPC
  command, `get_session_stats` → `contextUsage {tokens, contextWindow,
  percent}` (tokens may be `null` right after a compaction), lazy session
  IDs captured via `get_state`, `--fork` support. All four capability flags
  declared true.
- **opencode v2.6.4** (bundle inspection): ACP gates `compaction_update` +
  `opencode/compaction` `_meta` notifications behind
  `clientCapabilities.session.compaction` and registers a `compact` command,
  so `manualCompaction: true`. No context-window fill metadata observed in
  `session/update` payloads → `contextUsage: false`.
- **agy 1.6.1** (binary inspection): no `compaction_update` session updates,
  no compaction capability echo, and no advertised `/compact` in its ACP
  surface → all flags false until live probing proves otherwise. The shared
  ACP client still maps compaction notifications defensively, so a future agy
  version that starts emitting them works without bridge changes.

Quirks worth remembering:

- Pi assigns its session file lazily: a brand-new `pi --mode rpc` process has
  no session ID until the first prompt (or an explicit `get_state` after
  startup). `PiSession` polls `get_state` at open and after every turn and
  fires `onSessionIdChange` so the server persists the real ID immediately.
- Pi's `compaction_end` events carry `aborted` / `errorMessage` / `result`;
  the bridge maps them to cancelled / failed / completed lifecycle rows and
  never surfaces summary prose.
- The mock bridge only persists a final `assistant_message` event when
  streamed deltas were skipped; the server's cross-profile handoff detection
  therefore counts `assistant_delta`/`thinking` rows as prior-activity proof.
- A profile switch mid-thread must close the stale live session before the
  next turn, or `getOrCreate` would reuse the previous profile's session and
  silently skip the handoff summary (found via live browser verification).
