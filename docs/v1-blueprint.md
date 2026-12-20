# Noodlecup — v1.0 Blueprint (Chat UI + 3 Harnesses + Multi-Profile Auth)

> Status: **Active v1.0 blueprint** (ready to build on approval).
> Purpose: Get a real, working, **bb-style multi-harness chat console** running first with **Pi**, **Antigravity (`agy`)**, and **OpenCode**, supporting **multiple independent logins and API keys per provider**.
> Sequence update: The multi-agent switch/handover/orchestration engine in [`docs/m0-blueprint.md`](m0-blueprint.md) moves to **v1.1** — layered cleanly onto the same `packages/domain`, `packages/db`, and `packages/bridges` foundation without rewriting v1.0.

---

## 1. v1.0 Goals (Exact Scope)

1. **BB-style Chat UI (`apps/console`):**
   - Left sidebar: projects/folders, grouped thread list, `+ New Thread`, status dots (`idle` / `running` / `error`), and `Providers & Accounts` settings view.
   - Top bar: active thread title, **Profile Picker** (grouped by harness: Pi / Antigravity / OpenCode, showing account label, plan, and quota badge), **Model Picker** (populated dynamically per profile), working directory path.
   - Main timeline: streaming assistant markdown, collapsible **tool-call cards** (input + output/error), thinking blocks (when emitted), permission prompts (approve/deny or auto mode toggle), stop/cancel button, reconnect-safe live replay.
   - Composer: multi-line prompt input, `Enter` send / `Shift+Enter` newline, model/effort override per thread.
2. **Three Connected Harnesses (`packages/bridges`):**
   - **Pi** (`pi`) — native `--mode rpc` stdio bridge.
   - **Antigravity** (`agy`) — native ACP stdio bridge (`agy acp --stdio --process-per-session`).
   - **OpenCode** (`opencode`) — native ACP stdio bridge (`opencode acp` with `--standalone` / isolated XDG homes).
3. **Multiple Logins & API Keys Per Provider (Independent Instances):**
   - A **Profile** is an isolated running instance with its own credential directory and/or `secretRef` (never a global login you flip).
   - Unlimited profiles per harness: e.g. 2 Google accounts on `agy` (Pro + Ultra), 3 API keys on Pi (work / personal / client), 2 OpenCode logins/keys.
   - Zero secrets stored in SQLite or logs; all API keys live behind `SecretStore` (`secretRef` only in DB).

**Explicitly deferred to v1.1+ (not built in v1.0):**
- Orchestrator-to-worker ticket dispatch, switch file locks, 3-way merge handovers, post-turn diff guard (`docs/m0-blueprint.md` → **v1.1**).
- Electron desktop wrapper (v1.0 runs as local web app `http://localhost:<port>`; wrap in Electron later).
- Forge PR driving, Supabase org board, socket presence/voice, cross-host Teleport (**M3/M4**).

---

## 2. Verified Harness Integration Matrix (Checked Locally)

Environment verified: Node `v26.14.0`, pnpm `12.25.1`, `agy`, `pi`, and `opencode` all installed on PATH.

| Harness | Chat Transport | Multi-Login / Multi-Key Isolation | Login / Key Setup | Models & Quota Discovery |
|---|---|---|---|---|
| **Pi** (`pi`) | `pi --mode rpc` (stdio JSON-RPC) | `--agent-dir <profileDir>` (settings, auth, resources) + `--session-dir <sessionDir>` (per-profile sessions) | API key injected via env (`secretRef` → child env only) or interactive login inside `--agent-dir` | `pi --list-models`; quota: `null` (not exposed by CLI) |
| **Antigravity** (`agy`) | `agy acp --stdio --process-per-session` (ACP JSON-RPC) | `--gemini-dir <profileDir>/gemini` + `--app-data-dir <profileDir>/app-data` | `agy acp --login` (or `agy login --no-browser` URL+code flow) run with that profile's dirs; status via `agy login --status` | `agy models`; quota via `agy usage --json` |
| **OpenCode** (`opencode`) | `opencode acp` (ACP JSON-RPC) or `opencode run --format json --standalone` fallback | Per-profile `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` under `<profileDir>/xdg/*` + `--standalone` (avoids colliding with global background service) | `opencode auth login` run with isolated XDG env (or `secretRef` API key env); list via `opencode auth list` | `opencode models`; stats via `opencode stats` (mapped cleanly or `quota: null`) |

> **Why ACP + one shared ACP client helper?** Both `agy` and `opencode` speak ACP over stdio, so `packages/bridges/src/acp/` implements the ACP JSON-RPC framing **once** and shares it across both bridges. `pi` gets a small dedicated RPC adapter (`packages/bridges/src/pi/`).

> **Note on OpenCode env isolation:** OpenCode's `debug paths` exposes global data/config/cache/state dirs. Phase 2 starts with a quick live verification that setting `XDG_*_HOME` + `--standalone` isolates two OpenCode profiles completely with zero cross-talk.

---

## 3. Architecture & Package Layout (5 Packages — Start Small)

```mermaid
flowchart LR
  UI["apps/console\n(React + Vite + Tailwind)"] <-->|"HTTP + WebSocket"| SRV["apps/server\n(Node TS + SQLite WAL)"]
  SRV --> DB["packages/db\n(Drizzle ORM)"]
  SRV --> SEC["SecretStore\n(keychain / enc file)"]
  SRV --> BR["packages/bridges\n(Pi RPC · ACP: agy, opencode)"]
  BR --> P1["pi --mode rpc"]
  BR --> P2["agy acp --stdio"]
  BR --> P3["opencode acp"]
```

```text
noodlecup/
├── apps/
│   ├── console/          # BB-style Chat UI (React + Vite + Tailwind + streaming markdown)
│   └── server/           # Local HTTP + WebSocket API, process lifecycle, auth login runner
├── packages/
│   ├── domain/           # Shared TS/Zod types, HarnessBridge contract, normalized events
│   ├── db/               # Drizzle SQLite (WAL) schema, migrations, repositories (no SQL outside here)
│   └── bridges/          # shared ACP client + pi, antigravity, opencode, mock bridges
├── docs/
│   ├── v1-blueprint.md   # Active v1.0 plan (this file)
│   └── m0-blueprint.md   # Scheduled v1.1 orchestration/switch engine plan
├── concepts/             # Concept archive
└── research/             # Research archive
```

*Runtime:* Node `v26.14.0` (LTS-style native support), pnpm `12.25.1` workspaces, TypeScript strict, Vitest. No Turborepo needed for 5 packages. No separate `apps/daemon` yet — keep process management inside `apps/server/src/runtime/` as a clean boundary so it extracts cleanly if remote hosts arrive later.

---

## 4. Data Model (`packages/db` — SQLite WAL + Drizzle)

Preserves all v1.1 / enterprise seams from day one (`actorId`, `secretRef`, zero SQL outside `packages/db`, no cross-table joins in domain code).

```text
projects
├── id: text PK
├── actorId: text NOT NULL
├── name: text NOT NULL
├── rootPath: text NOT NULL UNIQUE
├── createdAt: integer NOT NULL
└── updatedAt: integer NOT NULL

profiles (independent harness instances — NO raw secrets)
├── id: text PK
├── actorId: text NOT NULL
├── harnessId: text NOT NULL          # pi | antigravity | opencode
├── name: text NOT NULL               # e.g. "agy-work", "pi-clientA"
├── authMethod: text NOT NULL         # oauth_cli | api_key
├── envVarName: text                  # e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY (for api_key mode)
├── secretRef: text                   # SecretStore key id only (nullable for oauth_cli)
├── credentialDir: text NOT NULL      # ~/.noodlecup/profiles/<profileId>/
├── defaultModel: text
├── defaultEffort: text
├── accountLabel: text                # discovered post-login
├── planLabel: text                   # e.g. Pro, Ultra, Free
├── quotaSnapshotJson: text           # nullable JSON from discoverStatus()
├── status: text NOT NULL             # ready | needs_auth | rate_limited | error
├── createdAt: integer NOT NULL
└── updatedAt: integer NOT NULL

threads
├── id: text PK
├── actorId: text NOT NULL
├── projectId: text NOT NULL REFERENCES projects(id)
├── profileId: text NOT NULL REFERENCES profiles(id)
├── title: text NOT NULL
├── harnessSessionId: text            # external session/conversation id for resume
├── model: text                       # override or copied from profile.defaultModel
├── effort: text
├── permissionMode: text NOT NULL     # prompt | auto (default: prompt)
├── status: text NOT NULL             # idle | running | error
├── lastError: text
├── createdAt: integer NOT NULL
└── updatedAt: integer NOT NULL

thread_events (append-only timeline · enables replay, reload & future v1.1/Teleport seam)
├── id: text PK
├── threadId: text NOT NULL REFERENCES threads(id)
├── seq: integer NOT NULL             # monotonic per thread (UNIQUE(threadId, seq))
├── actorId: text NOT NULL            # "user" | profileId | "system"
├── type: text NOT NULL               # user_message | assistant_delta | assistant_message | thinking | tool_call | tool_result | permission_request | permission_response | error | status
├── payloadJson: text NOT NULL        # normalized event data (never secrets)
└── createdAt: integer NOT NULL
```

### Secret Storage (`apps/server/src/secrets/`)
- Interface: `SecretStore { get(ref), set(ref, value), delete(ref), backend() }`.
- Primary backend: OS keychain (`secret-tool` on Linux, `security` on macOS, DPAPI on Windows) when available.
- Automatic fallback (clearly shown in UI badge): local `AES-256-GCM` encrypted vault file `~/.noodlecup/secrets.enc` (mode `0600`) with a per-host key file (`0600`) so headless setups still never put plaintext API keys in SQLite.

---

## 5. `HarnessBridge` Contract (`packages/domain`)

Designed so **v1.1 orchestration** (`nativeSubagentsDisabled`, MCP switch tools, worktree mode) drops in cleanly later as optional fields without breaking v1.0 bridges.

```ts
export type HarnessId = "pi" | "antigravity" | "opencode";

export interface AuthMethodSpec {
  id: string;                         // "api_key" | "oauth_cli"
  label: string;
  kind: "api_key" | "oauth_cli";
  envVarOptions?: string[];           // e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY
  supportsNoBrowser?: boolean;        // e.g. agy login --no-browser
}

export interface ProfileDiscovery {
  authenticated: boolean;
  accountLabel?: string;
  planLabel?: string;
  models: Array<{ id: string; label: string }>;
  quota: { usedPct: number; resetsAt?: string; summary?: string } | null;
}

export interface SessionLaunchOptions {
  profile: ProfileRecord;
  resolvedSecrets: Record<string, string>; // injected into child env only
  cwd: string;
  model?: string;
  effort?: string;
  resumeSessionId?: string;
  permissionMode: "prompt" | "auto";
  // v1.1 seams (optional, unused in v1.0):
  mcpConfigPath?: string;
  nativeSubagentsDisabled?: boolean;
}

export interface HarnessSession {
  readonly sessionId: string | null;
  sendMessage(text: string): Promise<void>;
  respondPermission(requestId: string, decision: "allow" | "deny"): Promise<void>;
  cancel(): Promise<void>;
  close(): Promise<void>;
  onEvent(listener: (event: NormalizedEvent) => void): () => void;
}

export interface HarnessBridge {
  readonly harnessId: HarnessId;
  readonly displayName: string;
  authMethods(): AuthMethodSpec[];
  startLogin(profile: ProfileRecord, opts?: { noBrowser?: boolean }): LoginFlowHandle;
  discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery>;
  openSession(opts: SessionLaunchOptions): Promise<HarnessSession>;
}
```

---

## 6. HTTP + WebSocket API (`apps/server`)

### REST (JSON, Zod-validated)
- `GET /api/harnesses` — list Pi, Antigravity, OpenCode + their `authMethods()`.
- `GET /api/projects` / `POST /api/projects` / `DELETE /api/projects/:id`
- `GET /api/profiles` / `POST /api/profiles` / `PATCH /api/profiles/:id` / `DELETE /api/profiles/:id`
- `POST /api/profiles/:id/secret` — store/replace API key in `SecretStore` (returns `{ ok: true }`, never echoes secret).
- `POST /api/profiles/:id/login` — launches isolated OAuth login flow, streams URL/code prompts over WS.
- `POST /api/profiles/:id/discover` — refreshes auth status, account, plan, models, quota.
- `GET /api/threads?projectId=...` / `POST /api/threads` / `GET /api/threads/:id` / `DELETE /api/threads/:id`
- `POST /api/threads/:id/messages` — sends user turn (spawns/resumes harness session lazily).
- `POST /api/threads/:id/cancel` — interrupts active turn cleanly.
- `POST /api/threads/:id/permissions/:reqId` — responds `allow` / `deny`.

### WebSocket (`/ws`)
- Client subscribes to `{ type: "subscribe", threadId, afterSeq }`.
- Server replays missed `thread_events` from SQLite (`seq > afterSeq`), then streams live deltas (`assistant_delta`, `tool_call`, `tool_result`, `permission_request`, `status`, `error`).
- Separate channel `{ type: "login_subscribe", loginId }` streams interactive CLI login output and accepts pasted auth codes for `--no-browser` flows.

---

## 7. BB-Style Chat UI Design (`apps/console`)

Clean, fast, dark-first desktop-web layout modeled on `bb`:
- **Sidebar (260px, collapsible):**
  - Brand header (`Noodlecup`) + `+ New Thread` button.
  - Project sections with quick folder switcher (`Add Project`).
  - Thread rows showing title, tiny harness/profile pill, and live status indicator (spinner when running, dot on error).
  - Bottom nav button: `Providers & Accounts`.
- **Main Chat View:**
  - **Header bar:** editable thread title · **Profile picker** (grouped by Pi / Antigravity / OpenCode, showing `accountLabel`, `planLabel`, quota badge, status dot) · **Model picker** · permission mode toggle (`Ask` / `Auto`) · cwd chip.
  - **Timeline:**
    - User messages (clean subtle bubble).
    - Assistant messages (streaming markdown + syntax-highlighted code blocks + copy button).
    - Collapsible thinking blocks (dimmed).
    - Collapsible tool-call cards (tool name, args preview, live status, expandable output/error).
    - Inline permission card (`Allow` / `Deny`) when `permissionMode = "prompt"`.
  - **Composer:** auto-growing textarea, `Send` / `Stop` button, connection indicator.
- **Providers & Accounts View (multi-login / multi-API-key manager):**
  - Three harness cards (`Pi`, `Antigravity`, `OpenCode`) showing configured profile count.
  - `+ Add Account / Key` wizard:
    1. Pick harness (`Pi` / `Antigravity` / `OpenCode`).
    2. Choose auth method (`OAuth Sign-in` or `API Key`).
    3. Name the instance (e.g. `agy-personal`, `pi-work`).
    4. Enter API key (stored in `SecretStore`) OR run isolated interactive sign-in right inside the dialog (supports pasted auth code for headless/no-browser login!).
    5. Run `Test & Discover` → shows authenticated status, account, plan, available models, and quota.
  - Per-profile actions: `Refresh`, `Re-auth`, `Set default model`, `Delete`.

---

## 8. Phased v1.0 Execution Plan

### Phase 0 — Repo Setup & Monorepo Scaffold
- `git init`, `.gitignore` (ignore `.noodlecup/`, `node_modules/`, `dist/`, `.env*`, `*.db*`), baseline commit of `docs/`, `concepts/`, `research/`.
- Add superseded/reordered banners on `research/plan.md` and `concepts/multi-agent-orchestration.md`.
- Initialize pnpm workspace (`pnpm-workspace.yaml`, root `tsconfig.base.json`, `package.json` with Vitest + lint/typecheck scripts).
- **Exit check:** `git status` clean; `pnpm -r typecheck` runs cleanly across empty/stub packages.

### Phase 1 — `packages/domain` + `packages/db` + `SecretStore`
- Define Zod schemas, `HarnessBridge` contract, `NormalizedEvent` union.
- Implement Drizzle SQLite WAL schema (`projects`, `profiles`, `threads`, `thread_events`), migrations, repositories.
- Implement `SecretStore` (OS keychain + encrypted local fallback, zero secrets in DB).
- **Exit check:** unit tests pass for CRUD, monotonic `thread_events.seq`, `afterSeq` replay query, and `SecretStore` round-trip with zero plaintext leak in SQLite.

### Phase 2 — `packages/bridges` (Pi + Antigravity + OpenCode + Mock)
- Build shared stdio **ACP JSON-RPC client** (`packages/bridges/src/acp/`).
- Build **`antigravity` bridge** (`agy acp --stdio --process-per-session`, `--gemini-dir`, `--app-data-dir`, `agy login`, `agy models`, `agy usage --json`).
- Build **`opencode` bridge** (`opencode acp`, isolated `XDG_*_HOME` + `--standalone`, `opencode auth`, `opencode models`). *Verify two isolated OpenCode profiles do not share credentials!*
- Build **`pi` bridge** (`pi --mode rpc`, `--agent-dir`, `--session-dir`, env API key injection, `pi --list-models`).
- Build **`mock` bridge** for fast UI/server tests without burning quota.
- **Exit check:** smoke test passes for each bridge (`discover` + single streaming prompt + cancel) and confirms two profiles of the same harness stay isolated.

### Phase 3 — `apps/server` (HTTP + WS + Process Manager + Login Runner)
- Fastify (or Hono) HTTP server + `ws` WebSocket streaming with `afterSeq` replay.
- Lazy session manager: spawn/resume per active thread, clean shutdown on idle/cancel/SIGTERM.
- Interactive login runner for OAuth CLI flows (`pty`/stdio streaming URL + auth code relay).
- Coalesced delta persistence: stream chunks immediately over WS, persist cleanly so reload never loses a message.
- **Exit check:** API + WS integration tests pass using `mock` bridge + live smoke test hits Pi, `agy`, and OpenCode.

### Phase 4 — `apps/console` (BB-Style Chat UI + Profile Manager)
- React + Vite + Tailwind + markdown/code-highlighting + collapsible tool cards.
- Sidebar (projects, threads, status), header (profile/model pickers), timeline, composer, permission cards.
- `Providers & Accounts` page with `+ Add Account / Key` wizard (multi-login + API key + in-app login flow + quota badge).
- **Exit check:** End-to-end manual run in browser:
  - Create 2 profiles for the same harness (verify independent state).
  - Start 3 threads (one Pi, one Antigravity, one OpenCode), stream responses + tool calls, cancel mid-turn, refresh browser and confirm full history replays from SQLite.
  - Add/verify an API-key profile and confirm no key appears in SQLite or server logs.

---

## 9. Path From v1.0 → v1.1 (Zero Throwaway Work)
Once v1.0 runs cleanly every day:
- Add `tickets`, `ticket_steps`, `file_locks`, `handovers` to `packages/db`.
- Layer the `docs/m0-blueprint.md` switch gate (`pi --no-builtin-tools` + MCP), post-turn diff guard, `git hash-object -w` + `git merge-file` handover engine, and lease watchdog directly onto `apps/server` and `packages/bridges`.
- Add Electron shell whenever a native desktop window is wanted.
