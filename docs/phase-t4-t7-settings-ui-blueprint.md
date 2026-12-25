# Phase T4–T7 Frontend — Settings UI for Connections, Services, Automations, Secrets & MCP Gateway Blueprint

**Status:** Approved for parallel worktree execution (**Track B — Frontend UI**)
**Target agent:** `pi` / `nvidia/qwen/qwen4-35b-a3b` (`thinking: "high"`)
**Scope (strict, zero overlap with Track A):** `apps/console/src/**` ONLY.
**Do NOT modify:** `packages/**`, `apps/server/**`, `apps/cli/**`, `apps/desktop/**`, `apps/web/**`, `apps/extension/**`, or held branches (`mobile`, `e4d1c47`).

---

## 1. Mandatory Repo Rules
1. **Strict 3-tone OKLCH zinc (`950/900/850` + soft white)** — **ZERO hardcoded hex colors** anywhere in `apps/console/src/**`. Use CSS tokens (`--foreground`, `--muted-foreground`, `--subtle-foreground`, `--border-hairline`, `--surface-raised`, `--surface-recessed`, `--state-hover`, `--state-active`, `--primary`, `--destructive`, `--warning`, `--success`).
2. **ZERO native `<select>` elements** — always reuse `apps/console/src/components/ui/select.tsx`.
3. **Reuse existing UI primitives & helpers** — `Card`, `Button`, `Badge`, `Input`, `Alert`, `Dialog`, `CopyButton`, `Popover`, monochrome `lucide-react` icons only.
4. **No duplication & pure helpers** — put React-free logic in `apps/console/src/lib/*.ts` with colocated `*.test.ts`.
5. **Honest states & graceful degradation** — never fabricate data, token values, latencies, or connected statuses. When a Track A backend endpoint returns `404`/`501`, display a calm honest notice (*"Not available on this server yet"*). Never render or store raw secret values in state/localStorage beyond the active write-only input field (clear immediately after submit).
6. **Self-contained types (for isolated worktree compilation):** define the exact mirrored request/response TypeScript interfaces in `apps/console/src/lib/connectionsTypes.ts` so Track B compiles cleanly against the current `packages/domain` without needing Track A's uncommitted edits.
7. **Leave clean commit on your worktree branch** (do NOT push or merge into `main`).

---

## 2. Exact Shared API Contract (Mirrors Track A Backend Byte-for-Byte)

Create `apps/console/src/lib/connectionsTypes.ts` defining:
- `McpServerExtendedFields`: `headerNames: string[]`, `oauthClientId: string | null`, `oauthScopes: string[]`, `oauthAuthUrl: string | null`, `oauthTokenUrl: string | null`, `oauthConnected: boolean`, `allowedTools: string[] | null`, `deniedTools: string[]`
- `McpPresetRecord`: `{ id, name, description, category, transport: "stdio"|"http", command: string|null, args: string[], url: string|null, envNames: string[], headerNames: string[], docsUrl: string|null }`
- `McpImportCandidate`: `{ source: "claude"|"codex"|"gemini"|"opencode", name, transport: "stdio"|"http", command: string|null, args: string[], url: string|null, envNames: string[], headerNames: string[], alreadyExists: boolean }`
- `McpExposeStatus`: `{ enabled: boolean, url: string, toolCount: number, tokenConfigured: boolean }`
- `SecretRequestRecord`: `{ id, actorId, threadId: string|null, label, reason, envName: string|null, targetScope: "mcp_env"|"mcp_header"|"global"|"database"|"project", targetId: string|null, status: "pending"|"fulfilled"|"cancelled", createdAt: number, resolvedAt: number|null }`
- `SshHostRecord`, `SshConfigAlias`, `SshTestResult`
- `TailscaleStatus`
- `DbConnectionEngine` (`"sqlite"|"postgres"|"mysql"`), `DbConnectionRecord`, `DbTestResult`
- `ServiceInstanceRecord`
- `ScheduledTaskRecord`

Add typed methods to `apps/console/src/api.ts` (use `optionalReq` for GET lists so `404`/`501` degrade cleanly to `null`):
- **MCP:** `listMcpPresets()`, `previewMcpImport()`, `applyMcpImport(candidates)`, `getMcpExposeStatus()`, `rotateMcpExposeToken()`, `updateMcpOauthStatus(id, body)`, `disconnectMcpOauth(id)`
- **Secrets:** `listSecretRequests(status?)`, `fulfillSecretRequest(id, value)`, `cancelSecretRequest(id)`
- **SSH:** `listSshHosts()`, `createSshHost(input)`, `patchSshHost(id, input)`, `deleteSshHost(id)`, `listSshConfigAliases()`, `testSshHost(id)`
- **Tailscale:** `getTailscaleStatus()`, `enableTailscaleServe(port?)`, `disableTailscaleServe()`
- **Databases:** `listDbConnections()`, `createDbConnection(input)`, `patchDbConnection(id, input)`, `deleteDbConnection(id)`, `testDbConnection(id)`
- **Services:** `listServices()`, `createService(input)`, `deleteService(id)`, `startService(id)`, `stopService(id)`, `restartService(id)`, `getServiceLogs(id, lines?)`
- **Schedules:** `listSchedules()`, `createSchedule(input)`, `patchSchedule(id, input)`, `deleteSchedule(id)`, `runScheduleNow(id)`

---

## 3. Pure Helpers & Colocated Tests (`apps/console/src/lib/`)

1. **`apps/console/src/lib/mcpPresets.ts` + `mcpPresets.test.ts`:**
   - `parseKeyValueRows(rows)` — trims keys, skips blank keys, never logs values.
   - `toggleToolFilter(allowed: string[] | null, denied: string[], toolName: string, enabled: boolean, allTools: string[])` — pure allowlist/denylist update.
   - `filterImportableCandidates(candidates, selectedKeys)` — deduplicates & excludes `alreadyExists` unless explicitly checked.
   - `formatMcpExposeUrl(status)` — clean display helper.
2. **`apps/console/src/lib/cronLabel.ts` + `cronLabel.test.ts`:**
   - `validateCronExpression(expr)` — validates 5-field cron syntax (`minute hour dom month dow`) with helpful error message.
   - `describeSchedule(cronExpression, runAt)` — concise human-readable label (e.g., `"Every 5 minutes"`, `"Daily at 09:00"`, `"One-time: ..."`).

---

## 4. Settings Navigation & New Sections (`apps/console/src/components/settings/`)

Update `sections.ts`, `SettingsView.tsx`, and `index.ts` (keep data-driven `SETTINGS_SECTIONS` array — zero `if/else` nav sprawl). Place logically:
- `general`, `profile`, `providers`, `tools`, **`secrets`**, **`connections`**, **`services`**, **`automations`**, `memory`, `appearance`, `keyboard`, `updates`, `help`.

### 4.1 `ConnectionsSection.tsx` (`Settings → Connections`)
- **SSH Hosts card:**
  - List saved hosts with label, `user@hostname:port`, alias, remote runtime dir, enabled badge.
  - Add/Edit form (`Dialog` or inline `Card`): label, alias, hostname, user, port, remote runtime dir, identity note (**explicitly NO private key input** — note: *"Uses your system ~/.ssh/config and ssh-agent; private keys never leave your machine."*).
  - **"Import from ~/.ssh/config"** button opening a `Dialog` listing `GET /api/connections/ssh/config-aliases` with checkboxes.
  - **"Test"** button calling `POST /api/connections/ssh/:id/test` → displays latency (`ms`), hostname, or honest error.
  - Delete button.
- **Tailscale card:**
  - Shows honest status badges: `Installed` / `Not installed`, `Logged in` / `Signed out`, self MagicDNS name + IPs.
  - Online/offline peers list (name, DNS name, OS, status dot using CSS tokens `--success` / `--subtle-foreground`).
  - Opt-in **Enable / Disable `tailscale serve`** button with explicit confirmation warning that enabling exposes Noodlecup over HTTPS to devices on your **private tailnet** (never public internet).
  - Refresh status button.

### 4.2 `ServicesSection.tsx` (`Settings → Databases & Services`)
- **Read-Only Databases card:**
  - List saved connections showing label, engine badge (`SQLite`, `Postgres`, `MySQL`), `Read-only` badge, host/file path, `Secret stored` indicator (never the value!).
  - Add/Edit form using `Select` (`sqlite` / `postgres` / `mysql`): SQLite takes `filePath`; Postgres/MySQL take `host`, `port`, `databaseName`, `sslMode`, and write-only `secretValue` (DSN or password).
  - **"Test"** button showing connected table count, honest `driver_not_installed` message (no fake success!), or error.
  - Delete button.
- **Managed Local Services card:**
  - List services with status badge (`running` / `stopped` / `errored`), PID, port, command summary.
  - Add service form (name, command, args, cwd, port, auto-restart toggle).
  - Start / Stop / Restart / Delete actions.
  - Expandable **Logs** drawer showing tail output from `GET /api/services/:id/logs` with Refresh button.

### 4.3 `AutomationsSection.tsx` (`Settings → Automations`)
- List scheduled tasks with name, schedule label (`describeSchedule`), enabled toggle, last run status/time/error, next run time.
- Add/Edit form: name, mode (`Select`: `Recurring (cron)` vs `One-time`), cron input (with live `validateCronExpression` feedback) or datetime input, prompt textarea, optional project/thread id.
- **"Run now"**, Enable/Disable toggle, and Delete controls.

### 4.4 `SecretsSection.tsx` (`Settings → Secrets`)
- **Pending Agent Secret Requests card:**
  - Calls `GET /api/secrets/requests?status=pending`.
  - Each pending request shows label, reason, optional env name, scope badge, **write-only password `<Input type="password">`**, **"Save to SecretStore"** button (clears input immediately after submit!), and **"Cancel"** button.
  - Empty state: calm card explaining that agents requesting missing keys mid-turn appear here (values never enter chat or SQLite).
- Quick reference card noting that provider keys live in **Providers** and MCP env/header secrets live in **Tools**.

### 4.5 Upgrade `ToolsSection.tsx` (`Settings → Tools`)
Keep all existing functionality intact and add cleanly:
- **HTTP Headers** rows (write-only secret values, displays key names only) on custom HTTP servers.
- **OAuth metadata** fields (optional expandable block on HTTP servers: `oauthClientId`, `oauthAuthUrl`, `oauthTokenUrl`, `oauthScopes`, write-only `oauthClientSecret`, connected badge + `Disconnect OAuth` button).
- **Per-tool Allow / Deny toggles** inside each server's expanded tools list (uses `toggleToolFilter` + `PATCH /api/mcp/servers/:id`).
- **"Browse Presets"** button opening a `Dialog` listing `GET /api/mcp/presets` — clicking a preset prefills the Add Server form cleanly.
- **"Import from Host"** button opening a `Dialog` calling `POST /api/mcp/import-preview` with explicit security banner (*"Only server names, commands, URLs, and env/header key names are imported — never raw secrets or auth tokens."*), checkboxes, and **Import selected** action.
- **Expose Noodlecup `/mcp` card** at the top or bottom of `ToolsSection.tsx`: shows honest `enabled`/`disabled` badge, endpoint URL, tool count, `tokenConfigured` badge, and **Rotate Bearer Token** button that shows the returned one-time token in a dismissible box with `CopyButton` (never persisted!).

---

## 5. Verification Criteria (Mandatory Before Finishing)
1. `pnpm --filter @noodlecup/console typecheck` → exits `0`
2. `pnpm --filter @noodlecup/console build` → exits `0`
3. `pnpm vitest run apps/console` → ALL test files green (including new `mcpPresets.test.ts` and `cronLabel.test.ts`)
4. Hex check: `git diff -- 'apps/console/src/*' | grep -nE '^\+.*#[0-9a-fA-F]{3,8}\b'` and check all new files → **0 matches**
5. `<select>` check: `grep -rn '<select\b' apps/console/src/` → **0 HTML `<select>` elements**
6. Zero edits outside `apps/console/src/**`!
7. Clean commit on your worktree branch (`git status -s` empty). Do NOT push or merge to `main`.
