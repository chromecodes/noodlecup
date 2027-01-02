# Noodlecup — Agent Instructions (`AGENTS.md`)

Multi-harness agentic orchestration console (16-workspace pnpm monorepo). Read this first; load other docs **only when needed** using the routing table below.

## Mandatory Rules

1. **Blueprint before code (zero hot-fixes):** Write or update a concise `docs/<feature>-blueprint.md` before modifying implementation code. No ad-hoc shortcuts or string-check hacks.
2. **Zero SQL outside `packages/db/`:** Drizzle schema in `packages/db/src/schema.ts`; append idempotent `MIGRATION_00N_SQL` in `migrations.ts` (never rewrite prior migrations).
3. **UI tokens & primitives:** Strict 3-tone OKLCH zinc (`950 / 900 / 850` + soft white) in `apps/console` and `apps/web`. **Zero hardcoded hex colors. Zero native `<select>`** — reuse `apps/console/src/components/ui/select.tsx`. Use CSS tokens for status (`--destructive`, `--warning`, `--success`, `--primary`) and charts; monochrome `lucide-react` icons (official provider/app brand logos stay full-color).
4. **No duplication (universal):** Applies to every function, hook, helper, schema, and new UI component. Put pure, React-free helpers in `apps/console/src/lib/*.ts` with colocated `*.test.ts`. Reuse existing shared pieces (e.g. `CopyButton`, `Dialog`, `Menu`, `MarkdownRenderer`, `FourColumnShell`, `ModuleTab`, `normalizeNavigationUrl`).
5. **Honest metrics & secrets:** Never fabricate token counts, costs, IDs, or test results (`null` stays `null`; estimates prefixed `~`). Credentials live only in `SecretStore` (keychain → AES-256-GCM fallback). Zero keys in code, logs, or docs. Zero AGPL-3.0 code copied from external tools.
6. **Git safety & held branches:** Always `spawn("git", args, { cwd })` (no shell interpolation, no `--force`/`reset --hard`). **HOLD OFF** on merging or pushing `mobile` (`c2cf985`) or `e4d1c47` (`thr_gtm3474ty8`) unless explicitly instructed.
7. **Worktree hygiene:** Max 1–2 concurrent agents per provider; parallel blueprints must have **zero file overlap**. Use highest supported reasoning effort.
8. **Data-driven, zero hardcoding:** Never hardcode provider fields, categories, labels, plans, or UI sections/functions when structured data exists from the provider, server, or registry. Read and pass real structured fields end-to-end (e.g. `window`, `name`, `group`), render components and groupings dynamically from live data, and inspect live schemas before designing parsers or fallbacks.

## Doc Priority & Progressive Loading (Read ONLY What You Need)

Priority order when sources disagree: **1. Live code/tests > 2. Active `docs/*.md` > 3. `docs/agent-history/` > 4. `notes/research/` & `notes/pitch/` > 5. `notes/concepts/` & `docs/archive/`.**

| When you are… | Read ONLY |
|---|---|
| Editing a feature in progress | The matching active blueprint in `docs/*.md` |
| Onboarding or checking shipped architecture / gotchas | `docs/agent-history/handover-and-architecture.md` & `key-decisions-and-gotchas.md` |
| Checking past threads or blueprint status | `docs/agent-history/README.md` & `blueprints-index.md` |
| Designing new tools, MCP, browser, or orchestration | `notes/research/tool_and_mcp.md`, `t3code-orchestration.md`, `pre-electron-browser-architecture.md` |
| Writing product / landing copy | `notes/pitch/` |
| Checking original M0–M4 / org vision ("why") | `notes/concepts/decision-brief.md` (and specific files as needed) |
| Checking how a shipped feature was originally scoped | Specific file in `docs/archive/` |

## Workspaces (16) & Commands

- `packages/` (7): `domain`, `db`, `bridges`, `browser`, `plugin-sdk`, `mobile-core` (shared companion-app core), `relay-protocol` (pure E2EE relay wire protocol)
- `apps/` (9): `server` (Fastify + `ws`, `:4317`), `console` (React + Vite, `:5173`), `desktop` (Electron + `WebContentsView`), `extension` (optional MV3 bridge), `web` (static landing page), `cli` (loopback CLI), `mobile` (**Noodlecup** main mobile app, `app.noodlecup.mobile`, bundling `apps/console/dist`), `noodlecup-mobile` (**Noodlecup Lite** / `noodlecup-lite`, E2EE relay companion app `app.noodlecup.companion`), `relay` (zero-knowledge WebSocket relay — Cloudflare Workers + Node adapters)

```sh
pnpm -r build          # required in fresh worktrees before vitest
pnpm -r typecheck      # strict TS check across all 16 workspaces
pnpm test              # full Vitest suite
pnpm --filter @noodlecup/desktop run pack   # rebuild Linux unpacked desktop app
```
