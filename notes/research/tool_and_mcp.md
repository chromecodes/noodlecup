# Research: Tools, MCP Architecture & Competitive Audit (`tool_and_mcp`)

> Date: 2026-12-24
> Scope: Verified research across **T3 Code**, **bb (`getbb.app`)**, **Orca (Stably AI)**, **Herdr**, and UI debugging tools (`react-grab`, BrowserTools MCP, Chrome DevTools MCP, Playwright MCP, Onlook, Stagewise) — audited **strictly against Noodlecup's CURRENT codebase (`main` @ `6aaf35a`)**, ignoring future plans.

---

## 1. How a Model Actually Knows a Tool Exists

An LLM never discovers functions you wrote in a repo by itself. It only sees tools delivered through **4 explicit channels**:

1. **MCP `tools/list` JSON Schemas (primary):** At session start, the harness spawns or connects to your MCP server and injects every tool's `name`, 1-sentence `description`, and JSON Schema `inputSchema` directly into tool definitions. **If the MCP server isn't attached to the session, the model has zero clue the tool exists.**
2. **System Prompt / `AGENTS.md` / `CLAUDE.md` (workflow glue):** Tool schemas explain *how* to call a tool; a short instruction tells the model *when* ("after editing UI files, run `preview_verify` before replying").
3. **`SKILL.md` Playbooks (progressive disclosure):** Only each skill's 1-line `name` + `description` sits in context; the full body loads on demand when relevant, avoiding prompt bloat.
4. **Inline Context Chips / User Prompts:** Clicking a DOM element or attaching a file injects exact IDs, selectors, URLs, or file paths directly into the prompt so the model acts immediately.

**Design rule:** Do **not** dump 60+ tiny tools into one session. Models pick poorly and waste tokens. Favor **~10–15 high-leverage bundle tools** (e.g., `preview_verify`, `run_checks`, `db_query_readonly`, `logs_tail`) that complete an entire check in one round-trip.

---

## 2. Optimal Agent Toolset (Coding, Frontend, Backend, Deployment)

### 2.1 Core Coding & Repo
- Baseline `read` / `edit` / `grep` / `bash` (provided natively by CLI harnesses).
- Concurrency & orchestration: `lock_read`, `lock_acquire`, `lock_edit_temp`, `lock_release`, `delegate_task`, `worktree_handoff`.
- Safety & rollback: hidden turn checkpoints + read-only `git merge-tree --write-tree` conflict radar.

### 2.2 Frontend UI Loop (Hierarchy: Direct Browser → Structure/Styles/Errors → Screenshots)
1. **Direct Browser Access (foundation):** Live state, real logins, reload/click/verify loop against the exact dev server.
2. **HTML + Computed Styles + Console/Network (90% of bugs):** Exact, fast, cheap root causes (`flex`, `overflow`, `z-index`, undefined CSS vars, `404`s, hydration errors) — works even on text-only models.
3. **Screenshots (final visual proof):** Spacing rhythm, wrapping, contrast, clipping, dark/light regressions, mobile overflow.

**Highest-ROI UI features:**
- **Element Picker → Inline Composer Chip** (cropped element screenshot + outer HTML + **React fiber / source file:line** + computed styles + recent console/network errors + URL/viewport).
- **`preview_verify` (1-call bundle):** reload + Desktop Dark/Light + Mobile (`390×844`) captures + console/network error summary.
- **Accessibility & layout audit:** contrast, ARIA labels, focus order, horizontal overflow.

### 2.3 Backend & Database Loop
- **Read-only DB inspector:** `db_schema` + `db_query_readonly` (strictly `SELECT`-only transaction).
- **Live server log tail:** `logs_tail` reading dev-server stdout/stderr ring buffer.
- **HTTP/API runner:** `http_request` returning status, headers, timing, and formatted JSON.
- **Process/port status:** `service_status` / clean restart (prevents stale-port debugging traps).

### 2.4 Deployment & QA Loop
- **Structured check runner:** `run_checks` (build/typecheck/test/lint returning *only* parsed errors, saving massive tokens).
- **Env validator (names only):** checks missing required env vars without ever exposing secret values.
- **CI / PR status:** `gh` wrapper for checks, review comments, draft PR creation.
- **Deploy smoke test:** hit staging/preview URL, assert HTTP 200 + zero console errors.

---

## 3. UI Debugging Ecosystem Comparison

| Tool | What It Nails | Gap |
|---|---|---|
| **React Grab (`react-grab`)** | Click element (`Cmd+C`) → copies exact React component stack, file path & line number | No browser control, console/network, or verify loop |
| **BrowserTools MCP** | Chrome extension tapping your **real logged-in tab** (live console, network, Lighthouse) | Requires external browser + extension |
| **Chrome DevTools MCP** | Forensic CDP diagnostics: computed styles, CSS cascade, source-mapped errors, LCP/CLS/INP | Usually separate debug Chrome; not tied to chat element picker |
| **Playwright MCP** | Driving multi-step flows, cross-browser checks, ARIA snapshots, screenshots | Not built for deep CSS cascade debugging |
| **Onlook / Stagewise** | Visual canvas / IDE browser overlay mapping clicks straight back to React/Tailwind source | Not a multi-harness orchestration console |

---

## 4. What the Best-Reviewed Specialized Tools Nail

| App | Signature Best-Reviewed Tool | Why Developers Praise It |
|---|---|---|
| **T3 Code (`pingdotgg/t3code`)** | **Two-way MCP Gateway + Element Picker Chips** | Register an MCP server *once* (`Settings → Tools`) and every harness shares it. Also exposes `/mcp` so external agents can drive T3. Plus native-on-desktop / streamed-on-remote browser preview with element picking & annotations. *(Note: Discussion `#24799` still asks for deeper CDP console/network/perf domains.)* |
| **bb (`getbb.app`)** | **Self-Building Plugins + Auto-Generated `SKILL.md`** | Prompt a new UI feature/panel → bb builds both the plugin *and* a `SKILL.md` teaching agents how to use it. Backed by persistent memory, cron automations, voice, and omni-surface CLI/API. |
| **Orca (Stably AI)** | **Browser Design Mode + Diff Annotator + ReviewDock / PreviewShip** | Click live DOM into chat, comment inline on diff lines, spin up shareable worktree preview URLs (`PreviewShip`), and run multi-model parallel review rounds (`ReviewDock`). |
| **Herdr** | **Persistent "tmux for Agents" + 3-Primitive Socket/CLI API** | Keeps real local/SSH terminal panes alive across disconnects; auto-detects `idle` / `working` / `blocked` agent states; exposes just 3 scriptable primitives (**Layout**, **Pane**, **Agent**) over CLI + Unix socket so agents drive agents. |

### 3 Real T3 Code UI-Tool Bugs to Avoid
1. **`#10366` (Screenshot timeout drops chip):** 5s capture timeout drops the image on slow/wedged compositors → always keep the DOM/CSS/source chip even if screenshot capture fails.
2. **`#29664` (Overlay clicks dismiss page dialogs):** clicking "Attach" triggers underlying page click/dismiss handlers → isolate picker overlay events cleanly.
3. **`#23139` (Hidden/minimized tabs stall frames):** background tabs fail to produce frames → check visibility and fall back to DOM/CSS inspection instead of hanging.

---

## 5. Current-Version Audit Checklist (Ignoring Future Plans)

Verified directly against **`main` @ `6aaf35a`** (code inspected, zero assumptions):

Legend: `[x]` = Shipped & wired · `[~]` = Built in code, **not wired / partial** · `[ ]` = Not built

### A. MCP Servers & Auto-Attach Wiring (Critical Findings)
- [x] **Browser MCP server exists with 20 tools** — `packages/browser/src/mcp-server.ts`:
  - `browser_tabs_list`, `browser_open`, `browser_navigate`, `browser_close`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_select`, `browser_scroll`, `browser_press_key`, `browser_wait`, `browser_screenshot`, `browser_read_markdown`, `browser_extract_table`, `browser_eval_js`, `browser_request_takeover`, `browser_console_logs`, `browser_network_errors`, `browser_computed_styles`, `browser_run_playwright`.
- [x] **Orchestration MCP server exists with 6 tools** — `apps/server/src/runtime/orchestration/mcp-server.ts`:
  - `lock_read`, `lock_acquire`, `lock_edit_temp`, `lock_release`, `delegate_task`, `worktree_handoff`.
- [x] **ACP bridge supports `mcpConfigPath`** — `packages/bridges/src/acp/client.ts:687-740` (`loadMcpServers()` wired into `session/new` & `session/load`). Covers Antigravity (`agy`) & OpenCode.
- [~] **Browser MCP auto-attach is OFF by default** — `apps/server/src/app.ts:370` enables it **only** when `NOODLECUP_BROWSER_MCP=1` (or explicit `buildApp({ browserMcp: { enabled: true } })`).
- [ ] **Orchestration MCP server is NOT attached to harness sessions** — `session-manager.ts` only handles `browserMcp`, not `orchestration/mcp-server.ts`.
- [ ] **Pi bridge does NOT load/forward `opts.mcpConfigPath`** — verified in `packages/bridges/src/pi/index.ts` (zero `mcpConfigPath` forwarding; only ACP harnesses currently receive MCP configs!).
- [ ] **Unified MCP Gateway (register once, share across all harnesses + UI manager)** — missing (T3 Code strength).
- [ ] **Expose Noodlecup itself as an HTTP `/mcp` server** — missing (external agents/scripts cannot drive Noodlecup over MCP).
- [ ] **Auto-bundled `SKILL.md` playbooks teaching agents Noodlecup tools** — missing (note: `skill-scanner.ts` *scans* user/project `SKILL.md` files, and `ComposerPalette` surfaces `/skills`, but Noodlecup ships zero built-in tool skills and `ComposerDialogs.tsx:199` isn't wired to `/api/skills` yet).

### B. Frontend UI Tooling
- [x] **Native `WebContentsView` + Desktop / Mobile (`390×844`) / Fullscreen viewports** (`apps/desktop/`, Phase D2).
- [x] **Browser CDP forensics via MCP** (`console_logs`, `network_errors`, `computed_styles`, `run_playwright` — ahead of T3 `#24799`).
- [x] **Optional MV3 Chrome/Edge companion bridge** (`apps/extension/`, loopback WS, pairing token, zero cookie RPCs).
- [x] **Non-Electron WS browser fallback + saved recipes** (`BrowserService`, `BrowserTab`).
- [~] **Separate Chromium profiles** — panel browser vs. stdio MCP browser run separate processes/profiles unless sharing desktop CDP (`resolveDesktopCdpUrl()`).
- [ ] **Element Picker → Inline Composer Chip** (cropped PNG + HTML + computed CSS + console/network errors).
- [ ] **React fiber / source `file:line` grabber** (`react-grab` style).
- [ ] **Region Annotations / comment pins on preview pages**.
- [ ] **`preview_verify` 1-call multi-viewport/theme verify bundle**.
- [ ] **Automated accessibility / contrast / overflow audit tool**.
- [ ] **Browser screen recording**.

### C. Coding, Backend, Deployment & Supervision Tooling
- [x] **Real interactive `xterm.js` PTY terminal** (`apps/server/src/runtime/pty-bridge.py`, resize, per-socket cleanup).
- [x] **Local Git read + safe write actions** (`GitDiffTab` stage/unstage/commit/push, plain checkout, dirty-tree `409`).
- [x] **M0 runtime modules built & unit-tested** (`switch-engine`, `handover-engine`, `diff-guard`, `lease-watchdog`, `checkpoint-service`, `worktree-handoff`, `conflict-radar`, `orchestrator-loop`).
- [x] **Honest token/cost stats seam** (`GET /api/threads/:id/stats` aggregates real `usage` events; `null` when absent).
- [x] **Real file/image attachment upload store** (`attachment-store.ts`, MIME allowlist, 10 MB cap, traversal-safe).
- [~] **Live `GitDiffTab` + standalone `GitView`** — write actions live in `GitDiffTab`; standalone `GitView.tsx:36` is still read-only.
- [~] **Per-bridge `usage` event verification** — seam exists; needs live smoke verification across real Pi / agy / OpenCode runs.
- [ ] **Inline Diff Line Annotator** (comment on diff lines → send straight to owning agent, Orca style).
- [ ] **Multi-model Review Gate** (`ReviewDock`-style parallel review round).
- [ ] **`db_schema` / `db_query_readonly` MCP tool** (safe SELECT-only local DB inspection).
- [ ] **`logs_tail` MCP tool** (live dev-server stdout/stderr ring buffer).
- [ ] **`http_request` / API check MCP tool** (status/headers/timing/JSON diff).
- [ ] **`service_status` / port ownership & restart tool**.
- [ ] **`run_checks` structured build/typecheck/test error parser MCP tool**.
- [ ] **`env_check` (names only, zero secret values) MCP tool**.
- [ ] **`git_pr` / CI status tool** (GitHub PR checks, comments, draft PR).
- [ ] **`deploy_smoke` URL health + console-error check tool**.
- [ ] **Persistent project memory store** (bb style).
- [ ] **3-primitive Noodlecup CLI / Unix socket API (`layout` / `pane` / `agent`)** (Herdr style).
- [ ] **Full OS desktop screen capture** (Electron `desktopCapturer`, opt-in).
- [ ] **Detached persistent terminal panes surviving app restart** (Herdr style).

---

## 6. Top 3 Immediate Wiring Fixes (Zero New Concepts Needed)

If we want **maximum immediate jump from code already sitting in the repo**:
1. **Fix `packages/bridges/src/pi/index.ts` to support `mcpConfigPath`** (or Pi extension/MCP registration) so Pi isn't blind to Noodlecup's MCP servers.
2. **Wire a single Noodlecup MCP config generator in `session-manager.ts`** attaching **both** `@noodlecup/browser` (enabled by default in dev/desktop, not hidden behind `NOODLECUP_BROWSER_MCP=1`) **and** `orchestration/mcp-server.ts`, plus a tiny built-in `SKILL.md` telling agents when to call them.
3. **Verify `browser_pick_element` / Element Picker → Composer Chip** as the very next frontend UI tool (combining our existing CDP forensics + `react-grab`-style source pointer while avoiding T3 `#10366` / `#29664` / `#23139`).
