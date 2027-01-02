# Noodlecup Mobile — Full Thread Module Parity Blueprint

**Base commit:** `main` @ `0fa747a`
**Scope:** Bring **ONLY the Thread module** in `apps/noodlecup-mobile` (and its required allowlist entries in `apps/server/src/runtime/relay-bridge.ts`) to full Noodlecup desktop parity across all 6 user-requested capabilities. **Do NOT modify Overview, Notes, or Settings modules.** Keep the existing E2EE relay transport intact (no Tailscale, no Cloudflare Tunnel migration).

## 1. Relay Allowlist Expansion (`apps/server/src/runtime/relay-bridge.ts`)

Add ONLY the exact routes required by the 6 thread-module capabilities (keep all admin/secret/profile-mutation/git-mutation routes blocked):

| Capability | New allowlisted `[method, template]` routes |
|---|---|
| Thread metadata, model/profile/permission switching & title regen | `["GET", "/api/threads/:id"]`, `["PATCH", "/api/threads/:id"]`, `["POST", "/api/threads/:id/regenerate-title"]` |
| Context meter, compact, handoff & stats | `["GET", "/api/threads/:id/stats"]`, `["GET", "/api/threads/:id/context"]`, `["POST", "/api/threads/:id/compact"]`, `["POST", "/api/threads/:id/reset-context"]`, `["GET", "/api/threads/:id/checkpoints"]` |
| Attachments (relay-bounded) | `["GET", "/api/threads/:id/attachments"]`, `["POST", "/api/threads/:id/attachments"]`, `["GET", "/api/threads/:id/attachments/:attId"]` |
| Prompts, skills & queue | `["GET", "/api/prompts"]`, `["POST", "/api/prompts"]`, `["GET", "/api/skills"]`, `["GET", "/api/threads/:id/queue"]`, `["DELETE", "/api/threads/:id/queue/:itemId"]` |
| Right panel — Browser | `["GET", "/api/browser/tabs"]`, `["POST", "/api/browser/open"]`, `["POST", "/api/browser/navigate"]`, `["POST", "/api/browser/close"]`, `["GET", "/api/browser/console-logs"]`, `["GET", "/api/browser/network-errors"]` |
| Right panel — Terminal | `["GET", "/api/terminals"]`, `["POST", "/api/terminals"]`, `["GET", "/api/terminals/:id"]`, `["POST", "/api/terminals/:id/input"]`, `["POST", "/api/terminals/:id/resize"]`, `["DELETE", "/api/terminals/:id"]` |
| Right panel — Files | `["GET", "/api/projects/:id/files"]`, `["GET", "/api/projects/:id/file"]` |

**Note on frame size:** Existing `MAX_RPC_RESPONSE_BYTES = 180_000` stays in place. Client must:
- Check file size before uploading attachments (reject cleanly with an honest inline error if base64 payload > `120 KiB` over the E2EE relay).
- Request bounded terminal scrollback / file preview and handle HTTP `413` gracefully with an honest message (`"Too large for E2EE relay frame"`).
- Update `apps/server/src/runtime/relay-bridge.test.ts` allowlist assertions accordingly and keep non-allowlisted admin/secret/profile-write routes returning `403`.

## 2. Six Thread-Module Workstreams (`apps/noodlecup-mobile`)

### 2.1 Create New Thread with Project or No Project
- In draft mode (`threadId === null`), show a clean project selector (`No project` + every project from `GET /api/projects`) in the composer status bar AND a quick pill in the calm empty state.
- Pass `{ profileId, model, effort, ...(projectId ? { projectId } : {}) }` to `POST /api/threads`.
- Preserve optimistic user bubble + `"Starting thread…"` + lazy `?lazy=1` transition (no `sinceSeq=0` storm).

### 2.2 Full Provider, ANY Model & Effort Selector (`ModelPickerSheet.tsx`)
- Replace the simple profile-only picker with a real **`ModelPickerSheet`** matching desktop `ModelSelector.tsx`:
  - Fetches `POST /api/profiles/:id/discover` lazily when opened (caches per session in component state, with Refresh button + loading spinner).
  - Groups models by **Provider / Profile** (shows real `profile.name`, `harnessId`, account label, and every discovered model + `defaultModel` fallback when discovery returns empty).
  - Shows **Effort** selector when the selected model/profile supports effort options (or common honest effort levels from discovery metadata).
  - Works on **both** draft threads AND existing threads (`PATCH /api/threads/:id` with `{ profileId, model, effort }` — switching providers works seamlessly and shows honest notice `"Switched to <profile> — next message will include a handoff summary"`).

### 2.3 Context Handoff & Context Compact
- Add a **`ContextMeterPill`** in the composer status bar displaying honest token/window usage from `GET /api/threads/:id/context` (`null` stays `"—"`).
- Tapping the meter (or Info tab / `+` actions menu) exposes:
  - **Compact context** → `POST /api/threads/:id/compact`
  - **Reset context with handoff** → `POST /api/threads/:id/reset-context` `{ withHandoff: true }`
  - **Reset context (clean)** → `POST /api/threads/:id/reset-context` `{ withHandoff: false }`
  - **Switch provider/model (with handoff)** → opens `ModelPickerSheet`
- Refresh context stats after turn completion (`running → idle/error`) and after compact/reset actions.

### 2.4 Full Desktop Chatbar (`MobileComposer.tsx` + `ComposerExtrasSheets.tsx`)
- Match desktop `Composer.tsx` + `ComposerStatusBar.tsx` tightly (strict OKLCH tokens, zero hex, zero native `<select>`, zero input focus outline):
  - **Queue bar** above composer card when queue items exist (`GET /api/threads/:id/queue`, remove via `DELETE /api/threads/:id/queue/:itemId`).
  - **Attachment chips** above textarea (image thumbnails or file icon + name + size + remove button) backed by hidden `<input type="file" multiple />` calling `POST /api/threads/:id/attachments` (creating the thread first on draft if needed, or queueing locally until first send with explicit `<= 120 KiB` relay size check).
  - **`+` Menu BottomSheet** mirroring desktop `Composer.tsx`:
    - Add image or file
    - Saved prompts (`GET /api/prompts`, `POST /api/prompts` create/insert)
    - Skills & workflows (`GET /api/skills`, insert into composer)
    - Compact context (`/compact`)
    - Reset / Handoff context
  - **Model/Provider/Effort trigger** → `ModelPickerSheet`
  - **Right controls:** Queue (`ListPlus`) + Stop (`Square`) while running; `ArrowUp` Send when idle.
  - **Status bar underneath:**
    - Left: Project pill (`No project` or project name; editable on drafts via `BottomSheet`)
    - Right: **Permission mode selector** (`PATCH /api/threads/:id` `{ permissionMode }`, matching desktop `PermissionSelector`: `prompt` / `accept_edits` / `auto_approve` — use exact values from `@noodlecup/domain`) + **`ContextMeterPill`**.

### 2.5 Exact Main-App Response UI (`ThreadTimeline.tsx` + `ThreadDetailView.tsx`)
- Keep all `ThreadTimeline` parity already shipped and complete the remaining desktop pieces:
  - **Timeline Search Bar** toggled from the thread header (`Search` icon → inline search input with hit count, prev/next, clear/close, matching desktop `TimelineSearchBar.tsx`).
  - **Rich callout blocks** (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`), styled inline code, copyable code blocks with language header, horizontal-scrolling GFM tables, and safe clickable links.
  - **Inline tool output/input/error** cleanly formatted + honest handling of image/screenshot markers if present in tool results.
  - **Compact desktop header:** Back · title + subtle model/status line · Search · Right-panel drawer toggle (`PanelRight`) · Stop (when running).
  - Keep strict `14px` text scale, `28px` hairline `MessageActionBar` buttons, and hairline dividers.

### 2.6 Right-Panel Drawer (`ThreadRightPanel.tsx`) — Exactly 5 Tabs
Full-height slide-in / `BottomSheet` drawer (`maxHeight="94dvh"`) registered with `registerBackHandler` so Android back swipe closes it cleanly! Segmented 5-tab bar: **`Info` · `Subagents` · `Browser` · `Terminal` · `Files`**.

1. **Info:**
   - Honest stats from `GET /api/threads/:id/stats` (input/output/cache/reasoning tokens, duration, turns — `null` stays `"—"`).
   - Context usage bar from `GET /api/threads/:id/context`.
   - Actions: `Regenerate title`, `Compact context`, `Reset with handoff`, `Clean reset`, `Fork latest`.
   - Checkpoints list from `GET /api/threads/:id/checkpoints`.
2. **Subagents:**
   - List from `GET /api/threads/:id/subagents` with status dot, title, model, updated time.
   - Tap any subagent → opens that subagent thread directly via `onOpenThread(id)`.
3. **Browser:**
   - Open tabs list (`GET /api/browser/tabs`), URL bar to open/navigate (`POST /api/browser/open`, `POST /api/browser/navigate`), close tab (`POST /api/browser/close`).
   - Collapsible **Console logs** (`GET /api/browser/console-logs`) & **Network errors** (`GET /api/browser/network-errors`).
4. **Terminal:**
   - List active terminals (`GET /api/terminals`), `+ New terminal` (`POST /api/terminals` with `projectId`/`threadId`), close (`DELETE /api/terminals/:id`).
   - Monospace scrollback viewer (`GET /api/terminals/:id`, poll every `2s` **only while the Terminal tab is open & visible**, stopped immediately on close/unmount — zero background polling!), command input bar (`POST /api/terminals/:id/input` appending `\n`), quick keys (`Ctrl+C`, `Clear`, `Enter`), honest `413` handling.
5. **Files:**
   - If `thread.projectId` is null, calm empty state (`"No project attached to this thread"`).
   - Otherwise, search/filter file tree (`GET /api/projects/:id/files`) and tap any file to view syntax-safe monospace preview (`GET /api/projects/:id/file`), with Copy button and honest `413` message when a file exceeds the relay frame cap.

## 3. Guardrails
- **Do NOT touch** `OverviewView.tsx`, `NotesView.tsx`, `SettingsView.tsx`, `apps/console/`, `apps/relay/`, `packages/`, or `KeystoreStorage*.java`.
- Only expand `apps/server/src/runtime/relay-bridge.ts` allowlist (+ tests in `relay-bridge.test.ts`); do not weaken security guards or add admin/secret routes.
- Zero hardcoded hex/rgb/hsl colors, zero native `<select>`, zero `window.confirm`/`window.alert`, zero input focus outlines.
- All React hooks strictly above early returns.
- Honest metrics (`null` → `"—"`, estimates prefixed `~`).
- Do NOT commit, push, restart desktop, or install APK — leave edits cleanly in the working tree for orchestrator verification, gate, push, repack, restart, and Nord install.

## 4. Verification Plan
1. Static audit on `apps/noodlecup-mobile/src` & `index.html` (0 hex, 0 `<select>`, 0 `window.(confirm|alert)`).
2. Hook-order check on all new/modified views.
3. `pnpm --filter @noodlecup/server build && pnpm --filter @noodlecup/server typecheck`
4. `pnpm --filter @noodlecup/noodlecup-mobile build && pnpm --filter @noodlecup/noodlecup-mobile typecheck`
5. `pnpm exec vitest run apps/server/src/runtime/relay-bridge.test.ts apps/noodlecup-mobile`
6. `pnpm --filter @noodlecup/noodlecup-mobile run build:android`
7. Report exact outputs, `git status -sb`, and `git diff --stat`.
