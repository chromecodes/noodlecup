# Research: T3 Code (`pingdotgg/t3code`) Multi-Agent Orchestration vs. Noodlecup

> Date: 2026-12-23
> Sources: Public web research over `pingdotgg/t3code` (GitHub repo, Issues `#52619` / `#52811` / `#26653` / `#52183`, Discussions `#17415` / `#32944` / `#34383`, and docs/community write-ups), compared against Noodlecup's actual shipped codebase and `docs/m0-blueprint.md`.

---

## 1. Executive Summary

**T3 Code does not let multiple agents freely write to the same files at the same time.** It coordinates multiple agents on one task through:

1. **Parent/child thread delegation (`delegate_task`)** over an internal MCP server (`OrchestratorMcpService` / `orchestratorMcp.ts`), managed by **Orchestrator V2** (`apps/server/src/orchestration-v2/`).
2. **Git worktree isolation** for parallel lanes — plus `t3_worktree_handoff` to promote a main-checkout task into a fresh branch/worktree when it outgrows its lane.
3. **Hidden per-turn local Git checkpoint refs** (`refs/t3/checkpoints/<base64-thread-id>/turn/<n>`), never pushed to remotes.
4. **Event-sourced state** (`Command → Decider → Event → Projection` committed in the same transaction) and **host-anchored execution** (server owns provider processes, terminals, creds, and Git; clients are thin RPC views).
5. **No fine-grained file locking or live 3-way auto-merge between sibling agents.** Semantic/overlapping edits across parallel worktrees still collide at merge time; community proposals (`#32944`) use `git merge-tree --write-tree` in-memory to warn before merge.

---

## 2. How T3 Code Actually Coordinates Multiple Agents

### 2.1 Two Subagent Paths
- **Provider-native subagents:** Spawned internally by harnesses that support them (e.g., Claude Code), bubbling progress back to the parent thread.
- **T3-delegated child threads (`delegate_task`):** Parent thread calls `delegate_task` via T3's MCP server to spawn a child thread on *any* supported provider/model (e.g., Claude delegating a subtask/review to Codex or OpenCode) with:
  - A **clean, isolated task prompt** (does *not* inherit the bloated parent transcript).
  - **Parent-child lineage** in the UI + wake-up signals (`wait` / sync or async completion notification).

### 2.2 Orchestrator V2 Lineage & Worktree Caveat
- Early `makeSubagentChildThread` implementations forced delegated children to inherit the parent's `projectId`, `branch`, and `worktreePath`, while `t3_thread_launch` could target other repos/worktrees at the cost of losing parent lineage and wake-up signals.
- Discussions `#17415` and `#34383` specifically expand `delegate_task` with explicit `projectId` / `workspaceStrategy` options to solve cross-project & custom-worktree delegation cleanly.

### 2.3 Worktree Isolation & Shared-Checkout Locks
- **Parallel lanes:** Each concurrent thread/lane gets its own isolated Git worktree and branch (e.g., under `~/.t3/worktrees/...`).
- **Worktree handoff (`t3_worktree_handoff`):** If a quick task started in the main checkout grows in scope, the thread hands off into a newly provisioned worktree + branch (running setup scripts and preserving context).
- **Shared-checkout guard:** In the main checkout, T3 tracks an active-work lock and blocks branch switches while another thread is busy (`'<thread title>' is still working in this checkout`). Known edge case: Issue `#52619` tracks cases where a finished turn/subagent leaves the lock stuck.

### 2.4 Checkpoints, Context Handoffs & Event Sourcing
- **Turn checkpoints:** Every turn writes a hidden Git ref under `refs/t3/checkpoints/<base64-thread-id>/turn/<n>` (and `refs/t3/orchestration-v2/checkpoints/...`). Keeps working branches clean and enables safe rollbacks, though heavy usage accumulates local refs needing periodic `git gc --prune=now`.
- **Cross-provider context handoffs:** Switching models/providers mid-thread serializes workspace context and transcript summaries rather than blindly feeding provider-specific histories.
- **Event-sourced engine:** `Command` → domain decider → append-only `Event` → materialized `Projection` committed atomically. Enables reliable client reconnection (`replayEvents`) and fast UI reads.

### 2.5 Conflict Handling (The Honest Limit)
- Worktrees isolate **folders**, not **semantics**. Two agents touching the same file in separate worktrees still hit merge conflicts (or worse, silent logical conflicts that merge with exit code `0`).
- T3 Code currently relies on human diff review, sequential merging, and PR workflows.
- Discussion `#32944` proposes running `git merge-tree --write-tree` in memory between a thread's latest checkpoint and sibling worktrees to display *"⚠ Conflicts with N threads"* warnings in the UI without touching disk.

### 2.6 Remote Execution Model
- **Host vs. client boundary:** `apps/server` owns provider processes, terminals, credentials, and Git checkouts. Desktop, web, and mobile clients are thin authenticated RPC views.
- Linked remote machines (LAN / Tailscale / T3 Connect) keep execution anchored to the machine that owns the workspace — remote clients never substitute their own filesystem.

---

## 3. Honest Scorecard: Noodlecup vs. T3 Code Architecture

Two views matter: **Shipped Today (what runs in this repo right now)** vs. **Planned Architecture (`docs/m0-blueprint.md` + `concepts/decision-brief.md`)**.

| Capability | T3 Code (Today) | Noodlecup (Shipped Today) | Noodlecup (M0–M3 Design) | Verdict |
|---|---|---|---|---|
| **Multi-agent orchestration (`delegate_task` + parent/child wake-up)** | **Ahead.** Shipped in Orchestrator V2 + MCP server. | **Behind.** No built-in `delegate_task` MCP or parent/child thread engine yet (manual parallel chats only). | Ticket ledger + 1st-order orchestrator + sequence plans (`tickets`, `ticket_steps`). | **T3 wins today.** Biggest gap to close in M0/M1. |
| **Parallel same-repo isolation** | **Ahead.** Native per-thread worktrees + `t3_worktree_handoff`. | **Behind.** Parallel chats share checkout; no automatic worktree lifecycle UI yet. | Earned worktree promotion (`>3` handovers or `>8` touched files) + shared-checkout default. | **T3 wins today; Noodlecup aims smarter (less worktree sprawl).** |
| **Same-file concurrent safety** | Coarse checkout-busy lock only (no file locks; `#52619` stuck-lock bugs). | None yet. | **Stronger design.** Hybrid file locks (MCP gate + post-turn hash diff guard) + temp-copy `git hash-object -w` / `git merge-file` 3-way handover + heartbeat leases. | **Noodlecup's M0 design beats T3** for true *same-task, same-checkout* work. |
| **Native sub-agent discipline** | Runs provider-native subagents alongside T3-delegated ones. | Not gated. | Mode-scoped policy: disabled in shared workspace, allowed inside promoted worktrees. | **Noodlecup M0 is more principled** (prevents untraced shared writers). |
| **Per-turn file rollback / checkpoints** | **Ahead.** Hidden `refs/t3/checkpoints/<id>/turn/<n>` refs. | Thread event log in SQLite only (no hidden file-snapshot refs yet). | `refs/noodlecup/handovers/<id>` for pending handovers only (not full per-turn checkpoints yet). | **T3 wins — worth borrowing.** |
| **Conflict radar** | Proposed (`git merge-tree --write-tree`, `#32944`). | Working-tree diff view only. | Handover surfaces real conflicts explicitly (never force-merges). | **Tie today; borrow `git merge-tree` for promoted worktrees.** |
| **Event sourcing & audit** | Mature `Command → Decider → Event → Projection` + `replayEvents`. | Append-only SQLite thread events + WS `afterSeq` replay. | `tickets` + `ticket_steps` (permanent, M3-synced) + `file_locks`/`handovers` (local, prunable). | **T3 more mature today; Noodlecup's 4-table split stays leaner.** |
| **Multi-provider / multi-subscription auth** | Cross-provider switching & mid-thread handoffs. | **Strong.** Isolated per-profile credential homes across Pi, Antigravity, OpenCode + `SecretStore` (keychain → AES-256-GCM) + discovery + quota probes + 4-tier model picker. | Same + quota-aware orchestrator routing (+ ARPG/friend-token pooling vision). | **Noodlecup is already strong & arguably cleaner for multi-login/multi-key.** |
| **Built-in execution tools (Browser / PTY / Knowledge)** | Thin control plane focused on agents, diffs, PRs. | **Ahead.** Native Electron `WebContentsView` + Desktop/Mobile/Fullscreen viewports + Playwright/CDP MCP + optional MV3 extension + real `xterm.js` PTY + Notes + local Markdown Vault + UI Guide + rich markdown/TTS. | Same, wired directly into orchestrated workflows. | **Noodlecup clearly ahead as an all-in-one desktop workbench.** |
| **Remote / Mobile / Multi-device** | **Ahead.** Live desktop/web/mobile RPC clients + linked remote environments. | Local server + web/Electron shell; v3 Mobile Connect (`mobile` / `e4d1c47`) is **held unmerged**. | Host-anchored execution + BYO Supabase board + ephemeral socket (no vendor cloud). | **T3 wins today.** Merging/finishing Mobile Connect narrows this fast. |
| **Multi-user orgs & BYO backend** | Single-owner / linked environments (T3 Connect). | Solo local-first today. | Explicit BYO Supabase Auth + RLS board (board write = durability boundary) + socket channel. Zero Noodlecup-hosted server. | **Different bet — Noodlecup targets zero-vendor-server teams.** |
| **Desktop UX ergonomics** | Inbox-style control plane across desktop/web/mobile. | Frameless 4-column keyboard-first shell (Arch/Omarchy-friendly, fixed 40px top bars, per-module layouts, zero-hex 3-tone zinc). | Same. | **Noodlecup strong for tiling-WM power users.** |

---

## 4. What Noodlecup Should Borrow vs. Keep Different

### Borrow from T3 Code (high ROI, low complexity)
1. **Hidden local checkpoint refs** (`refs/noodlecup/checkpoints/<threadId>/turn/<n>`) — instant non-destructive per-turn file rollback without touching `refs/heads` (with an automatic retention cap so `.git` stays lean).
2. **`delegate_task` MCP tool** with clean isolated child prompts, explicit `projectId`/`workspaceMode`, parent-child lineage in the UI, and automatic wake-up callbacks (avoids T3's early inheritance pitfall from day one).
3. **`worktree_handoff` escalation command** — clean one-shot promotion from shared checkout into an isolated worktree + branch (plugs directly into M0/M1 earned promotion!).
4. **In-memory `git merge-tree --write-tree` conflict radar** between sibling worktrees/branches — cheap read-only warning before merge time.
5. **Avoid T3's stuck-lock bug (`#52619`)** — M0's heartbeat lease (`15s × 2 = 30s` TTL) + explicit release/force-release already prevents permanently wedged checkout locks.

### Keep Noodlecup's Core Advantages
1. **Hybrid switch file locks + 3-way merge handover** for true *same-task, same-checkout* cooperation without worktree proliferation.
2. **Multi-profile / multi-subscription pooling** (plus the ARPG/friend-token layer in `pitch/01-arpg-freeloader-pitch.md`) as a first-class primitive.
3. **All-in-one local workbench** (native `WebContentsView`, real PTY, Playwright/CDP MCP, Notes, Vault, rich rendering, TTS) — less context switching than jumping between external browser/terminal/notes apps.
4. **BYO Supabase + zero-vendor-server org posture** — no Noodlecup cloud required to collaborate.

---

## 5. Bottom Line

- **Today (shipped code):** T3 Code is **ahead on multi-agent orchestration, automatic worktree isolation, turn checkpoints, and live remote/mobile connectivity**. Noodlecup is **ahead on built-in native workbench depth** (`WebContentsView` + viewports, browser MCP + MV3 bridge, real PTY, Notes/Vault/UI Guide, rich rendering/TTS), **multi-login profile isolation**, and **frameless keyboard-first 4-column desktop UX**.
- **At M0–M1 completion:** If Noodlecup ships `delegate_task` MCP + hidden checkpoint refs + `git merge-tree` radar **on top of** its already-designed hybrid switch locks, `git merge-file` 3-way handovers, and heartbeat leases, it leapfrogs T3 Code specifically on **same-task multi-agent coordination without losing control of a shared repo** — while staying 100% local-first with zero vendor cloud.
