# Blueprint: UI Guide — Harness Environment Group

Status: **Implemented and SHIPPED** — worktree commit `61995f4` (**not** in `main` history; merged into `main` as `20a2a04` via `e5d773d`, verified 2026-12-30); at implementation: build/typecheck exit 0, 79 console test files / 937 tests green, static audit clean

## Goal

Extend the UI Guide module (UI Guide = the in-app, always-truthful agent/user manual)
with a **Harness Environment** group of 4 new sections so agents and users can read
the live runtime — harnesses, MCP tools, agent playbook, and a secret-free environment
snapshot — directly from real API data instead of stale prose.

## Non-Goals

- No changes to `packages/**`, `apps/server/**`, `apps/desktop/**`, `apps/web/**`.
- No new server endpoints, no DB schema changes, no new migrations.
- No edits to other modules (`ServicesSection`, `TestsTab`, `App`, …).

## Scope (exact files)

- `apps/console/src/components/modules/ui-guide/catalog.ts` — extend `UI_GUIDE_SECTIONS`
  with a `group` field + 4 new ids; keep all 6 existing design sections intact.
- `apps/console/src/components/modules/ui-guide/HarnessesSection.tsx` (new)
- `apps/console/src/components/modules/ui-guide/ToolsMcpSection.tsx` (new)
- `apps/console/src/components/modules/ui-guide/AgentPlaybookSection.tsx` (new)
- `apps/console/src/components/modules/ui-guide/EnvSnapshotSection.tsx` (new)
- `apps/console/src/components/modules/ui-guide/useHarnessSnapshot.ts` (new, shared live-data hook)
- `apps/console/src/components/modules/ui-guide/UiGuideView.tsx` — nav groups + 4 workspace branches
- `apps/console/src/lib/uiGuideHarness.ts` (new, pure helpers + verified tool catalog data)
- `apps/console/src/lib/uiGuideHarness.test.ts` (new, colocated Vitest)
- `docs/ui-guide-harness-environment-blueprint.md` (this file)

## Data sources (real API methods, verified in `apps/console/src/api.ts`)

| Method | Returns | Notes |
|---|---|---|
| `api.harnesses()` | `HarnessInfo[]` | `harnessId`, `displayName`, `capabilities`, `authMethods` |
| `api.profiles()` | `ProfileRecord[]` | status enum: `ready / needs_auth / rate_limited / error` |
| `api.listMcpServers()` | `McpServerRecordExtended[]` | transport, `scope` (`global/project`), `enabled`, `lastToolCount` (nullable), OAuth fields |
| `api.listMcpPresets()` | `McpPresetRecord[] \| null` | optional endpoint → `Optional` wrapper, degrades gracefully |

Graceful degradation: every source renders an honest `Alert` ("unavailable") when the
call fails; unknown tool counts stay `—` / `null`. Nothing is fabricated.

## Section 1 — `harnesses` (Harnesses & Runtime)

- One card per live harness via `<ProviderIcon harnessId>`: display name, harness id,
  capability badges (`manualCompaction`, `contextUsage`, `fork`, `editMessage`),
  profile count and honest status breakdown (`ready / needs_auth / error / other`)
  computed by `summarizeProfileStatuses()` — zero emails, zero secrets.
- Runtime env-var table from the verified `RUNTIME_ENV_VARS` catalog: **names +
  purpose + where injected only — never values** (`NOODLECUP_HOME`, `NOODLECUP_DB`,
  `NOODLECUP_PROJECT_ID`, `NOODLECUP_THREAD_ID`, `NOODLECUP_CWD`,
  `NOODLECUP_BROWSER_SESSION`, `NOODLECUP_SERVER_URL`,
  `NOODLECUP_INTERNAL_MCP_TOKEN` (marked ephemeral secret, env-only), `ELECTRON_RUN_AS_NODE`).
- Concise loopback internal MCP bridge card: built-in stdio shims call
  `POST /internal/mcp/:server` on the live server (singletons reused, random per-boot
  bearer token, hard loopback check) — works even when `NOODLECUP_EXPOSE_MCP=0`.

## Section 2 — `tools-mcp` (Tools & MCP Catalog)

- Live MCP server list from `api.listMcpServers()`: transport, scope, enabled state,
  honest `lastToolCount` (`—` when never probed), OAuth health badge via
  `deriveOauthHealthBadge()`, and the `global → project → thread` override policy note.
- Built-in tool quick reference from `BUILTIN_TOOL_CATALOG` (names verified against
  `apps/server/src/runtime/`): browser (27), devtools (42), orchestration (10).
  Searchable via `Input`, server-filterable via the shared `Select` primitive
  (`All / Browser / Devtools / Orchestration`). Each entry: concise usage + example
  args + `CopyButton`.
- App Connect integrations preview from `api.listMcpPresets()` reusing
  `<IntegrationIcon>` + `describePresetAuth()` (data-driven, no hardcoded presets).

## Section 3 — `agent-playbook` (Agent Access & How-To)

Six copy-ready topic cards rendered from the pure `AGENT_PLAYBOOK_TOPICS` catalog:

1. Workspace, Files & Vault GraphRAG (`file://` verified links, `graph_overview`,
   `graph_context`, `.gitignore`-aware indexing)
2. Browser & Web Automation (`web_search` → `web_fetch` → `browser_open` →
   `browser_snapshot` → `@eN` refs → `browser_click/type/select`; `browser_eval_js`
   is per-project gated)
3. Thread-Native Subagent Delegation (`spawn_subagent`, `subagent_status/list/cancel`,
   `delegate_task`, fork-safe `parent_thread_id`, `origin_kind: "spawn"`,
   `notify_parent: "auto"` vs imported `'off'`, optional `useTicket: true`)
4. Dev, Git, Infra, DB & Services (`run_checks`, `logs_tail`, `service_status/control`,
   `processes_list/read`, `git_pr`, `watch_pull_request`, `docker_*`, `k8s_*`,
   `db_schema`/`db_query_readonly`, `http_request` loopback/allowlist, `deploy_smoke`)
5. Memory, Time, Calendar & Secrets (`memory_*`, `time_now`, `calendar_*`,
   `schedule_task`, `request_secret` — never ask for keys in chat)
6. Safety & Honest-Metrics Guardrails (zero SQL outside `packages/db/`, zero hardcoded
   secrets, zero destructive git ops, honest metrics — `null` stays `null`)

## Section 4 — `env-snapshot` (Live Environment)

- Refresh button re-queries harnesses, profiles, MCP servers, presets via the shared
  `useHarnessSnapshot()` hook; per-source status badges (loaded / unavailable) +
  refresh timestamp.
- Secret-free Markdown preamble built by `buildHarnessGuideMarkdown(snapshot)` in
  `uiGuideHarness.ts`, rendered with `MarkdownRenderer` and copied with one
  `CopyButton` ("Copy agent guide"). Profiles appear as counts + user-chosen names
  only — never `accountLabel`, env values, or tokens.

## UI rules

- Strict 3-tone OKLCH zinc tokens only; zero hardcoded hex/rgb/hsl.
- Zero native `<select>` (shared `Select` primitive only), zero `window.confirm`.
- Reuse `Card`, `Badge`, `Button`, `Input`, `CopyButton`, `Alert`, `ProviderIcon`,
  `IntegrationIcon`, monochrome `lucide-react` icons.

## No-duplication rule

All pure, React-free helpers (status math, env catalog, tool catalog, filtering,
markdown building) live in `apps/console/src/lib/uiGuideHarness.ts` with colocated
`uiGuideHarness.test.ts`. Section components stay thin renderers; the one shared
loader is `ui-guide/useHarnessSnapshot.ts` (single implementation for all 4 sections).

## Verification

1. `pnpm --filter @noodlecup/console run build` → exit 0
2. `pnpm --filter @noodlecup/console run typecheck` → exit 0
3. `pnpm vitest run apps/console` → all green (incl. `uiGuideHarness.test.ts`)
4. Static audit of created/modified files: zero hex/rgb/hsl, zero native `<select>`,
   zero `window.confirm`, zero secrets.
