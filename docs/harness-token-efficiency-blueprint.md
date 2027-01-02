# Harness Token-Efficiency Blueprint

**Status:** Active  
**Scope:** `@noodlecup/server` (`session-manager.ts`, `http-request.ts`, `system-apps.ts`, `devtools-mcp-server.ts`) + unit tests  
**No DB migrations required. No mobile changes. No changes to user-owned skills or system prompts.**

---

## 1. Context & Evidence (Thread `20f2d420-decb-42c0-b34f-b43b92d023fb`)

A 22-step Pi run (`qwen/qwen4-35b-a3b`, `projectId: null`) consumed **332,462 input tokens** (247 s total). Tool outputs totaled **15,916 chars**, replayed across every subsequent step:

1. **Unneeded MCP discovery (`5,091 chars`, 2 wasted turns):** `buildNoodlecupEnvironmentContext()` advertised `noodlecup-devtools` project tools (`graph_overview`, `memory_search`, `db_schema`, …) and `noodlecup-orchestration` / `noodlecup-browser` even on a non-project thread (`projectId: null`), causing Turns #1–2 to inspect `api("mcp__noodlecup_orchestration")` and `api("mcp__noodlecup_devtools")`.
2. **Noisy REST/API responses (`2,432+ chars`, 3 turns):** `http_request` returns raw bounded response bodies with no field projection, encouraging verbose `curl` + `grep` loops for GitHub releases and similar JSON endpoints.
3. **Unstructured OS app lookup & launch-polling (`8–10 turns`, ~130k+ replayed input tokens):** Finding `Metrolist.AppImage` dumped `4,195 chars` across `ls`/`find`; restarting and polling `sleep 2/3/5/6/8` burned 8 separate LLM turns.

### Explicit Non-Goals (Out of Scope)
- **User skills / system prompts:** User-dependent — do not add `--no-skills` or mutate profile skill loading.
- **`codemode` `api()` output formatting:** Lives in external `@earendil-works/pi-coding-agent`, not Noodlecup.
- **Mobile apps:** `apps/mobile` and `apps/noodlecup-mobile` are paused — do not touch.
- **No duplicate `github_latest_release` tool:** `http_request` with `pick` projection covers GitHub releases and every other REST API with zero new tool schema bloat.

---

## 2. Design

### 2.1 Project-Aware Environment Context (`apps/server/src/runtime/session-manager.ts`)
Update `buildNoodlecupEnvironmentContext(params)`:
- Determine `hasProject = Boolean(params.projectName || params.projectId || params.rootPath)`.
- Always list only actually attached `attachedMcpServers` (preserve existing honest behavior).
- When `noodlecup-devtools` is attached:
  - **`hasProject === true`:** Keep the project-scoped tool hints (`graph_overview`, `graph_context`, `memory_search/get/save`, `db_schema`, `db_query_readonly`, `services`, `docker`, `k8s`, `http_request`, `git_pr`, `time_now`, `calendar_*`, `html_preview/html_render`, plus `apps_list` / `app_launch_detached`).
  - **`hasProject === false`:** Omit project-only hints (`graph_overview`, `graph_context`, `memory_search/get/save`, `db_schema`, `db_query_readonly`, `git_pr`) and keep a single terse hint for general host/utility tools (`http_request` with `pick`, `apps_list`, `app_launch_detached`, `time_now`, `calendar_*`, `html_preview/html_render`), explicitly noting they are optional Noodlecup helpers so agents don't burn turns probing namespaces when direct shell tools fit better.
- Keep `noodlecup-browser` hint concise and conditional on `attachedMcpServers.includes("noodlecup-browser")`.

### 2.2 Compact JSON Field Projection on `http_request` (`apps/server/src/runtime/http-request.ts`, `devtools-mcp-server.ts`)
Add pure, reusable helper `pickJsonFields(value: unknown, paths: readonly string[]): unknown` in `http-request.ts`:
- Supports dot paths (`tag_name`, `author.login`, `nested.0.id`) and `[]` array mapping (`assets[].name`, `assets[].browser_download_url`, `assets[].size`).
- Guards against prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- Caps path count (max `20` non-empty paths, each bounded length) and preserves missing keys as omitted (honest `null`/omission, never fabricated).
- Update `SafeHttpRequestInput` & `SafeHttpRequestResult`:
  - Optional `pick?: readonly string[]`.
  - Optional `maxBodyChars` alias on the MCP schema (`200..8000`) mapped to `maxOutputChars` (lower floor only for explicit `maxOutputChars`? Clamp `Math.min(MAX_HTTP_OUTPUT_CHARS, Math.max(200, ...))` when provided; default remains `MAX_HTTP_OUTPUT_CHARS = 8_000`).
  - Flow when `pick` is non-empty:
    1. Parse full `rawText` as JSON **before** truncation (still enforcing a sensible response-size cap? Leave existing `response.text()` behavior or guard against invalid JSON cleanly).
    2. If valid JSON: project via `pickJsonFields(parsed, pick)`, stringify compactly (`JSON.stringify(projected)` — no pretty-printing whitespace), run `redactValues(..., secretValues)`, truncate to `maxOutputChars`, return `picked: true`.
    3. If invalid JSON: fall back to redacted raw body truncated to `maxOutputChars`, return `picked: false`, `pickError: "response body is not valid JSON"`.
- Update `http_request` tool schema in `devtools-mcp-server.ts` with optional `pick: string[]` and `maxBodyChars: integer (200..8000)`. Keep `allowedOrigins`, SSRF checks, redirect validation, and secret-header redaction unchanged.

### 2.3 One-Shot Host App Tools in `noodlecup-devtools` (`apps/server/src/runtime/system-apps.ts`, `devtools-mcp-server.ts`)
Keep both tools strictly inside the existing `noodlecup-devtools` MCP server (no new MCP server, zero eager schema growth on external tools):

1. **`apps_list`** — `{ query?: string, limit?: number (1..100, default 30) }`
   - Pure/injectable scanners so unit tests run hermetically on temp dirs and fake command runners (no host mutation):
     - Linux `.desktop` files under `~/.local/share/applications` and `/usr/share/applications` (parse `Name=`, `Exec=`, `Version=` / `X-AppImage-Version=`, skip `NoDisplay=true` when appropriate or keep simple/documented).
     - `~/Applications` executable `*.AppImage` files (extract version hint from filename if present, else `null` — never fabricate).
     - Optional `flatpak` (`flatpak list --app --columns=application,name,version`) and `snap` (`snap list`) via safe `spawn` with short timeout (`3000 ms`, NO shell interpolation; silently skip if binary missing or exits non-zero).
   - Deduplicate by normalized `(name, path)`, filter case-insensitively by `query` against `name`/`path`/`id`, cap to `limit`.
   - Return compact `{ apps: Array<{ name: string; path: string; version: string | null; source: "appimage" | "desktop" | "flatpak" | "snap"; id?: string }>, total: number, truncated: boolean }`.

2. **`app_launch_detached`** — `{ executable: string, args?: string[], cwd?: string, waitMs?: number (250..10000, default 2000), stripEnvKeys?: string[] }`
   - **Zero shell interpolation:** Uses `spawn(resolvedExe, args, { cwd, env, detached: true, stdio: "ignore" })` + `child.unref()`.
   - Validates:
     - `executable` is a non-empty string with no null bytes; must be an existing file path (after optional leading `~` expansion to `homedir()`). Reject directories and missing paths clearly.
     - `args` (default `[]`): array of strings with no null bytes (max 64 entries).
     - `cwd` (optional): must exist and be a directory if provided.
     - `waitMs`: clamped integer `250..10_000` (default `2_000`).
     - `stripEnvKeys`: optional valid env key names (`/^[A-Za-z_][A-Za-z0-9_]*$/`). Always strips `ELECTRON_RUN_AS_NODE` by default so Electron/AppImage apps launch as GUI apps rather than Node.
   - Waits up to `waitMs`, listening for `error` / `exit` events, then checks liveness via `process.kill(pid, 0)`.
   - Returns compact `{ ok: boolean, pid: number | null, executable: string, stayedAlive: boolean, waitMs: number, exitCode: number | null, signal: string | null, error: string | null }`.
   - Note: Never logs/echoes environment values or secrets.

### 2.4 Documentation / Counts
- Adding `apps_list` and `app_launch_detached` bumps `noodlecup-devtools` from `58` → `60` tools (`95` → `97` built-in total). Check existing tests for any hardcoded tool-count assertions and update them honestly.

---

## 3. Verification Plan
1. Unit tests:
   - `apps/server/src/runtime/session-resume.test.ts`: `buildNoodlecupEnvironmentContext` with `projectId: null` + `noodlecup-devtools` (omits project-only hints, includes compact utility hints) and with project (retains project hints).
   - `apps/server/src/runtime/http-request.test.ts` (new or extend existing `devtools-mcp-server.test.ts`): `pickJsonFields` dot paths, `[]` array mapping, missing keys omitted, prototype-pollution keys ignored, invalid JSON fallback (`picked: false`, `pickError`), secret redaction after projection, `maxBodyChars` clamping.
   - `apps/server/src/runtime/system-apps.test.ts`: `apps_list` parsing `.desktop` + `AppImage` + query filtering + limit + deduplication + missing flatpak/snap resilience; `app_launch_detached` spawning a short-lived vs staying-alive Node script, stripping `ELECTRON_RUN_AS_NODE`, returning `stayedAlive: true` / `stayedAlive: false` + `exitCode`, rejecting missing/invalid executable.
   - `apps/server/src/runtime/devtools-mcp-server.test.ts`: tool registration & dispatch for `http_request` `pick`, `apps_list`, and `app_launch_detached`.
2. Full checks:
   - `pnpm -r build`
   - `pnpm -r typecheck`
   - `pnpm test` (report exact pass/fail counts; flag any unrelated flaky timeout if seen).
