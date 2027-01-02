# OpenCode Interactive PTY Login Blueprint

**Status:** Active  
**Scope:** `@noodlecup/domain`, `@noodlecup/bridges`, `@noodlecup/server`, `@noodlecup/console`  
**No DB migrations required. No mobile changes. Zero new dependencies (reuses `pty-bridge.py`, `TerminalManager`, and `@xterm/xterm`).**

---

## 1. Root Cause (Verified Live)

`OpencodeBridge.startLogin()` (`packages/bridges/src/opencode/index.ts`) spawns `opencode --standalone auth login` via piped `spawnLogin()` (no PTY) with no `<target>` or `--method`.

Verified live against `opencode auth login`:
- No target, non-TTY → `Pass an integration ID or name when running without an interactive terminal` (exit `1`)
- Target with multiple methods (e.g. `opencode`), non-TTY → `Pass --method when running without an interactive terminal` (exit `1`)
- API-key target (e.g. `anthropic`, `nvidia`), non-TTY → `API key input requires an interactive terminal` (exit `1`)

Because `opencode auth login` runs an interactive TUI (arrow keys, search, OAuth URL + paste, masked API-key input), piped stdio cannot drive it.

---

## 2. Design (Zero Duplication, Data-Driven)

### 2.1 Domain Contracts (`packages/domain/src/bridge.ts`, `schemas.ts`)
- Extend `AuthMethodSpec` with optional `interactivePty?: boolean` (never hardcode `harnessId === "opencode"` in the UI).
- Extend `LoginStartOptions` / `HarnessBridge.startLogin(profile, opts?)` with optional `target?: string` and `method?: string`.
- Extend `LoginStartSchema` with optional `target` and `method` (trimmed, non-empty, max `200` chars, no null bytes, must NOT start with `-` to prevent flag injection).

### 2.2 Bridge Support (`packages/bridges/src/opencode/index.ts`, `util.ts`)
- Mark OpenCode's `oauth_cli` auth method with `interactivePty: true`.
- Add optional `loginCommandSpec?(profile, opts?) => { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string }` on `HarnessBridge` (implemented by `OpencodeBridge`, returning `opencode` + `["--standalone", "auth", "login", ...(method ? ["--method", method] : []), ...(target ? [target] : [])]` inside `opencodeEnv(profile, {})` and `profile.credentialDir`).
- Update `OpencodeBridge.startLogin()` to reuse the same spec helper so piped and PTY paths share one source of truth (zero duplication). Reject unsafe `target`/`method` values starting with `-` or containing null bytes.
- Add `envWithAugmentedPath` inside `loginCommandSpec` via `opencodeEnv` (already calls `childEnv`).

### 2.3 Server PTY Login (`apps/server/src/runtime/terminal-manager.ts`, `app.ts`)
- Extend `TerminalManager.open()` (or add `openCommand()`) to accept optional server-only `{ command, args, env }` while reusing `locatePtyBridge()` and the existing 4-byte-BE frame protocol (`pty-bridge.py`). Always force `backend: "pty"` when running a specific command (never attach/wrap inside tmux) and strip `ELECTRON_RUN_AS_NODE`.
- Add `POST /api/profiles/:id/login-pty`:
  - Validates body with `LoginStartSchema` (optional safe `target`, `method`).
  - Looks up profile + bridge; requires `bridge.loginCommandSpec` (returns `400` honestly if unsupported).
  - Derives `{ command, args, env, cwd }` strictly **server-side** — HTTP callers can never supply arbitrary commands or env vars.
  - Opens a dedicated PTY session in `TerminalManager` and returns `201 { termId, profileId }` (never leaks env/secrets).
  - Existing `/ws` `terminal_subscribe`, `terminal_input`, `terminal_resize`, and `terminal_exit` handle streaming, keystrokes, resizing, and exit notifications automatically!

### 2.4 Console Interactive PTY Panel (`apps/console/`)
- **Shared xterm theme helper:** Extract `resolveColor()` and `readTerminalTheme()` out of `apps/console/src/components/panel/TerminalTab.tsx` into `apps/console/src/lib/xtermTheme.ts` and reuse in both `TerminalTab.tsx` and `PtyLoginPanel.tsx` (zero duplication, strict OKLCH CSS tokens, zero hex colors).
- **API helper (`apps/console/src/api.ts`):** Add `startLoginPty(profileId, opts?)` calling `POST /api/profiles/:id/login-pty`, and pass optional `{ target, method }` cleanly on `startLogin`.
- **New `apps/console/src/components/settings/providers/PtyLoginPanel.tsx`:**
  - Starts the PTY login session on mount (StrictMode-safe ref guard, or explicit "Start sign-in" button on retry/error).
  - Renders an embedded interactive `@xterm/xterm` canvas (`FitAddon`, `WebLinksAddon`, CSS-token theme, `h-[280px]`) wired to existing `/ws` `terminal_subscribe`, `terminal_input`, `terminal_resize`, and `terminal_exit` (matching `TerminalTab.tsx`).
  - Shows clear hint: *"Use arrow keys, Enter, or paste into the terminal below. Sign-in finishes automatically when the CLI exits."*
  - On `terminal_exit` with `code === 0`: automatically runs `api.discover(profileId)` and calls `onFinished({ profileId, loginId: termId, exitCode: 0, discovery })`.
  - On non-zero exit: shows calm destructive `Alert` with exit code + **Retry** button.
  - Unmount cleanly closes WS (and provides a Cancel button to close the PTY if still running).
- **Wire into `AddAccountWizard.tsx` & `SigninDialog.tsx`:**
  - Data-driven switch: when `authMethod?.interactivePty === true`, render `<PtyLoginPanel>` instead of `<LoginFlowPanel>`.
  - Leave Antigravity and Pi (`interactivePty` unset/false) completely unchanged on `LoginFlowPanel`.

---

## 3. Verification Plan
1. Unit tests:
   - `packages/bridges/src/bridges.test.ts`: `OpencodeBridge` `oauth_cli` declares `interactivePty: true`; `loginCommandSpec()` builds safe args with/without `target`/`method`; rejects leading `-` / null bytes.
   - `apps/server/src/runtime/terminal-manager.test.ts`: `open()` with explicit `{ command, args, env }` spawns directly via `pty-bridge.py` (never tmux), passes isolated env, strips `ELECTRON_RUN_AS_NODE`, and fires `onExit` with real exit code.
   - `apps/server/src/server.test.ts`: `POST /api/profiles/:id/login-pty` returns `400` for unsupported harnesses and unsafe flags (`target: "--help"`), and `201 { termId, profileId }` for an OpenCode-style bridge declaring `loginCommandSpec`.
   - `packages/domain` schema check (in existing schema tests or `bridges.test.ts`): `LoginStartSchema` accepts safe `target`/`method`, rejects leading `-` and null bytes.
2. Full checks:
   - `pnpm -r build`
   - `pnpm -r typecheck`
   - Targeted Vitest runs + full `pnpm test` (report exact counts).
3. Zero hardcoded hex colors, zero native `<select>`, zero `window.confirm`, zero mobile/skills/held-branch changes.
