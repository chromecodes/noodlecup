# Brainstorm — Dual-Surface Module & Thread Companion Blueprint

> **Status:** Active blueprint — ready to execute (Wave 1 backend/domain → Wave 2 frontend, or single worktree pass)  
> **Base commit:** `main` @ `888d7e5`  
> **Supersedes:** canvas scope of draft `docs/brainstorm-quota-benchmark-blueprint.md` (weekly quota bin-packing & 24h passive micro-probes stay in `0.2.5` follow-up).  
> **License verified:** `@excalidraw/excalidraw@0.18.1` (**MIT**) officially supports `react: '^17.0.2 || ^18.2.0 || ^19.0.0'` (`apps/console` uses `react@^19.3.1`). Zero AGPL-3.0 code.

---

## 1. Product Model — Both Ways, One Board, Zero Duplication

Every sketch is a **`brainstorm_boards`** row linked to its **`thread_id`** (nullable for standalone boards) and **`project_id`** (nullable). **Both surfaces share one database row, one WS live stream, and one `<BrainstormSurface />` component:**

1. **Standalone `Brainstorm` Module** (`apps/console/src/modules/registry.tsx`, `id: "brainstorm"`):
   - **Nav column:** all boards grouped by project (search, linked-thread badge, `+ New Board`, delete via two-step `Dialog` — zero `window.confirm`).
   - **Workspace:** `<BrainstormSurface variant="full" />` — wide canvas, Decisions log, ASCII / Mermaid / Semantic IR preview, Tasks DAG, **"Open Thread"** jump (creates/opens linked discussion thread).
   - **Right panel:** linked thread chat or node/decision inspector.
2. **Thread View → Right Panel `"brainstorm"` tab** (quick parallel companion right beside live chat!):
   - Auto-loads the active thread's linked board (`GET /api/brainstorms?threadId=<id>`), or 1-click **"New Quick Sketch"** bound to that thread.
   - Renders **`<BrainstormSurface variant="compact" />`** for quick **UI wireframes** or **flowchart examples** right next to the chat.
   - **1-click starter templates:** `UI Shell`, `Flowchart`, `Sequence`, `Blank` (zero blank-canvas friction).
   - **Send Sketch (`ASCII · ~N tok` / `Mermaid` / `Semantic IR`)** injects straight into the Thread composer — **never** sends raw Excalidraw stroke/coordinate JSON to the LLM!
   - **Open Full Board** jumps seamlessly into the standalone `Brainstorm` module with the exact same board selected.

---

## 2. Core Invariants (Non-Negotiable)

1. **Zero raw canvas JSON to LLMs:** compile every scene into compact **Semantic Node/Edge IR** (`~40–120` tok), **Box-Drawing ASCII wireframe** (`~60–180` tok), or **Mermaid** (`~50–150` tok). Reuse `estimateTokens` from `packages/domain/src/usage.ts` (labeled `~` / `estimated: true`).
2. **Optimistic concurrency:** every `brainstorm_boards` row carries an integer `version`. Human saves pass `expectedVersion` (`409 Conflict` on mismatch with clean reload prompt — never silently clobber agent edits!).
3. **Zero duplication:** one `<BrainstormSurface />` component, one pure compiler module in `@noodlecup/domain`, one `BrainstormRepository` in `@noodlecup/db`.
4. **Zero SQL outside `packages/db/`**; **append-only `MIGRATION_020_SQL`** (never rewrite `001..019`).
5. **Lazy-load Excalidraw:** dynamic `import("@excalidraw/excalidraw")` behind `BrainstormCanvasAdapter` so the main console bundle stays fast. Respect `useOverlayOcclusion()` inside Electron desktop.
6. **UI tokens & primitives:** strict 3-tone OKLCH zinc palette (`950 / 900 / 850` + soft white), `--border`, `--primary`, `--warning`, `--destructive`, `--success`, monochrome `lucide-react` icons, **zero hardcoded hex colors**, **zero native `<select>`** (use `ui/select.tsx`), **zero `window.confirm`**. *(Note: Excalidraw's own canvas theme follows light/dark polarity via `theme="dark" | "light"` derived from `isLightThemeMode(themeMode)`.)*

---

## 3. Pure Compiler & Graph IR (`packages/domain/src/brainstorm.ts` + `.test.ts`)

Re-export from `packages/domain/src/index.ts`. **Zero `node:*` imports**, zero React, zero LLM.

- **Zod schemas & types:**
  - `BrainstormNodeKind = "box" | "container" | "decision" | "process" | "endpoint" | "note"`
  - `BrainstormNode`: `{ id, label, kind, note?, parentId?, x?, y?, w?, h? }`
  - `BrainstormEdge`: `{ id, from, to, label? }`
  - `BrainstormSceneGraph`: `{ nodes: BrainstormNode[], edges: BrainstormEdge[] }`
  - `BrainstormDecisionStatus = "open" | "accepted" | "rejected"`
  - `BrainstormDecisionRecord`, `BrainstormTaskRecord`, `BrainstormBoardRecord`, `BrainstormBoardSummary`
  - `BrainstormCompileFormat = "ascii" | "mermaid" | "semantic"`
  - `BrainstormTemplateId = "blank" | "ui_shell" | "flowchart" | "sequence"`
- **Deterministic compiler functions:**
  1. **`compileExcalidrawToGraph(sceneJson: unknown): BrainstormSceneGraph`**
     - Filters `!el.isDeleted`.
     - Maps `rectangle` / `frame` / `ellipse` / `diamond` → nodes; skips raw `freedraw` strokes (keeps optional `[sketch]` note if labeled).
     - Attaches `text` via `containerId` or geometric center-inside-box fallback.
     - Resolves `arrow` / `line` endpoints via `startBinding.elementId` / `endBinding.elementId` (nearest-edge fallback).
     - Builds containment tree (`parentId`) sorted largest-area first.
  2. **`renderGraphAsAscii(graph, opts?: { maxCols?: number }): string`**
     - Coordinate compression (unique sorted X/Y edges, collapsed empty gaps, minimum box width `label.length + 4`, min height `3`, default cap `80` cols).
     - 4-bit junction bitmask (`N=1, E=2, S=4, W=8`) merging corners into crisp `┌ ┐ └ ┘ ┬ ┴ ├ ┤ ┼ ─ │`!
     - `diamond` → `< label >`, `ellipse` → `( label )`, orthogonal arrows ending in `► ◄ ▲ ▼`.
     - Appends concise `Edges: A -> B (label) · ...` footer when edges exist so topology is **lossless** even if lines cross.
  3. **`renderGraphAsMermaid(graph): string`** — emits valid `flowchart TD` with quoted node labels (handles parentheses/brackets safely) and edge labels.
  4. **`applyAgentGraphPatch(existingScene, patch: { nodes, edges }): { sceneJson, graph }`** — merges agent-created/updated nodes & edges deterministically on a clean non-overlapping grid (never piles on `(0, 0)`), keeping existing human positions intact!
  5. **`buildBrainstormTemplate(templateId): { sceneJson, title }`** — clean starter Excalidraw scenes for `ui_shell`, `flowchart`, `sequence`, `blank`.

---

## 4. Database Layer (`packages/db` — append-only `MIGRATION_020_SQL`)

Append after `MIGRATION_019_SQL` (`model_ratings`). Register `"020"` in `MIGRATION_VERSIONS` (`client.ts`), all 3 tables in `DB_STATUS_TABLE_ALLOWLIST` (`maintenance.ts`), Drizzle tables in `schema.ts`, and `BrainstormRepository` on `Repositories` (`repositories.ts`). Update `apps/server/src/t8-routes.test.ts` expected versions to include `"020"`.

1. **`brainstorm_boards`:** `id PK`, `project_id` (nullable), `thread_id` (nullable), `title`, `scene_json` (Excalidraw JSON string), `semantic_json` (compiled `BrainstormSceneGraph`), `ascii_cache` (precompiled wireframe), `version INTEGER NOT NULL DEFAULT 1`, `created_at`, `updated_at`.
   - Indexes: `idx_brainstorm_boards_thread(thread_id)`, `idx_brainstorm_boards_project(project_id, updated_at DESC)`.
2. **`brainstorm_decisions`:** `id PK`, `board_id FK → brainstorm_boards(id) ON DELETE CASCADE`, `node_id` (nullable), `title`, `status` (`open | accepted | rejected`), `rationale`, `created_at`, `updated_at`.
   - Index: `idx_brainstorm_decisions_board(board_id)`.
3. **`brainstorm_tasks`:** `id PK`, `board_id FK → brainstorm_boards(id) ON DELETE CASCADE`, `title`, `description`, `depends_on_json` (string[]), `task_kind`, `est_tokens_p50` (nullable), `est_tokens_p90` (nullable), `actual_tokens` (nullable), `calendar_event_id` (nullable), `status` (`draft | scheduled | done`), `created_at`, `updated_at`.
   - Index: `idx_brainstorm_tasks_board(board_id)`.

---

## 5. Server API, WS Broadcast & MCP Tools (`apps/server`)

### HTTP Routes (`apps/server/src/runtime/brainstorm-routes.ts` + `.test.ts`)
Mount via `registerBrainstormRoutes(app, { repos, broadcast })` in `apps/server/src/app.ts`:
- `GET /api/brainstorms` (`?projectId=&threadId=&q=`) → `{ boards: BrainstormBoardSummary[] }`
- `POST /api/brainstorms` (`{ title, projectId?, threadId?, templateId?, sceneJson? }`) → `201 { board }`
- `GET /api/brainstorms/:id` → `{ board, decisions, tasks }`
- `PATCH /api/brainstorms/:id` (`{ title?, threadId?, projectId?, sceneJson?, expectedVersion? }`) → returns **`409 Conflict`** if `expectedVersion !== current.version`; auto-recompiles `semantic_json` + `ascii_cache` server-side; bumps `version`; broadcasts `brainstorm_updated`.
- `DELETE /api/brainstorms/:id` → `204`
- `GET /api/brainstorms/:id/compiled` (`?format=ascii|mermaid|semantic`) → `{ boardId, version, format, content, approxTokens, estimated: true }`
- `POST /api/brainstorms/:id/decisions`, `PATCH /api/brainstorms/:id/decisions/:decisionId`, `DELETE /api/brainstorms/:id/decisions/:decisionId`
- `POST /api/brainstorms/:id/tasks`, `PATCH /api/brainstorms/:id/tasks/:taskId`, `DELETE /api/brainstorms/:id/tasks/:taskId`
- `POST /api/brainstorms/:id/tasks/:taskId/send-to-calendar` (`{ startAt, endAt, timezone? }`) → creates a real `calendar_events` row reusing `repos.calendarEvents` & links `calendar_event_id`!

### WebSocket Event
- Broadcast `{ type: "brainstorm_updated", boardId, threadId, projectId, version, updatedAt }` on every board/decision/task mutation so **both** the Standalone module AND the Thread Right Panel update live.

### 6 Built-in MCP Tools (`noodlecup-devtools` `52 → 58`, total wired `89 → 95`)
Sync `apps/console/src/lib/uiGuideHarness.ts` (+ `.test.ts`) in the **same commit**!
- `brainstorm_list` `(projectId?, threadId?, q?)` — summary metadata only (never raw scene JSON).
- `brainstorm_create` `(title, projectId?, threadId?, templateId?)` — defaults `threadId`/`projectId` from caller context (`null` allowed for standalone); broadcasts `brainstorm_updated`.
1. **`brainstorm_read`** `(boardId?, format?: "ascii" | "mermaid" | "semantic")` — defaults to caller's linked thread board (`x-noodlecup-thread-id`). Returns compact compiled view + decisions + draft tasks + `approxTokens` (`estimated: true`).
2. **`brainstorm_upsert_nodes`** `(boardId?, nodes[], edges[])` — calls `applyAgentGraphPatch`, increments `version`, broadcasts `brainstorm_updated`.
3. **`brainstorm_log_decision`** `(boardId?, title, status, rationale, nodeId?)` — logs an `open | accepted | rejected` decision tied to the board.
4. **`brainstorm_propose_tasks`** `(boardId?, tasks[])` — persists draft DAG tasks with honest `~` P50–P90 ranges (derived from user/agent input; `null` when unknown — never fabricated).

---

## 6. Frontend Architecture (`apps/console`)

1. **`apps/console/src/api.ts`** — typed CRUD + compiled + decisions + tasks + send-to-calendar helpers.
2. **`apps/console/src/state/useWorkspace.ts`** — track `brainstormTick` / last `brainstorm_updated` payload (mirrors `mcpServersTick` / `gitDiffTick`).
3. **`apps/console/src/lib/rightPanelPrefs.ts` (+ `.test.ts`)** — add `"brainstorm"` to `RightPanelTabKind`.
4. **`apps/console/src/components/brainstorm/`** (shared by **both** surfaces — zero duplication!):
   - `BrainstormCanvasAdapter.tsx` — lazy-loaded `@excalidraw/excalidraw` wrapper (`theme={isLightThemeMode ? "light" : "dark"}`, debounced autosave with `expectedVersion`, conflict banner with Reload button).
   - `BrainstormSurface.tsx` (`props: { boardId, variant: "full" | "compact", onOpenThread?, onOpenFullBoard?, onSendToComposer? }`) — 3 inner tabs:
     - **Canvas** (Excalidraw + template picker + live `"Agent updated"` pulse + version indicator)
     - **Decisions** (add/edit/toggle `open | accepted | rejected` + delete via two-step `Dialog`)
     - **Compile & Tasks** (`ASCII` / `Mermaid` / `Semantic IR` live preview with **`~N tok`**, `CopyButton`, **`Send to Thread`** button, and task list with `~P50–P90` ranges + **Send to Calendar**!)
   - `index.ts` barrel export.
5. **Surface 1 — Standalone Module:** `apps/console/src/components/modules/brainstorm/BrainstormModule.tsx` (+ `BrainstormNav.tsx`) registered in `apps/console/src/modules/registry.tsx` (`id: "brainstorm"`, label `"Brainstorm"`, monochrome `lucide-react` icon e.g. `PenTool` / `Workflow`).
6. **Surface 2 — Thread View Right Panel Tab:** `apps/console/src/components/panel/BrainstormTab.tsx` wired into `RightPanel.tsx` (`kind: "brainstorm"`, auto-resolves active thread's board, 1-click template creation, **`Open Full Board`** jump, **`Send to Composer`** seam).

---

## 7. Execution Waves & Verification Gate

- **Wave 1 (Backend + Compiler, zero UI churn):** `packages/domain/src/brainstorm.ts` (+ test) → `packages/db` `MIGRATION_020_SQL` + `BrainstormRepository` (+ test) → `brainstorm-routes.ts` (+ test) → 4 MCP tools in `devtools-mcp-server.ts` / `internal-mcp-bridge.ts` / `app.ts` + `uiGuideHarness.ts` (**56** devtools / **93** total wired) + `t8-routes.test.ts`.
- **Wave 2 (Dual-Surface Frontend):** add `@excalidraw/excalidraw` (`^0.18.1`) to `apps/console/package.json` → `api.ts` → `useWorkspace.ts` → `rightPanelPrefs.ts` → shared `components/brainstorm/` → `BrainstormModule` + `BrainstormTab` + `RightPanel` + `registry.tsx`.
- **Verification Gate:** `pnpm -r build && pnpm -r typecheck && pnpm test` — zero hex colors, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero raw Excalidraw JSON sent to LLMs.
