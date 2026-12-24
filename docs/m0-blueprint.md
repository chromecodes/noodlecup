# Noodlecup — M0 Architectural Blueprint & Resolved Decisions

> Status: **Scheduled as v1.1** (reordered per user direction — [`docs/v1-blueprint.md`](v1-blueprint.md) is now the active **v1.0** starting blueprint covering the bb-style Chat UI + Pi/Antigravity/OpenCode + multi-login/API-key profiles). This file governs the orchestration/switch/handover engine layered directly on top of v1.0.
> Supersedes the conflicting sections of `research/plan.md`, `concepts/multi-agent-orchestration.md`, and draft open items in `concepts/agent-configuration.md` and `concepts/risks-and-open-questions.md`.
> Builds on `concepts/decision-brief.md` (all 119 grill-me questions resolved).

---

## 1. Selected Decisions (Resolving All 8 Review Flags)

Each flag below locks one concrete option so M0 has zero ambiguity.

| # | Flag | Selected Option | Why This Over Alternatives |
|---|---|---|---|
| 1 | **Teleport moat drift** | **Defer Teleport to M4+.** Reframe primary moat as *multi-harness orchestration + switch-mediated shared-workspace concurrency + mechanical failure-routing loops + forge/Supabase-native org coordination*. Keep an append-only `ticket_steps` seam. | Competing with Cloudroom on cloud-sandbox Teleport before solo orchestration works splits focus and clashes with local-only logs. Cutting the append-only seam closes Teleport forever. `ticket_steps` costs almost nothing and preserves audit/resume/future replay. |
| 2 | **Switch lock enforcement** | **Hybrid two-layer enforcement:** (a) active gate via MCP lock/edit tools + harness pre-tool hook where supported; (b) mandatory passive post-turn diff guard comparing file hashes against turn baseline, quarantining uncoordinated edits into a handover and restoring the locked file. | Prompt-only advisory locking *will* be bypassed when context fills up. OS-level FUSE/chroot sandboxing per agent is heavy and brittle across OSes. Hybrid stops conflicts proactively where hooks exist and guarantees zero silent clobbering across *every* CLI harness. |
| 3 | **Internal harness sub-agents** | **Mode-scoped policy:** disable native sub-agents in the default shared workspace (**Option C**); allow black-box native sub-agents inside promoted isolated worktrees (**Option A**). Never bridge private swarm internals (**Option B**). | Black-box sub-agents in a shared checkout create untraceable concurrent writers outside the lock table. Bridging internal protocols couples Noodlecup to unstable harness APIs. Mode-scoping gives one lock identity per ticket by default and full harness power on isolated branches. |
| 4 | **Crash-recovery durability (Theme 5 vs. 7)** | **Four-table Drizzle split with explicit durability & sync tiers:** `tickets` (permanent, M3-synced), `ticket_steps` (permanent append-only, M3-synced), `file_locks` (crash-durable, local-only, deleted on release), `handovers` (crash-durable while pending, local-only, prunable after resolution). | A single ticket row causes lock-write contention and mixes transient leases with task records. A full event-sourced store violates Themes 5/6 and balloons disk. Four small tables give zero-private-state crash recovery (Theme 7) *and* clean org replication (Theme 5). |
| 5 | **3-way merge base snapshot** | **Git content-addressed object store:** `git hash-object -w` to capture reader's base blob, pinned by `refs/noodlecup/handovers/<id>` while pending (deleted on resolve), merged via `git merge-file`. | 2-way diffs risk silently clobbering edits. Custom blob directories duplicate git poorly. Git objects deduplicate automatically, run in milliseconds, handle line endings/binaries, and pinned refs protect in-flight snapshots from `git gc`. *(Doc/research tickets without git skip snapshots/branches.)* |
| 6 | **Bridge, auth & quota contract** | **Minimal 4-method `HarnessBridge` interface** in `packages/domain` (`authDescriptor`, `discoverStatus`, `buildLaunchSpec`, `createSession`) with nullable quota probes and strict `secretRef` indirection. **Ship M0 with 1 real bridge + 1 deterministic mock bridge.** | Building 4 adapters up front guarantees 4 rewrites when the orchestration loop settles. Pure ACP-only misses native hooks and usage probes (`agy usage --json`). One real bridge (plus mock for concurrency tests) proves the contract before expanding. |
| 7 | **Stale docs, repo & tuning knobs** | **Keep old docs as history with superseded banners** pointing here; run `git init` before scaffolding; adopt `agent-fleet` core fields for `tickets`; put all knobs in config (not hardcoded). | Deleting history loses rationale; leaving old docs unmarked misleads future agents into implementing worktree-per-agent. Config-driven knobs keep defaults explicit and tunable from real M0 telemetry. |
| 8 | **M3 Supabase / socket security** | **Require Supabase RLS + Supabase Auth** (invite-only / OAuth / magic link inside the org's own project) **or short-lived socket-minted JWTs** mapped to `actorId`. Zero permissive `anon` write policies; all org credentials stored via `secretRef` in OS keychain. | Raw URL + anon key + static shared ID allows anyone with the URL to wipe the coordination board or spoof any `actorId`. Using the org's own Supabase Auth + RLS adds zero Noodlecup-hosted infrastructure. |

### Initial Config Defaults (Tunables, Never Hardcoded)

| Knob | Default | Rationale |
|---|---|---|
| `lease.heartbeatIntervalMs` | `15_000` (15s) | Fast detection without hammering SQLite |
| `lease.missedBeatsLimit` | `2` (30s TTL) | Matches Theme 7 rule (`interval × 2 missed beats`); auto-renewed on active tool/stream output |
| `verification.maxAttempts` | `3` | Prevents runaway fix→retest token burn before human escalation |
| `worktree.promoteOnFileHandovers` | `3` (M1) | Escalate hot single-file contention after 3 observed handovers |
| `worktree.promoteOnTouchedFiles` | `8` (M1) | Escalate large multi-file features once file set exceeds 8 |
| `handover.pruneAfterDays` | `7` | Keep recently resolved handovers for debugging; tickets & steps never pruned |

---

## 2. Core Data Model (`packages/db` — SQLite WAL + Drizzle)

Rule (Theme 10 & Theme 9 seam discipline): **no SQL outside `packages/db`, no cross-table joins in domain code, `actorId` on every durable entity, credentials referenced only by `secretRef`.**

```
tickets (permanent · M3-replicated)
├── id: text PK
├── projectId: text NOT NULL
├── actorId: text NOT NULL            # owner / creator seam (local default actor in M0)
├── task: text NOT NULL               # short goal (adapted from agent-fleet)
├── type: text NOT NULL               # bug | feature | refactor | research | ops | docs
├── size: text                        # S | M | L | XL
├── effort: text                      # low | medium | high
├── etaMinutes: integer
├── status: text NOT NULL             # open | in_progress | verifying | blocked | done | failed
├── outcome: text                     # done | partial | blocked | failed | null
├── criteriaJson: text NOT NULL       # JSON array of verifiable criteria
├── scope: text                       # target files/area
├── blockers: text
├── workspaceMode: text NOT NULL      # shared | worktree (default: shared)
├── branchName: text                  # null for non-code tickets
├── attemptCount: integer NOT NULL DEFAULT 0
├── leaseHolderId: text               # profileId holding ticket execution
├── leaseExpiresAt: integer           # unix ms
├── leftovers: text
├── followups: text
├── createdAt: integer NOT NULL
└── updatedAt: integer NOT NULL

ticket_steps (permanent · append-only · M3-replicated)
├── id: text PK
├── ticketId: text NOT NULL REFERENCES tickets(id)
├── seq: integer NOT NULL             # monotonic per ticket (UNIQUE(ticketId, seq))
├── actorId: text NOT NULL            # agent profileId, orchestrator, or user
├── kind: text NOT NULL               # plan | dispatch | edit | handover | verify_pass | verify_fail | lease_timeout | escalate | close | note
├── summary: text NOT NULL
├── payloadJson: text                 # structured details (never secrets)
├── artifactRef: text                 # optional local path or git ref
└── createdAt: integer NOT NULL

file_locks (crash-durable · local-only · deleted on release/expiry)
├── filePath: text PK                 # normalized repo-relative path
├── ticketId: text NOT NULL REFERENCES tickets(id)
├── holderProfileId: text NOT NULL
├── baseBlobHash: text                # git object SHA at lock acquisition
├── leaseExpiresAt: integer NOT NULL  # unix ms
└── acquiredAt: integer NOT NULL

handovers (crash-durable while pending · local-only · prunable once resolved)
├── id: text PK
├── ticketId: text NOT NULL REFERENCES tickets(id)
├── fromProfileId: text NOT NULL      # contender who produced temp copy
├── filePath: text NOT NULL
├── baseBlobHash: text NOT NULL       # pinned via refs/noodlecup/handovers/<id>
├── tempCopyPath: text NOT NULL       # local managed temp file path
├── source: text NOT NULL             # gate | post_turn_guard
├── status: text NOT NULL             # pending | applying | merged | conflict | rejected
├── conflictPath: text                # populated on genuine 3-way conflict
├── createdAt: integer NOT NULL
└── resolvedAt: integer

profiles (permanent · local-only · auth metadata, NO secrets)
├── id: text PK
├── harnessId: text NOT NULL          # pi | antigravity | opencode | mock
├── name: text NOT NULL
├── role: text NOT NULL               # orchestrator | worker | bug-catcher | tester | planner
├── authMethod: text NOT NULL
├── secretRef: text                   # OS keychain key name only
├── credentialDir: text               # per-instance home dir (isolated logins)
├── defaultModel: text
├── accountLabel: text
├── planLabel: text
├── quotaSnapshotJson: text           # nullable; refreshed by discoverStatus()
└── status: text NOT NULL             # ready | needs_auth | rate_limited | offline
```

---

## 3. Switch, Handover & Lease Architecture

```mermaid
flowchart TD
  A["Agent attempts edit on path P"] --> B{"Locked in file_locks?"}
  B -- "No (or owned by same ticket)" --> C["Acquire/refresh row lock + baseBlobHash"]
  C --> D["Edit directly in shared workspace"]
  D --> E["Turn ends / heartbeat updates lease"]
  B -- "Yes (owned by other ticket)" --> F["Active gate denies direct write"]
  F --> G["Write to temp copy + insert handovers(pending)"]
  G --> H["Primary ticket releases lock"]
  H --> I["Free agent/orchestrator runs git merge-file"]
  I -- "Clean merge" --> J["Apply result, mark merged, delete ref"]
  I -- "Conflict" --> K["Mark conflict, surface to human/orchestrator"]
```

### Mandatory Passive Post-Turn Diff Guard
At the start of every agent turn:
1. Record repo-relative hashes for dirty/tracked files (`baseline`).
At the end of every agent turn:
2. Diff working tree against `baseline`.
3. For every modified file `P`:
   - If `P` is locked by **another** ticket → copy agent's version to a temp file, restore `P` to `baseline`, insert `handovers` with `source = "post_turn_guard"`, and append a `handover` step to `ticket_steps`.
   - If `P` was unlocked → record ownership under this ticket (or release immediately if turn finished cleanly).

### Lease Expiry (Single Mechanism for Crash & Takeover)
- A background timer checks `file_locks` and `tickets` every `heartbeatIntervalMs` (15s).
- On `now > leaseExpiresAt`:
  - **Force-release** expired `file_locks` row.
  - Append `lease_timeout` to `ticket_steps`.
  - Mark ticket `blocked` (or flag for orchestrator review). **Never silently reassign** a half-edited file.

---

## 4. Minimal Provider Bridge Contract (`packages/domain`)

```ts
export interface AuthDescriptor {
  harnessId: string;
  methods: Array<{
    id: string;
    label: string;
    kind: "api_key" | "oauth_cli" | "none";
    envVar?: string;
    usesCredentialDir: boolean;
  }>;
}

export interface ProfileStatus {
  authenticated: boolean;
  accountLabel?: string;
  planLabel?: string;
  quota: {
    usedPct: number;
    resetsAt?: string;
    raw?: unknown;
  } | null; // graceful null when harness has no usage probe
}

export interface LaunchSpec {
  cmd: string;
  args: string[];
  env: Record<string, string>; // resolved from secretRef at launch only
  cwd: string;
  nativeSubagentsDisabled: boolean; // Option C enforced in shared workspace
}

export interface NormalizedEvent {
  type: "text" | "tool_use" | "file_read" | "file_edit" | "turn_end" | "error";
  timestamp: number;
  data: Record<string, unknown>;
}

export interface HarnessBridge {
  authDescriptor(): AuthDescriptor;
  discoverStatus(profile: ProfileRecord): Promise<ProfileStatus>;
  buildLaunchSpec(
    profile: ProfileRecord,
    workspace: { rootPath: string; mode: "shared" | "worktree"; mcpConfigPath?: string }
  ): Promise<LaunchSpec>;
  createSession(spec: LaunchSpec): HarnessSession;
}
```

---

## 5. Package Layout (Start Small — 6 Packages)

```text
noodlecup/
├── apps/
│   ├── daemon/       # workspace manager, MCP switch gate, diff guard, git merge-file, lease loop
│   ├── server/       # orchestrator loop, ticket lifecycle, local HTTP + WebSocket API
│   └── cli/          # `noodlecup` CLI (init, profile, task, status, logs) for M0 end-to-end driving
├── packages/
│   ├── domain/       # schemas, HarnessBridge interface, state machines, config defaults
│   ├── db/           # Drizzle SQLite (WAL) schema, migrations, repositories (no SQL outside here)
│   └── bridges/      # pi (M0 first real) + antigravity (M0.5/M1) + opencode (M1) + mock
├── docs/
│   └── m0-blueprint.md
├── concepts/         # preserved concept archive
└── research/         # preserved research archive
```

*Runtime:* Node LTS, TypeScript strict, pnpm workspaces (skip Turborepo until >10 packages). Electron & React console start after the M0 CLI/daemon vertical slice passes all acceptance tests (or as M0.5 thin read/dispatch UI).

---

## 6. Phased M0 Execution Plan

### Phase 0 — Repo Hygiene & Doc Alignment
- Initialize git (`git init`) and commit existing `research/`, `concepts/`, and `docs/m0-blueprint.md` as baseline.
- Add concise "Superseded by `docs/m0-blueprint.md`" banners to `research/plan.md` and `concepts/multi-agent-orchestration.md` (preserving original text).
- **Exit check:** `git status` clean on baseline commit; single source of truth documented.

### Phase 1 — Monorepo Scaffold + `packages/domain` + `packages/db`
- Set up pnpm workspace, TypeScript strict config, Vitest test runner, lint/typecheck scripts.
- Implement `packages/domain` (schemas, config loader, `HarnessBridge` types, state transitions).
- Implement `packages/db` (SQLite WAL + Drizzle schema for the 5 tables, migrations, repository API, `actorId`/`secretRef` invariants).
- **Exit check:** unit tests pass for schema creation, atomic lock acquire/conflict, ticket step monotonic `seq`, and lease expiry queries.

### Phase 2 — `apps/daemon` Concurrency Core (Tested with Mock Bridge)
- Managed workspace setup (repo check, single workspace + shared dep-cache stub, temp dir under `.noodlecup/tmp/`).
- Switch engine: acquire/release/check row locks with `git hash-object -w` base snapshot and pinned handover refs.
- Handover engine: `git merge-file` 3-way merge, clean apply vs. conflict surfacing, ref cleanup.
- Post-turn diff guard: baseline hash capture, violation quarantine, file restore.
- Lease watchdog: 15s heartbeat / 30s TTL (`2 × interval`), force-release + ticket flag (never silent reassign).
- MCP switch server exposing `lock_read`, `lock_acquire`, `lock_edit_temp`, `lock_release` to harnesses.
- **Exit check:** deterministic integration tests pass for:
  1. Concurrent edit contention → temp-copy handover → clean 3-way merge.
  2. Overlapping line conflict → surfaced conflict markers, zero silent overwrite.
  3. Rogue direct edit bypassing gate → post-turn guard quarantines & restores locked file.
  4. Lease expiry → lock released, `lease_timeout` logged, ticket flagged `blocked`.
  5. Daemon restart mid-task → state fully recovered from SQLite tables.

### Phase 3 — First Real `HarnessBridge` (Pi) + `apps/server` Orchestrator Loop
- Implement **`pi` bridge first** (verified local CLI flags):
  - `--mode rpc` for structured streaming transport.
  - `--no-builtin-tools` (`-nbt`) + Noodlecup switch MCP/extension (`-e`) so direct edits physically go through the switch gate (hard enforcement!).
  - `--agent-dir` + `--session-dir` for per-instance isolation and strictly local session storage; `--no-context-files` / `--skill` ready for M1 custom roles.
  - `discoverStatus()` returns `quota: null` (graceful degradation).
- Follow with **`antigravity` (`agy`) bridge** in M0.5/M1 (proves ACP + quota + multi-account):
  - `agy acp --stdio --process-per-session` with `--gemini-dir` + `--app-data-dir` isolation.
  - `agy usage --json` for real quota discovery; `--settings` JSON override to disable native sub-agents in shared workspaces.
  - Relies on MCP switch tools + mandatory passive post-turn diff guard.
- Add **`opencode` bridge** third in M1 (`opencode acp` / `--standalone` + `opencode mcp`) to verify contract generality.
- Isolate `credentialDir` and resolve `secretRef` via OS keychain (fallback env in dev tests only, never persisted to DB/logs).
- Implement single-orchestrator loop in `apps/server`:
  - User prompt → create `tickets` row + initial `plan` step → dispatch worker → run test check → retry up to `maxAttempts` (3) → close or escalate.
  - Zero private orchestrator state: kill/restart server mid-ticket and resume from `tickets` + `ticket_steps`.
- Enforce `nativeSubagentsDisabled: true` in shared-workspace launch spec.
- **Exit check:** end-to-end run against a real sample git repo completes a bug-fix ticket, runs a check command, passes, and closes with full `ticket_steps` trace.

### Phase 4 — `apps/cli` + Optional Minimal Console Stream
- `noodlecup init`, `noodlecup profile add/list/status`, `noodlecup task submit/list/show`, `noodlecup locks`, `noodlecup logs <ticketId>`.
- Verify local-only boundary: zero Noodlecup DB/log files committed or pushed to git remotes.
- **Exit check:** operator completes a full task cycle (including simulated crash/resume and 2-agent contention) without typing manual git commands.

---

## 7. M0 Acceptance Criteria (Definition of Done)

- [ ] No SQL exists outside `packages/db`; every durable entity carries `actorId`; zero secrets appear in SQLite or logs.
- [ ] All 5 daemon concurrency/crash tests pass deterministically with the mock bridge.
- [ ] One real harness executes a task end-to-end in a managed local workspace with native sub-agents disabled.
- [ ] Killing and restarting `apps/server` + `apps/daemon` mid-ticket preserves ticket, steps, locks, and pending handovers with zero data loss.
- [ ] Only code changes exist in git history; all Noodlecup state/logs stay strictly outside tracked files.

---

## 8. Out of Scope for M0 (Tracked for M1–M4)

- **M1:** Multi-role sequence plans (`AGENTS.md`/skills/tools per role), dedicated test-agent, forge PR driving + CI signal, active quota-aware routing, earned worktree auto-promotion (`3` handovers / `8` files), 2nd real harness bridge, Electron/React console UI.
- **M2:** Solo stability & polish (trigger to start M3).
- **M3:** Org-owned Supabase board (`tickets` + `ticket_steps` replicated with RLS + Auth/JWT) + socket plane (chat/voice/presence), claim-on-pull atomic writes, two-user/two-device connect.
- **M4:** Cross-host Teleport (built on `ticket_steps` seam), open/public org membership registry, enterprise RBAC/allowances/managed keys, Postgres migration.

---

## 9. Confirmed Harness Rollout Order (Verified Local CLIs)

All three initial harnesses are installed locally (`agy`, `pi`, `opencode`):
1. **Pi (Phase 3 — first real bridge):** `--no-builtin-tools` + `--mode rpc` + `-e` extension/MCP gives true hard-enforced switch gating, zero native sub-agents, and clean `--agent-dir` / `--session-dir` isolation.
2. **Antigravity / `agy` (M0.5 / early M1 — second bridge):** Validates ACP transport (`agy acp --stdio --process-per-session`), multi-account isolation (`--gemini-dir` / `--app-data-dir`), `agy usage --json` quota discovery, and passive post-turn diff guard alongside `--settings` overrides.
3. **OpenCode (M1 — third bridge):** Validates `HarnessBridge` generality via `opencode acp` / `--standalone` + `opencode mcp` without changes to `packages/domain` or `apps/server`.

*Ready for Phase 0 (`git init`, stale-doc banners, baseline commit) on your go-ahead.*

---

## 10. Addendum — T3 Code Patterns Adopted into M0/M1 (2026-12-23)

> Informed by [`notes/research/t3code-orchestration.md`](../notes/research/t3code-orchestration.md). Adds four high-ROI primitives inspired by `pingdotgg/t3code` directly on top of Noodlecup's existing switch locks, 3-way handovers, and heartbeat leases — **without replacing them** and without adding a vendor cloud.

### 10.1 `delegate_task` MCP Tool (Cross-Profile / Cross-Project Child Dispatch)
Expose `delegate_task` alongside `lock_*` tools in Noodlecup's orchestration MCP server so any orchestrator/parent thread can spawn focused child tasks cleanly across harnesses or profiles:

```ts
delegate_task({
  task: string,                           // clean, self-contained prompt (never full parent transcript)
  profileId?: string,                     // target isolated profile (Pi / agy / OpenCode)
  model?: string,                         // optional per-task model override
  projectId?: string,                     // explicit target repo (defaults to parent's project)
  workspaceMode?: "shared" | "worktree",  // defaults to "shared" per Theme 2
  parentTicketId?: string,                // preserves lineage & wake-up routing
  wait?: boolean,                         // true = block until child completes; false = async notify
})
```

- **Why explicit `projectId` + `workspaceMode` from day one:** avoids T3 Code's early `makeSubagentChildThread` limitation where delegated children inherited the parent's repo/branch/worktree (or lost lineage when targeting another repo).
- **Context boundary:** child receives *only* `task` + role instructions + explicit artifact paths — never the bloated parent history.
- **Safety:** child inherits a `leaseHolderId` (`15s × 2 = 30s` TTL) so a crashed or wedged child never holds a checkout or file lock forever (prevents T3 Code `#52619`-style stuck locks).

### 10.2 Hidden Local Checkpoint Refs (`refs/noodlecup/checkpoints/...`)
Keep working branches (`refs/heads/*`) clean while giving every turn instant, non-destructive rollback:

- **Ref format:** `refs/noodlecup/checkpoints/<threadId>/turn/<n>` — strictly local, never pushed to remotes.
- **Separate from handover refs:** `refs/noodlecup/handovers/<id>` pins *in-flight* 3-way merge base blobs (deleted on resolve); `checkpoints/` snapshots *completed turn trees* for undo/diff/inspection.
- **Retention & GC safety:** unlike unbounded refs that bloat `.git`, prune automatically per thread to `checkpoints.keepPerThread` (and delete refs older than `checkpoints.maxAgeDays` when unreferenced by pending handovers).

### 10.3 `worktree_handoff` Escalation Tool
One unified primitive for promoting an active task from the default `shared` checkout into an isolated `worktree` + branch (invoked manually by the user/agent **or** automatically by M1 thresholds):

1. Capture current diff/untracked state for the ticket (from baseline snapshot / checkpoint).
2. Provision worktree + branch via plain `git worktree add` (never force/reset; doc/research tickets reject promotion).
3. Apply the ticket's scoped changes into the new worktree.
4. Release the ticket's shared `file_locks` rows atomically and update `tickets.workspaceMode = "worktree"`, `tickets.branchName = <branch>`.
5. Re-scope native sub-agents per Flag #3 (now allowed inside the isolated worktree).

### 10.4 In-Memory `git merge-tree --write-tree` Conflict Radar
Worktrees isolate **directories**, not **semantics**. When two or more promoted worktrees/branches are active on the same repo, run read-only in-memory merge checks before human review:

- **Command:** `git merge-tree --write-tree <baseOrBranchA> <branchB>` (zero working-tree writes, zero index mutations, milliseconds per pair).
- **Surface:** emit conflict summary (`{ otherThreadId, otherBranch, conflictingFiles[] }`) on checkpoint creation and branch switches so the UI shows *"Conflicts with N threads"* before merge time.
- **Boundary:** advisory warning only — never auto-merges or silently resolves conflicts. Genuine conflicts still go through the 3-way handover / human gate.

### 10.5 New Config Knobs (Append to §1 Defaults)

| Knob | Default | Rationale |
|---|---|---|
| `checkpoints.enabled` | `true` | Turn-level rollback for code repos (skipped for non-git workspaces) |
| `checkpoints.keepPerThread` | `20` | Caps local ref growth without manual `git gc` chores |
| `checkpoints.maxAgeDays` | `14` | Auto-prunes stale refs not pinned by a pending handover |
| `conflictRadar.enabled` | `true` | Runs read-only `git merge-tree --write-tree` when ≥2 worktrees exist |
| `conflictRadar.debounceMs` | `1500` | Avoids running git plumbing on rapid bursts |

### 10.6 Addendum Verification Criteria (Additions to §7)
- [ ] `delegate_task` spawns a child ticket/thread with clean prompt, explicit `projectId`/`workspaceMode`, intact lineage, and working sync/async completion notification.
- [ ] Turning checkpoints write under `refs/noodlecup/checkpoints/`, never pollute `refs/heads`, never push, and prune cleanly to `keepPerThread`.
- [ ] `worktree_handoff` promotes a dirty shared-checkout ticket into a clean worktree, releases its `file_locks`, and keeps zero uncoordinated edits behind.
- [ ] Conflict radar detects an overlapping edit across two sibling worktrees via `git merge-tree --write-tree` without modifying either working tree.
