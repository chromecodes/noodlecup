# Agent Product Awareness & Desktop MCP Bundling Blueprint

Status: **Implemented**

## 1. Root Causes Found
From the user's `tell-me-about-this-project.md` session and live inspection of `~/.noodlecup/mcp/` and `apps/desktop/dist/`:
1. **Built-in MCP servers were missing from `@noodlecupdesktop`:**
   - `apps/desktop/scripts/build.mjs` bundled `main.mjs`, `preload.cjs`, and copied `pty-bridge.py`, but never bundled or unpacked `devtools-mcp-server.js`, `orchestration-mcp-server.js`, or `browser-mcp-cli.js`.
   - `mcp-gateway.ts` hit `if (!existsSync(spec.cliPath)) continue;` and silently dropped all three built-in MCP servers (`noodlecup-devtools`, `noodlecup-browser`, `noodlecup-orchestration`). `~/.noodlecup/mcp/` was never even created, and `PI782`'s `<agentDir>/mcp.json` did not exist.
2. **Electron binary launch bug:**
   - Built-in stdio MCP entries used `command: process.execPath` without `ELECTRON_RUN_AS_NODE: "1"` when running under Electron (`process.versions.electron`).
3. **Missing active project context in `devtools-mcp-server`:**
   - `orchestrationEnv()` passed only `NOODLECUP_HOME` and `NOODLECUP_DB`, not `NOODLECUP_PROJECT_ID` / `NOODLECUP_THREAD_ID`, and `devtools-mcp-server.ts`'s `main()` did not read `projectId` or `defaultCwd` from env.
4. **Zero Noodlecup product awareness preamble:**
   - `SessionManager` only injected `[Current local time: …]` (`formatTimeContext`), never informing the agent that it runs inside Noodlecup, which project is active, or which built-in MCP servers (including GraphRAG `graph_overview` / `graph_context`) are actually attached.

## 2. Systematic Fix
1. **Bundle & unpack all 3 built-in MCP servers (`apps/desktop/scripts/build.mjs` + `electron-builder.json`):**
   - Bundle `devtools-mcp-server.js`, `orchestration-mcp-server.js`, and `browser-mcp-cli.js` into `apps/desktop/dist/` (with `createRequire` banner, `playwright-core` external for browser CLI) and list them in `asarUnpack`.
2. **Reuse `preferUnpackedAsarPath()` in `apps/server/src/runtime/mcp-gateway.ts`:**
   - Resolve sibling desktop-bundled filenames AND `app.asar` → `app.asar.unpacked` paths cleanly across dev, `tsc` dist, Vitest, and packed Electron.
   - Inject `ELECTRON_RUN_AS_NODE: "1"` when `process.versions.electron` is set.
   - Inject `NOODLECUP_PROJECT_ID` and `NOODLECUP_THREAD_ID` per session into built-in MCP `env`.
3. **Read project/thread/cwd env in `apps/server/src/runtime/devtools-mcp-server.ts` `main()`:**
   - Pass `projectId` and `defaultCwd` into `serveDevtoolsMcpStdio(...)` so `graph_overview`, `graph_context`, `memory_*`, and `calendar_*` default cleanly to the active project.
4. **Data-driven outgoing product-awareness preamble (`session-manager.ts` + `app.ts`):**
   - Capture real `attachedMcpServers` returned by `mcpGateway.buildSessionConfig(thread)` on `LiveSession`.
   - Add optional `formatEnvironmentContext(thread, attachedMcpServers)` (transport-only outgoing payload, never persisted to timeline — identical contract to `formatTimeContext`).
   - Emit `[Noodlecup context]` dynamically from the live `thread`, `project`, and real `attachedMcpServers` (mentioning `graph_overview`/`graph_context` strictly when `noodlecup-devtools` is actually attached!).

## 3. Verification
- Unit tests covering `formatEnvironmentContext` / attached-server awareness, `NOODLECUP_PROJECT_ID` / `ELECTRON_RUN_AS_NODE` in `mcp-gateway`, and desktop bundle existence after `pack`.
- `pnpm -r build && pnpm -r typecheck && pnpm vitest run apps/server/src/runtime/mcp-gateway.test.ts apps/server/src/runtime/devtools-mcp-server.test.ts && pnpm --filter @noodlecup/desktop run pack`.
