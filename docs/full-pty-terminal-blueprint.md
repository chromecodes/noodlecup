# Noodlecup Full Interactive PTY Terminal Blueprint

**Status:** Plan ready — queued immediately after Phase 3 (`thr_et8szcn96t`) merges (avoids collision on `apps/server/src/app.ts` and `pnpm-lock.yaml`)
**Goal:** Replace the current pty-less piped `<pre>` + `<Input>` runner in the Right Panel **Terminal** tab with a **real, full-featured interactive PTY terminal** powered by **`xterm.js`** (`@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`) and a true POSIX PTY on the server.

---

## 1. Root Cause Diagnosed (2026-12-22)

1. **Terminal (`TerminalTab.tsx` + `terminal-manager.ts`):**
   - `apps/server/src/runtime/terminal-manager.ts` spawns the shell with plain pipes (`stdio: ["pipe", "pipe", "pipe"]`) — **no PTY**. That means no interactive prompt, no ANSI/256/truecolor, no raw keystrokes, no Tab completion, no arrow-key history, no signal handling for TUIs, and no terminal resize (`TIOCSWINSZ`).
   - `apps/console/src/components/panel/TerminalTab.tsx` renders raw `<pre>{output}</pre>` plus a line-buffered `<Input>` form that sends `input + "\n"` on Enter.
2. **Browser (`BrowserTab.tsx`):**
   - Currently renders a plain sandboxed `<iframe src={current} />`, which external websites block with `X-Frame-Options: DENY` or CSP `frame-ancestors 'none'`.
   - **Already being replaced** by Phase 3 (`@thread:thr_et8szcn96t`), which adds the server-managed Chromium screencast **Live Agent Browser** mode over `/ws` (never blocked by iframe headers).

---

## 2. Architecture

```
Browser (Right Panel → TerminalTab.tsx)
  @xterm/xterm + @xterm/addon-fit + @xterm/addon-web-links
  (styled with Noodlecup 3-tone zinc OKLCH CSS tokens — zero hex colors)
        │  /ws JSON frames
        │  → terminal_open   { termId, projectId?, threadId?, cols, rows }
        │  → terminal_input  { termId, data }          (raw keystrokes, incl. \x03, arrows, Tab, paste)
        │  → terminal_resize { termId, cols, rows }    (live ResizeObserver → FitAddon)
        │  → terminal_close  { termId }
        │  ← terminal_output { termId, data }          (raw PTY stream incl. ANSI escape codes)
        │  ← terminal_exit   { termId, code }
        │  ← terminal_error  { termId, error }
        ▼
apps/server/src/runtime/terminal-manager.ts
  Real PTY backend (node-pty if compatible with Node 26, OR zero-build Python stdlib PTY helper)
  • Preserves per-socket session ownership & 128 KB ring-buffer scrollback
  • Supports real resize(termId, cols, rows)
  • Proper SIGTERM → SIGHUP → SIGKILL teardown on closeAll() / socket disconnect
```

### PTY backend choice (no fragile native failures)
- Prefer **`node-pty`** *only* if prebuild/build succeeds cleanly on Node `v26.14.0` during install + vitest smoke.
- Otherwise use a tiny, zero-dependency, stdlib **`apps/server/src/runtime/pty-bridge.py`** (~55 lines using `pty.openpty()`, `fcntl.ioctl(TIOCSWINSZ)`, `os.execvpe(shell, [shell, "-i"], env)`, `select`, and a control channel for resize) spawned by `TerminalManager` via `spawn("python3", ...)`.
- Both satisfy the exact same `PtyBackend` interface so tests run fast and deterministically.
- Never interpolate shell commands: `shell` is passed as `argv[0]`, never through `/bin/sh -c`.

---

## 3. UI & Theme (`TerminalTab.tsx`)

- Full-bleed `@xterm/xterm` canvas filling the tab (`flex-1 min-h-0 overflow-hidden`) — **no** separate `<Input>` bar at the bottom; users type directly into the terminal!
- **`@xterm/addon-fit` + `ResizeObserver`**: automatically refits `cols × rows` whenever the Right Panel is dragged wider/narrower (320–760px) or window resizes, and sends `terminal_resize` to the server.
- **`@xterm/addon-web-links`**: clickable URLs in terminal output (opens in new tab with `noopener,noreferrer`).
- **Dynamic theme binding**: reads computed CSS variables (`--surface-recessed`, `--readback-foreground`, `--primary`, `--destructive`, `--success`, `--warning`, `--muted-foreground`) on mount and whenever `.dark`/`.light` toggles (`MutationObserver` on `document.documentElement`), so **zero hardcoded hex colors** appear in `TerminalTab.tsx`.
- **Keep header controls minimal**: status dot, shell label, `Clear` (`term.clear()`), `Restart` (new PTY session).
- **Keep tab mounted on tab switch** (already true in `RightPanel.tsx`) so running processes like `pnpm dev`, `htop`, or `vim` survive switching to Info/Git/Browser/Chat tabs.

---

## 4. Files Changed (when dispatched after `thr_et8szcn96t` merges)

- `apps/server/src/runtime/terminal-manager.ts` (+ `pty-bridge.py` if using stdlib PTY)
- `apps/server/src/runtime/terminal-manager.test.ts` (verify real PTY prompt/echo/ANSI, `resize`, `Ctrl+C`, `closeAll`, exit propagation)
- `apps/server/src/app.ts` (handle `terminal_resize` message on `/ws` alongside existing `terminal_open`/`input`/`close`)
- `apps/server/src/server.test.ts` (WS `terminal_resize` + real PTY round-trip test)
- `apps/console/package.json` + `pnpm-lock.yaml` (add `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`)
- `apps/console/src/components/panel/TerminalTab.tsx` (full xterm.js interactive terminal)

---

## 5. Verification Required
1. `pnpm -r build && pnpm -r typecheck && pnpm test`
2. Live headless-browser QA on the Right Panel Terminal tab:
   - Real interactive prompt appears on open (no line input box).
   - ANSI colors render (`printf '\033[32mOK\033[0m\n'`).
   - Tab completion, arrow-key history, `Ctrl+C`, and drag-resize (`terminal_resize`) work.
   - `echo $$` and `stty size` reflect live PTY and panel dimensions.
3. Zero hardcoded hex colors in `TerminalTab.tsx`.
