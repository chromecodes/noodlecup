# `0.1` Integration Wiring Pass — Blueprint

> **Status:** Wired — gate green (`pnpm -r build` ✓, `pnpm -r typecheck` ✓, `pnpm test` 2232/2232 ✓; uncommitted worktree pass)  
> **Base commit:** `main` @ `d39a206` (pushed to `origin/main`)  
> **Scope:** Wire the already-built, already-tested Plan A (`03e56d4`), Plan B (`42e0fe9`), and console `mcp_server_updated` WS listener onto live `main` — completing the core `0.1` integration gap with **zero DB migrations**, **zero duplication**, and **zero new dependencies**.

---

## 1. Exact Pending Inventory (Re-Verified on `d39a206`)

1. **Plan A (`03e56d4` — observability & deploy connectors):**
   - `apps/server/src/runtime/ops-routes.ts` (`registerOpsRoutes(app, ctx)`) is **not** mounted in `apps/server/src/app.ts`.
   - `apps/server/src/runtime/ops-mcp-tools.ts` (`OPS_MCP_TOOLS` — 5 tools: `observability_sentry_issues`, `observability_otel_summary`, `deploy_status`, `deploy_logs`, `deploy_smoke_browser`; `createOpsMcpHandler(deps)`) is **not** wired into `devtools-mcp-server.ts` / `internal-mcp-bridge.ts`.
   - `apps/console/src/lib/uiGuideHarness.ts` currently has **47** devtools tools → must sync to **52** devtools tools (**89** total wired: `27` browser + `52` devtools + `10` orchestration) in the same pass!
2. **Plan B (`42e0fe9` — HMAC webhooks, tool budget profiles, UI debug polish):**
   - `apps/server/src/runtime/webhook-routes.ts` (`registerWebhookRoutes(app, ctx)`) is **not** mounted in `apps/server/src/app.ts`.
   - `apps/server/src/runtime/tool-profiles.ts` (`TOOL_PROFILE_IDS`, `summarizeToolProfiles`, `filterToolsByProfile`, `mergeProfileOverrides`) has **no** live HTTP endpoint exposing summaries/filtering yet (add minimal read-only `GET /api/mcp/tool-profiles` returning real `summarizeToolProfiles` over the live built-in tool definitions!).
   - `apps/console/src/components/settings/ToolProfilesAndWebhooksCard.tsx` is **not** mounted in Settings (wire inside `ToolsSection` / `Settings → Tools` — do NOT invent an extra nav section unless needed; keep 18 Settings sections clean!).
   - `apps/console/src/components/preview/PreviewAnnotationsOverlay.tsx` and `apps/console/src/lib/reactSourceGrab.ts` are **not** consumed yet — inspect `BrowserTab.tsx` / element picker cleanly and wire as an opt-in annotation overlay toggle (with `onSendToComposer` seam) + `extractReactSourceFromElement` enrichment when picking DOM elements.
3. **Console WS Gap:**
   - Server emits `mcp_server_updated` in **9 places** in `apps/server/src/app.ts`, but `apps/console/src/` has **zero listeners** for it! Wire a handler in the console's global WS hook / `ToolsSection` / `IntegrationsSection` so MCP server changes refresh live without manual reload.
4. **Tiny Shared-Helper Cleanup (Optional, Only If Clean):**
   - Check `apps/server/src/runtime/tool-profiles.ts` (`estimateToolSchemaTokens`) and `apps/server/src/runtime/context-estimate.ts` — reuse `estimateTokens` from `@noodlecup/domain` (`packages/domain/src/usage.ts`) if trivial without changing behavior.

### Non-Goals
- **Zero DB migrations** (`noodlecup.db` stays at `MIGRATION_018_SQL`).
- **Zero new npm dependencies.**
- Do **not** touch held branches (`mobile` `c2cf985`, `e4d1c47`), `docs/multi-node-fleet-blueprint.md` (`0.2`), `docs/brainstorm-quota-benchmark-blueprint.md` (`0.2.5`), or `docs/code-symbol-index-mcp-blueprint.md`.
- Do **not** invent fake credentials, webhook deliveries, Sentry issues, or deploy logs — all errors/unconfigured tokens return honest `ok: false` / `hasSecret: false` states.

---

## 2. Exact Wiring Plan (Inspect Before Editing)

### A. Plan A — Observability & Deploy Wiring
1. **`apps/server/src/app.ts`:**
   - Import `registerOpsRoutes` from `./runtime/ops-routes.js` (read `OpsRoutesContext` & `docs/observability-and-deploy-tools-blueprint.md` §7 first!).
   - Wire `secretStore` + existing `browserService` (for browser-backed `deploy_smoke` runner) into `registerOpsRoutes(app, ...)`.
   - Pass the same `opsMcpDeps` / `OpsMcpHandler` into `InternalMcpBridge` / `DevtoolsMcpHandler`.
2. **`apps/server/src/runtime/devtools-mcp-server.ts` & `internal-mcp-bridge.ts`:**
   - Append the 5 `OPS_MCP_TOOLS` definitions to `DEVTOOLS_TOOL_DEFINITIONS` (**47 → 52** tools).
   - Add optional `opsHandler?: OpsMcpHandler` on `DevtoolsMcpContext` / `InternalMcpBridgeDeps`; dispatch those 5 tool names to `opsHandler.callTool(name, args)` (returning an honest error if `opsHandler` is absent).
   - Update `devtools-mcp-server.test.ts` (assert **52** tools + verify all 5 names dispatch cleanly).
3. **`apps/console/src/lib/uiGuideHarness.ts` (+ `.test.ts`):**
   - Add the 5 `OPS_MCP_TOOLS` entries so parity test enforces **52** devtools / **89** total wired tools.

### B. Plan B — Webhooks, Tool Profiles & UI Debug Wiring
1. **`apps/server/src/app.ts`:**
   - Import `registerWebhookRoutes` from `./runtime/webhook-routes.js` (read `WebhookRoutesContext` & `event-webhooks.ts` first!).
   - Persist webhook source metadata under `join(home, "webhooks", "sources.json")` (atomic `0600` temp + rename — reuse the existing store helper in `event-webhooks.ts`!), secrets strictly in `secretStore`.
   - On verified webhook event (`onEvent`), record an honest `audit_events` entry (redacted — never raw secrets or unbounded payload bodies!) and broadcast a lightweight WS event if helpful.
   - Add minimal `GET /api/mcp/tool-profiles` returning `{ profiles: summarizeToolProfiles(liveTools) }` computed from the real built-in tool definitions (zero hardcoded counts!).
2. **`apps/console/src/api.ts`:**
   - Add typed helpers for `/api/webhooks/sources` (list/create/patch/delete) and `/api/mcp/tool-profiles`.
3. **`apps/console/src/components/settings/ToolsSection.tsx` (check actual filename in `settings/`):**
   - Render `ToolProfilesAndWebhooksCard` wired to live `/api/mcp/tool-profiles` and `/api/webhooks/sources` API calls (zero mock data, honest empty/error states, zero native `<select>`, zero hardcoded hex colors).
   - Also keep `ToolProfilesAndWebhooksCard` inside the existing Settings → Tools section (do NOT add a 19th nav section unless strictly needed).
4. **`apps/console/src/components/panel/BrowserTab.tsx` (and/or existing element-picker component):**
   - Check how element picking / composer context injection works first!
   - Wire `PreviewAnnotationsOverlay` behind an explicit opt-in toggle button (default `false` so existing preview interaction is unchanged!) with `onSendToComposer` seam sending markdown annotations cleanly.
   - Where DOM element inspection runs inside the console DOM, enrich picked metadata with `extractReactSourceFromElement(el)` / `formatReactSourceChip(...)` when non-null (honest `null` degradation otherwise).

### C. Console `mcp_server_updated` WS Listener
- Inspect `apps/console/src/state/useWorkspace.ts` (and wherever `mcp_servers` are loaded in `ToolsSection` / `IntegrationsSection` / `App.tsx`).
- Subscribe to `{ type: "mcp_server_updated" }` on the existing `/ws` client (follow the exact pattern used for `health_monitor_updated` / `calendar_updated`) and refresh MCP server state cleanly.

---

## 3. Verification Gate (Mandatory)

1. Verify zero hardcoded hex colors, zero native `<select>`, zero SQL outside `packages/db/`, zero edits to `migrations.ts` / `schema.ts`.
2. Add/update targeted tests covering:
   - `devtools-mcp-server.test.ts` (**52** tools, all 5 `OPS_MCP_TOOLS` dispatched + honest missing-handler error).
   - `uiGuideHarness.test.ts` (**52** devtools / **89** total wired parity).
   - Server route integration test in `app.ts` test suite confirming `/api/ops/*`, `/api/webhooks/sources`, and `/api/mcp/tool-profiles` are mounted and return honest unconfigured/empty responses.
   - Console WS listener test (or unit test on the handler) for `mcp_server_updated`.
3. Run `pnpm -r build && pnpm -r typecheck && pnpm test` — report exact counts and verify any pre-existing flakes (`subagent-service.test.ts`) in isolation.
4. Update `docs/0-1-integration-wiring-blueprint.md` status line once green (do **not** commit or push).
