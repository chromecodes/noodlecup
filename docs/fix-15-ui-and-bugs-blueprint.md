# Fix 15 UI Issues & Bugs — Architectural Blueprint

## Scope & Rules
Systematically fixes all 15 user-reported UI issues and bugs across `packages/bridges`, `apps/server`, `apps/desktop`, and `apps/console`.

- Zero SQL outside `packages/db/` (no migrations needed).
- Strict 3-tone OKLCH zinc (`950 / 900 / 850` + soft white) in `apps/console`; zero hardcoded hex colors (including syntax highlight CSS); zero native `<select>`.
- Pure, React-free helpers in `apps/console/src/lib/*.ts` with colocated `*.test.ts`.
- Honest metrics, versions, and errors (`null` stays `null`; never fabricate status or versions).
- Zero shell-string interpolation (`spawn(cmd, args, ...)` only, with strict allowlists).

---

## Root Causes & Systematic Fixes (Items 1–15)

### 1. Permission prompt card styling + "Accept all"
- **Root cause:** `PermissionCard` in `apps/console/src/components/Timeline.tsx` uses loud warning/success/destructiveSolid styling (`--surface-warning`, `--warning-text`, `variant="success"`, `variant="destructiveSolid"`). Only single-request `POST /api/threads/:id/permissions/:reqId` exists.
- **Fix:**
  - Restyle `PermissionCard` to neutral 3-tone zinc (`--surface-raised`, `--border-hairline`, `--foreground` / `--muted-foreground`) with product accent primary button (`variant="default"`) for **Allow**, neutral `variant="secondary"` for **Accept all**, and quiet `variant="outline"` / `ghost` for **Deny**.
  - Add `respondAllPermissions(decision: "allow" | "deny"): Promise<number>` optional method on `HarnessSession` (implemented in `AcpSession` & `MockSession` to drain all pending requests cleanly).
  - Add `SessionManager.respondAllPermissions(threadId, decision)` and `POST /api/threads/:id/permissions/all` in `apps/server/src/app.ts` (reusing `PermissionResponseSchema`), plus `api.permissionAll(threadId, decision)` in `apps/console/src/api.ts`.
  - Wire `onPermissionAll` through `App.tsx` -> `Timeline.tsx` -> `PermissionCard` (also accept all undecided pending permissions visible in the thread if multiple exist).

### 2. Model stream errors not displayed in thread view (e.g. HTTP 404)
- **Root cause:**
  - `AcpClient.request("session/prompt", ...)` can fail or reject, OR `session/update` can carry an error/stopReason, OR `PiSession` can close/error without emitting `{ type: "error" }` + `{ type: "status", status: "error" }`.
  - `SessionManager.sendMessage()` catches `getOrCreate()` failure and patches `status: "error", lastError: msg`, **but never appends an `error` event to `thread_events`**, so the timeline shows nothing!
  - In `SessionManager.handleEvent()`, `status` events from `finally` or stale agent messages could overwrite `"error"` back to `"idle"`.
- **Fix:**
  - In `SessionManager.sendMessage()` catch block (around `getOrCreate()`), append a persisted `{ type: "error", message: msg }` event via `this.repos.threadEvents.append(...)` and call `this.onPersisted(rec)` so WS broadcasts it immediately and reload shows it.
  - In `SessionManager.sendMessage()` turn `finally` block: if `live` already encountered an error (`status === "error"`), keep `status: "error"`. Only transition `running -> idle` if still `running`.
  - In `PiSession`: on `response` with `success === false`, resolve any pending turn if it matches the prompt id and emit `{ type: "error", message }` + `{ type: "status", status: "error" }`. On `agent_end` with `msg.error` / `msg.stopReason === "error"`, emit error + `status: "error"` (not `"idle"`). On unexpected `proc.on("close", code)` while a turn is active (non-zero exit and not cancelled), emit error + `status: "error"`.
  - In `AcpSession.sendMessage()`: inspect `session/prompt` response for `stopReason === "error"` or `error` field; emit `{ type: "error", message }` + `{ type: "status", status: "error" }` instead of `{ type: "status", status: "idle" }`.

### 3. Remove focus highlight from chat box UI
- **Root cause:** `apps/console/src/components/Composer.tsx` line 461 applies `focus-within:border-[var(--ring)]` to the composer container card.
- **Fix:** Remove `focus-within:border-[var(--ring)]` so the chat composer border stays clean and uniform on focus while keeping keyboard accessibility on buttons.

### 4. Update red Kill button to blend with product accent color
- **Root cause:** `apps/console/src/components/Composer.tsx` line 625 renders the active-turn Stop/Kill button with `variant="destructiveSolid"` (harsh red).
- **Fix:** Change the composer Stop/Kill button to `variant="default"` (uses `--primary` / `--primary-foreground`) so it blends cleanly into Noodlecup's product accent palette.

### 5. Notifications & stuck/processing thread handling
- **Root cause:**
  - `PiSession` / `AcpSession` could exit unexpectedly or reject without setting `status: "error"`, leaving `SessionManager`'s `finally` to transition `running -> idle`, which triggered a fake `"Thread finished"` notification!
  - `SessionManager.cancel()` patched `status: "idle"` directly. When a user explicitly cancels/kills a turn, the notification transition evaluator sees `running -> idle` and can fire a fake `"Thread finished"` notification.
  - Also `thread_events` may not record a clean cancellation/error boundary.
- **Fix:**
  - Ensure `PiSession` and `AcpSession` ALWAYS emit `error` + `status: "error"` on failures/unexpected non-zero exit/prompt errors (never `status: "idle"`).
  - Track `cancelled` in `SessionManager` (`live.cancelled = true` on `cancel()`), and in `sendMessage` `finally`, if `live.cancelled` and no error event was emitted, keep `status: "idle"` cleanly without leaking a running state; on the client (`App.tsx` / `threadReadState.ts`), add a `cancelledThreadIdsRef` (or suppress notification when user initiates cancel) so killed turns never fire a fake `"Thread finished"` notification.
  - Add pure helper/tests in `threadReadState.test.ts` and `notifications.test.ts` covering `running -> error`, `running -> idle` (cancelled), and `running -> idle` (normal completion).

### 6. Right-click context menu in Electron desktop app
- **Root cause:** `apps/desktop/src/main.ts` removes the default application menu (`Menu.setApplicationMenu(null)`) and does not wire a `webContents.on("context-menu", ...)` handler, so Electron shows no native Cut/Copy/Paste/Select All menu in chat box or viewers.
- **Fix:** Register a `context-menu` handler on every `webContents` in `apps/desktop/src/main.ts` (inside `web-contents-created`) building a clean native template with `Undo`, `Redo`, `Cut`, `Copy`, `Paste`, `Select All` gated by `params.isEditable`, `params.selectionText`, and `params.editFlags`.

### 7. Working indicator on thread box (loader on right + shimmering `Working…` text)
- **Root cause:** `apps/console/src/components/Sidebar.tsx` renders a pulsing amber dot on the **left** side of running thread rows. `Timeline.tsx` shows `"Cooking…"` instead of `"Working…"` in the bottom live loader.
- **Fix:**
  - In `Sidebar.tsx` `ThreadRow`: keep the monochrome harness icon on the left; move the running indicator to the **right** side of the row as a crisp monochrome `Loader2` spinner (`animate-spin text-[var(--muted-foreground)]`) and subtle shimmering `Working…` label (`nc-shimmer-text`).
  - In `Timeline.tsx`: update the live waiting loader label to `"Working…"` with the same monochrome `Loader2` + `nc-shimmer-text` shimmer animation.

### 8. OpenCode `nvidia/qwen` wrongly hitting "free limit reached"
- **Root cause:** In `packages/bridges/src/acp/client.ts` line 741:
  ```ts
  if (sessionId && opts.model) {
    try { await client.request("session/set_model", { sessionId, modelId: opts.model }); } catch { /* best-effort */ }
  }
  ```
  If `opencode acp` does not support `session/set_model` or expects `session/set_config_option` (`configId: "model"`) or rejects the call, the error is silently swallowed and OpenCode keeps its default free model (`opencode/...`), hitting "free limit reached"!
- **Fix:**
  - In `openAcpSession()` (`packages/bridges/src/acp/client.ts`):
    1. Try `session/set_model` with `{ sessionId, modelId: opts.model }`.
    2. If it throws/rejects, fall back to `session/set_config_option` with `{ sessionId, configId: "model", value: opts.model }` (keeping full `provider/model` intact, e.g. `nvidia/qwen`).
    3. If both fail, queue a visible non-fatal warning/error notice on `session.pendingNotice` OR fail loudly if it's an OpenCode model mismatch? Best honest approach: queue an explicit `{ type: "error", message: ... }` notice so a silently dropped model selection can never masquerade as the chosen model!
  - In `OpencodeBridge.openSession()`: pass `opts.model` cleanly without stripping or duplicating prefixes (`provider/model` preserved verbatim).
  - Add unit tests in `packages/bridges/src/bridges.test.ts` verifying:
    - Exact `nvidia/qwen` model string reaches `session/set_model` (and falls back to `session/set_config_option` when `set_model` is unsupported).
    - No silent fallback when model selection fails.

### 9. File links refreshing app + RightPanel fullscreen + Files viewer word wrap
- **Root cause A:** `MarkdownRenderer.tsx` renders `<a href={href}>{children}</a>` without preventing default navigation for unrecognized schemes or non-http links, and in Electron `will-navigate` calls `event.preventDefault()` only for cross-origin — same-origin relative/file links can trigger full reload or navigation. Also `FileReferenceLink` should always use `type="button"` and `e.preventDefault(); e.stopPropagation();`.
- **Fix A:** Ensure `MarkdownRenderer.tsx` handles `noodlecup-file://`, `file://`, and relative/local file paths safely without ever letting `<a>` trigger app reload (`onClick` calls `e.preventDefault()` when opening in panel or IDE). Add `e.preventDefault(); e.stopPropagation();` in `FileReferenceLink`.
- **Fix B:** Add a Fullscreen / Expand toggle button (`Maximize2` / `Minimize2`) in `RightPanel.tsx` tab bar (and `Escape` key handler to exit fullscreen cleanly) that renders the right panel as a full-viewport overlay (`fixed inset-0 z-50 bg-[var(--background)]`).
- **Fix C:** Add a Word Wrap toggle button in `FilesTab.tsx` viewer header, persisted via pure helpers in `apps/console/src/lib/prefs.ts` (safe `localStorage` try/catch), toggling between `whitespace-pre` and `whitespace-pre-wrap break-words`.

### 10. IDE-style syntax highlighting for code & file viewer (light & dark OKLCH tokens)
- **Root cause:** `apps/console/src/index.css` imports `highlight.js/styles/github-dark.css` (hardcoded hex colors) and uses `filter: invert(0.92) hue-rotate(180deg)` for light mode! `FilesTab.tsx` renders plain unhighlighted text lines.
- **Fix:**
  - Create a pure React-free helper `apps/console/src/lib/syntaxHighlight.ts` + `syntaxHighlight.test.ts` that maps file extensions to highlight.js language names and highlights source text safely using `highlight.js` (already installed transitively via `rehype-highlight` / check resolution). Cap highlighting for very large files (e.g., > 200 KB or > 4,000 lines) gracefully so UI stays fast.
  - Replace `@import "highlight.js/styles/github-dark.css";` and the `filter: invert(...)` hack in `apps/console/src/index.css` with clean, theme-aware OKLCH token styles for `.hljs-*` in BOTH `:root` / `.light` and `.dark` (zero hardcoded hex colors!).
  - Apply syntax highlighting line-by-line (or per highlighted block with line numbers) in `FilesTab.tsx`.

### 11. Remove collapsible headers
- **Root cause:** `apps/console/src/components/markdown/MarkdownRenderer.tsx` splits markdown at H2/H3 into `<HeadingSection>` (`apps/console/src/components/markdown/HeadingSection.tsx`), which wraps headings in a clickable chevron button that makes H2/H3 uneven compared to H1/H4 and breaks uniform prose flow.
- **Fix:** Remove the collapsible `<HeadingSection>` wrapping from `MarkdownRenderer.tsx` (render markdown cleanly via `<ReactMarkdown>` with uniform `h1`/`h2`/`h3`/`h4` typography) and simplify `HeadingSection.tsx` / remove its usage cleanly.

### 12. `Settings → Connections` freezes/blanks the app
- **Root cause:**
  - **CRASH:** `apps/server/src/app.ts` line 2999 returns `headscaleService.syncNodes()` which is an object `{ ok, installed, synced, nodes: MeshNode[], error? }`, NOT an array! `MeshCard.tsx` line 136 sets `setNodes(nodesRes.ok ? nodesRes.data : null)` and line 588 calls `nodes.filter(...)` → `TypeError: nodes.filter is not a function`, blanking the entire app!
  - **SHAPE MISMATCH:** `apps/server/src/app.ts` line 2998 returns `fullStatus()` (`{ mode, settings, headscale, tailscale, nodes, aclPolicy, apiKeyConfigured }`), whereas `MeshCard.tsx` expects flat `MeshStatus` (`{ installed, running, version, nodeCount, tailscaleInstalled, error }`)!
  - **RESILIENCE:** `SettingsSectionContent` in `SettingsView.tsx` does NOT wrap rendered sections in `BlockErrorBoundary`, so any section throw blanks the whole app.
- **Fix:**
  - Create pure normalizer helpers in `apps/console/src/lib/connectionsNormalize.ts` + `connectionsNormalize.test.ts`:
    - `normalizeMeshNodes(raw: unknown): MeshNode[]` (accepts either array or `{ nodes: [...] }`).
    - `normalizeMeshStatus(raw: unknown): MeshStatus | null` (handles both flat `MeshStatus` and `fullStatus()` nested `{ headscale, tailscale, nodes }`).
    - `normalizeArrayResponse<T>(raw: unknown): T[]` (defensive array guard for `sshHosts`, `aliases`).
  - Use them in `MeshCard.tsx` and `ConnectionsSection.tsx`.
  - Fix `MeshCard.tsx` `load` dependency (`useEffect` / `dirtyRef`) so there's zero stale closure or refetch loop.
  - Wrap `<SettingsSectionContent>` inside `BlockErrorBoundary` in `SettingsModule.tsx` and `SettingsView.tsx` (keyed by `active` section).

### 13. Add Harness Updater inside `Settings → Updates`
- **Root cause:** `UpdatesSection.tsx` only shows `NOODLECUP_VERSION` and a static note; no harness version inspection or update endpoint exists.
- **Fix:**
  - Add pure allowlisted harness registry module `apps/server/src/runtime/harness-updater.ts` (+ unit tests):
    - Allowlist: `pi`, `opencode`, `agy` (Antigravity), `claude`, `codex`.
    - `getHarnessVersions()`: runs `binaryExists` + `runCommand(cmd, ["--version"], { timeoutMs: 8000 })` (via `spawn`, zero shell interpolation), parses honest version strings, returns `null` when missing/failed.
    - `updateHarness(harnessId)`: validates `harnessId` against the strict allowlist; runs safe `spawn(cmd, args)` (e.g. `opencode upgrade`, `npm install -g @mariozechner/pi-coding-agent@latest` or honest check for CLIs whose updater is known; wait: detect installer path/binary honestly — if unsupported/failed, return honest `{ ok: false, stdout, stderr, exitCode, error }`).
  - Wire routes in `apps/server/src/app.ts`:
    - `GET /api/harnesses/versions`
    - `POST /api/harnesses/:harnessId/update` (audit-logged)
  - Add `harnessVersions()` and `updateHarness(harnessId)` to `apps/console/src/api.ts`.
  - Add a clean **Harnesses** card in `UpdatesSection.tsx` showing each harness, installed version (or "Not installed"), Refresh/Check button, and Update button with inline result output (zero hardcoded hex, zero native `<select>`).

### 14. Smart initial scroll position when opening threads
- **Root cause:** `Timeline.tsx` only has `scrollIfNearBottom()` on length changes; it does not track the thread's `lastReadAt` at open time to scroll unread threads to the first unread response, read threads to the bottom, and running threads to the live working loader.
- **Fix:**
  - Create pure helper `apps/console/src/lib/threadScrollTarget.ts` + `threadScrollTarget.test.ts`:
    - `resolveThreadScrollTarget({ isRunning, lastReadAtAtOpen, items })`:
      - If `isRunning` → `{ kind: "bottom" }` (focuses working line).
      - If `lastReadAtAtOpen === null` (already read thread) or no item with `at > lastReadAtAtOpen` → `{ kind: "bottom" }`.
      - If unread thread (`lastReadAtAtOpen >= 0` and an assistant/event item has `at > lastReadAtAtOpen`, ignoring user messages if an assistant/process_loop follows) → `{ kind: "item", itemKey }`.
  - In `App.tsx`, capture `lastReadAt` when selecting/opening a thread **before** `markThreadRead` advances it, and pass `initialLastReadAt` to `Timeline.tsx` (reset per `threadId`).
  - In `Timeline.tsx`, apply the initial scroll once per opened thread when its items load (using `data-item-key` for unread item scroll-into-view, or `scrollTop = scrollHeight` for bottom).

### 15. Bare `file:///...` URLs in prose not rendered as clickable file links
- **Root cause:** `linkifyFileReferences` in `apps/console/src/lib/fileLinks.ts` only matches `CANDIDATE_RE` and skips anything preceded by `/` or `:`. So bare `file:///home/.../App.tsx` (including quoted `"file:///.../App.tsx"` or with `#L10` / `:10:4`) is left as raw plain text!
- **Fix:**
  - Update `linkifyLine` (and `splitTextByFileReferences`) in `apps/console/src/lib/fileLinks.ts` to match bare `file://` URIs (supporting `#L10`, `#L10C4`, `:10:4`, and stopping cleanly before trailing quotes/parens/commas/periods) inside prose while keeping code spans, fenced blocks, existing markdown links, and version numbers (`v26.14.0`) untouched.
  - Convert matched bare `file:///...` URIs into markdown links `[basename](file:///...)` (or handle cleanly so `MarkdownRenderer`'s `a` renderer turns them into clickable `FileReferenceLink` pills with monochrome `FileTypeIcon`, basename label, full path tooltip, and click-to-open in the right-panel `Files` tab).
  - Add thorough unit tests in `apps/console/src/lib/fileLinks.test.ts`.


## Update: Fix npm-Based Harness Updater Prefix (`EACCES` under nvm / Desktop `PATH`)
- Root cause: On GUI launches where `/usr/local/bin` precedes `~/.nvm/versions/node/<ver>/bin`, `updateHarness("pi")` ran system `/usr/local/bin/npm` instead of the `npm` / prefix owning the installed `pi` binary (`/home/hameed/.nvm/versions/node/v26.14.0`), failing with `EACCES: permission denied, mkdir '/usr/local/lib/node_modules/@earendil-works'`.
- Fix (`apps/server/src/runtime/harness-updater.ts`):
  - Resolve the installed harness binary path (`resolveBinaryPath`) + `realpath`.
  - Derive the owning npm global prefix (`resolveNpmPrefixFromBinary`) from `<prefix>/bin/<bin>` or `<prefix>/lib/node_modules/...`.
  - For `updateCommand.cmd === "npm"`, run `<prefix>/bin/npm` (when present) with `--prefix <prefix>` and pass `<prefix>/bin` prepended in `env.PATH` (still strict allowlist, zero shell interpolation).
  - Unit tests cover nvm prefix resolution, sibling `npm` selection, and fallback when binary is absent or non-npm.
