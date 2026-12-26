# Phase T9 — Full Frontend UI Plan (T9.1–T9.5 + Developers Phase & `0.1` Additions)

**Status:** Draft for user review (**NO implementation edits yet**)
**Proposed executor:** `pi` / `nvidia/qwen/qwen4-35b-a3b` (`thinking: "high"`, `isolation: "worktree"`)
**Scope (strict, zero overlap with Backend plan):** `apps/console/src/**` ONLY.
**Do NOT modify:** `packages/**`, `apps/server/**`, `apps/cli/**`, `apps/desktop/**`, `apps/web/**`, `apps/extension/**`, **OR** `apps/console/src/components/settings/ProvidersSection.tsx` / `apps/console/src/components/settings/providers/**` / `apps/console/src/lib/provider{Groups,Favorites}.ts` *(currently being built separately in worktree `t3/b5560404`!)*.
**Consolidates:** Prior `docs/phase-t9-visuals-mesh-pr-watch-plugins-blueprint.md` (T9.1–T9.5 UI) **+** all Developers-phase & `0.1` frontend UI additions from `docs/roadmap.md`.

---

## 1. Mandatory Repo Rules
1. **Strict 3-tone OKLCH zinc (`950/900/850` + soft white)** — **ZERO hardcoded hex colors** anywhere in `apps/console/src/**`.
2. **ZERO native `<select>` elements** — always reuse `apps/console/src/components/ui/select.tsx`.
3. **ZERO `window.confirm`** — use `Dialog` for destructive/trust confirmations.
4. **Reuse existing primitives** — `Card`, `Button`, `Badge`, `Input`, `Dialog`, `Select`, `CopyButton`, `Alert`, `Popover`, `ModuleTab`, `MarkdownRenderer`, monochrome `lucide-react` icons.
5. **Pure React-free helpers + colocated tests** in `apps/console/src/lib/*.ts` / `*.test.ts`.
6. **Self-contained mirrored types** in `apps/console/src/lib/phaseT9Types.ts` so this worktree compiles cleanly against current `packages/domain` without needing the Backend worktree's uncommitted edits.
7. **Honest graceful degradation** — use `optionalReq` for GET endpoints so `404`/`501` display calm *"Not available on this server yet"* states; never fabricate metrics, tokens, statuses, or pass/fail results.

---

## 2. Pure Helpers & Colocated Tests (`apps/console/src/lib/`)

1. **`phaseT9Types.ts`** — exact TypeScript mirror of `phase-t9-backend-full-plan.md` contracts (`HtmlArtifactEvent`, `MeshSettings`, `MeshNode`, `McpOauthClient`, `PrWatchRecord`, `InstalledPluginRecord`, `PluginMarketplaceRecord`, `ThreadMcpOverrideRow`, `ApiCollectionRecord`, `ApiRequestRecord`, `TestRunRecord`, `ProjectDevScript`, `InfraContainerStatus`, `K8sPodSummary`).
2. **`fileLinks.ts` + `fileLinks.test.ts`** — parses `path/to/file.ts:42:7` references safely (rejects absolute traversal / `..` / URL schemes), builds `open-in` payloads.
3. **`threadMcpPolicy.ts` + `threadMcpPolicy.test.ts`** — computes effective `inherited` vs. `overridden` display state for `global → project → thread` tool filters (reuses `toggleToolFilter` from `mcpPresets.ts` — zero duplication!).
4. **`pluginTrust.ts` + `pluginTrust.test.ts`** — permission label/risk-tone mapping (`declarative` vs. `code`, human-readable scope descriptions).
5. **`perfFormat.ts` + `perfFormat.test.ts`** — honest formatter for latencies (`ms`), transfer sizes (`KB`/`MB`), and nullable Web Vitals (`null` → `"—"`).

---

## 3. Core T9 UI Deliverables (From Prior Blueprint)

### T9.1 UI — Sandboxed HTML Artifact Renderer (`apps/console/src/components/markdown/HtmlArtifactCard.tsx`)
- Wire into `Timeline.tsx` / `MarkdownRenderer` when `event.type === "html_artifact"`.
- Renders `<iframe sandbox="allow-scripts" src={previewUrl} />` (**explicitly NO `allow-same-origin`!**).
- Compact header bar: title, Open Fullscreen `Dialog`, `CopyButton` (HTML source when loaded), Download PNG link.

### T9.2 UI — Self-Hosted Mesh (**Headscale**) & OAuth `/mcp` Clients
- **Inside `Settings → Connections` (`ConnectionsSection.tsx` — add `Mesh (Headscale)` card):**
  - Mode `Select`: `Local only` · `Tailscale SaaS` · `Self-hosted Headscale`.
  - Headscale submode (`Managed sidecar` vs. `External URL`): `loginServerUrl`, `baseDomain`, embedded DERP toggle + port, write-only API key input (cleared immediately on submit).
  - Honest status badges (`installed`, `running`, node count, online/offline MagicDNS list).
  - **Pre-auth key minter:** creates single-use/reusable key, displays key **once** with `CopyButton`, shows ready-to-copy `tailscale up --login-server <url> --authkey <key>` command + QR pairing card for mobile.
  - **Docker Compose template modal** (copyable VPS starter config).
  - Opt-in **`Expose /mcp on Mesh`** toggle with explicit security warning.
- **Inside `Settings → Tools` (`McpExposeCard.tsx`):**
  - Add **OAuth Clients & Tokens** sub-card listing registered clients (`name`, `scopes`, `createdAt`, `Revoke` button via `Dialog`).

### T9.3 UI — PR Watch Push Wakeups
- **`GitDiffTab.tsx`:** add compact **Watch PR** / **Watching (checks|merged)** toggle badge using `Popover` + `Select` (`Until checks finish` / `Until merged`) + `Check now` + `Unwatch`.
- **`AutomationsSection.tsx` (`Settings → Automations`):** add **Watched PRs** card listing active/completed watches with last check state, conflict badge, and quick `Open thread` / `Unwatch` actions.

### T9.4 UI — `Settings → Plugins` & Marketplace (`apps/console/src/components/settings/PluginsSection.tsx`)
- Add `"plugins"` entry to `SETTINGS_SECTIONS` (`sections.ts`) and `SettingsView.tsx` (data-driven, zero nav sprawl).
- **Installed tab:** cards showing name/version, `Declarative` vs. `Code (Full Trust)` badge, permission chips (`pluginTrust.ts`), Enable/Disable toggle, View `SKILL.md` dialog, Uninstall (`Dialog` confirm).
- **Explicit Approval Dialog:** unapproved `code` plugins show clear warning + permissions list before clicking **Approve & Enable**.
- **Marketplace tab:** add/sync local path, Git URL, or JSON index URL; search/filter; **Stage Install** (never auto-runs code).
- **"Scaffold new plugin"** button inserting a guided plugin-authoring prompt into Chat composer.
- Keep `ModuleCategory = "plugin"` seam in `apps/console/src/modules/types.ts` ready for approved plugin UI modules.

### T9.5 UI — Per-Thread MCP Tool Overrides (`apps/console/src/components/panel/ThreadMcpOverridesPopover.tsx`)
- Accessible from `InfoTab.tsx` (and subtle override-count badge in `WorkspaceTopBar.tsx` when overrides > 0).
- Per server: `Select` (`Inherit` / `On` / `Off`), tool allow/deny chips (reusing `mcpPresets.ts`!), **Reset to inherited** button, and calm note *"Restart session to apply changes to a live turn."*

---

## 4. Developers Phase & `0.1` UI Additions

### D1 — IDE Connect Everywhere
- **Clickable `file:line` references** (`fileLinks.ts`) in `Timeline.tsx`, `GitDiffTab.tsx`, and tool/check error rows → opens in quick Code Viewer tab OR jumps directly into IDE (`VS Code` / `Cursor` / `Zed`).
- **Topbar IDE Split-Button** in `WorkspaceTopBar.tsx` opening the active thread's worktree/project via `POST /api/threads/:id/open-in` (fallback to `api.openIn(projectId, app)`).

### D2 — New `RightPanel` Developer Tabs (Reusing `ModuleTab`)
Add concise, focused tabs alongside existing `Browser`, `Terminal`, `Git`, `Info`, `Parallel`:
1. **`FilesTab.tsx` (Quick Code Viewer):**
   - Project file list/search (reusing `/api/projects/:id/files`), read-only line-numbered code viewer (`/api/projects/:id/file`), secret-file `403` calm banner, **Open in IDE**, and **Send snippet to chat**.
2. **`LogsTab.tsx` (Live Streaming Logs & Infra):**
   - `Select` source: Managed local services (`/api/services/:id/logs`), Docker containers/Compose, or Kubernetes pods/logs (`/api/infra/k8s`).
   - Regex filter input, auto-refresh toggle, copy & clear buttons, honest `available: false` banner when `docker`/`kubectl` is absent.
3. **`ApiTab.tsx` (API Runner / Postman-lite):**
   - Collection list, method `Select` (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`), URL input, header rows (with `SecretStore` ref name picker, never raw secret values), JSON body textarea, **Send**, response status badge, latency (`ms`), and formatted JSON body.
4. **`DbTab.tsx` (Read-Only DB Explorer):**
   - Connection `Select` (from `/api/connections/databases`), schema table tree, read-only SQL textarea (`SELECT` only), capped 100-row data table, honest `driver_not_installed` message for missing `pg`/`mysql2`.
5. **`TestsTab.tsx` (Agentic Testing & Perf History):**
   - Run history table from `/api/test-runs` (`preview_verify`, `a11y`, `playwright`, `checks`, `deploy_smoke`, `perf`), pass/fail/skipped badges, duration, screenshot artifact preview dialog, Web Vitals summary (`perfFormat.ts`), and **Re-run** button.

### D3 — Structured `UiContextChip` in `Composer.tsx`
- When `BrowserTab` Element Picker returns a picked element, attach it as a **removable visual chip** above the composer textarea (cropped thumbnail if captured, tag/selector, React `file:line`, click-to-preview popover) instead of only dumping raw text inline.
- Falls back cleanly to DOM/CSS summary when screenshot capture timed out or tab was hidden (preserves T3 `#10366` / `#23139` guards!).

### D4 — Compact Agent Monitoring Strip
- Subtle status summary popover/strip (e.g., accessible from `WorkspaceTopBar` or `DashboardView`) showing threads grouped by `working` / `blocked` / `idle` / `failed` with quick jump links.

### D5 — Expanded Integration Presets Filter (`McpPresetDialog.tsx`)
- Add category filter chips (`All`, `Dev`, `Database`, `Deploy & Infra`, `Observability`, `Comms & Productivity`) covering Calendar, Notion, Slack, Discord, Gmail, Jira, Kubernetes, and Prometheus/Grafana presets.

### D6 — Dev Scripts & Port Killer in `ServicesSection.tsx`
- **"Detect dev scripts"** button calling `GET /api/projects/:id/dev-scripts` to prefill managed services in one click (`package.json` / `Makefile` / `docker-compose.yml`).
- **"Free port…"** explicit confirmation `Dialog` calling `POST /api/services/kill-port`.

### D7 — Background Processes, `tmux` Sessions & Memory Monitor UI
- Add **Processes & Memory** card inside `Settings → Databases & Services` (`ServicesSection.tsx`) and live compact header pill inside `LogsTab.tsx` / `TerminalTab.tsx`:
  - Shows active background process count + total RSS memory load vs. host RAM (e.g., `4 running · 1.2 GB / 16 GB` via `perfFormat.ts`; `—` when unavailable).
  - Table of all running managed services, detached PTY terminals, and Noodlecup `tmux` sessions (`backend` badge: `pty` vs. `tmux`, PID, child count, RSS, CPU %, uptime).
  - Actions per row: **View Output** (`GET /api/processes/:id/output` drawer), **Copy `tmux attach`** (`CopyButton` when `backend === "tmux"`), and **Kill** (`Dialog` confirm → `POST /api/processes/:id/kill`).
  - Backend selector (`PTY` vs. `tmux` persistent) when opening a new terminal or creating a service (disabled with honest *"tmux not installed"* hint when `tmuxAvailable === false`).

---

## 5. API Client Additions (`apps/console/src/api.ts`)
Add typed methods for every route in `phase-t9-backend-full-plan.md` using `optionalReq` for all GET list/status reads so missing routes degrade gracefully during parallel development.

---

## 6. Verification Criteria
1. `pnpm --filter @noodlecup/console typecheck` → exit `0`
2. `pnpm --filter @noodlecup/console build` → exit `0`
3. `pnpm vitest run apps/console` → ALL test files green (including `fileLinks.test.ts`, `threadMcpPolicy.test.ts`, `pluginTrust.test.ts`, `perfFormat.test.ts`)
4. Zero hardcoded hex colors across all modified & new files under `apps/console/src/`
5. Zero HTML `<select` elements in `apps/console/src/`
6. Zero `window.confirm` in `apps/console/src/components/settings/` or `apps/console/src/components/panel/`
7. Zero edits outside `apps/console/src/**` and zero overlap with `ProvidersSection.tsx` / `components/settings/providers/**`
8. Clean commit on worktree branch (do NOT push/merge to `main` without review).
