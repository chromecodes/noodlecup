# Noodlecup — Working Plan (Draft)

> **Superseded / Reordered:** Active v1.0 implementation is governed by [`docs/v1-blueprint.md`](../docs/v1-blueprint.md) (bb-style Chat UI + Pi/Antigravity/OpenCode + multi-profile auth). Orchestration, switch file locks, and 3-way merge handovers are governed by [`docs/m0-blueprint.md`](../docs/m0-blueprint.md) (scheduled as v1.1). This document is kept as historical context only.

> Status: seed document. Detailed planning happens in a planning session;
> this file records the agreed direction so planning starts from evidence,
> not from scratch. See research.md for the evidence behind each choice and
> inspirations.md for where the ideas came from.

## Vision

Noodlecup is an **agentic orchestration console**: it runs, supervises, and
connects multiple coding-agent harnesses (Claude Code, Codex, Pi, OpenCode,
anything speaking ACP) across local worktrees and remote sandboxes, with
**session portability** and **failure-routing loops** as the two headline
capabilities.

It is explicitly not an IDE and not an editor. The console is where work is
dispatched and reviewed; the agents keep their own CLIs, loops, and logins.

## Positioning (the moat)

Per research.md, "multiple agents in worktrees" is commodity. Noodlecup picks:

1. **Event-sourced sessions** — every thread is an append-only event log from
   birth, so freeze/move/resume (teleport), fork, replay, and audit are native
   operations, not bolted-on recovery.
2. **Failure-routing loops** — failed CI checks, review comments, and merge
   conflicts automatically bounce back to the worker owning the branch,
   until a human or reviewer agent approves.

Mandatory plumbing (not differentiators): git worktree isolation, BYO
subscription billing, ACP support, skills + MCP extensibility, web console.

## Architecture sketch

```
+---------------------------------------------------------------+
| Surfaces: desktop (Electron) | web console | CLI | HTTP API   |
+---------------------------------------------------------------+
| Core server (TypeScript)                                      |
|   - product policy: defaults, scheduling, routing policy      |
|   - event-sourced thread/session log (SQLite append-only)     |
|   - CRUD state: projects, workspaces, settings (Drizzle)      |
+----------------------------+----------------------------------+
| Host daemon (TypeScript)   |  Native hot-path modules (Rust, |
|   - process/PTY management |    added only when benchmarked)  |
|   - worktree lifecycle     |                                  |
|   - provider bridges       |                                  |
+----------------------------+----------------------------------+
| Providers: subprocess bridges per harness                     |
|   - Claude Code | Codex | Pi | OpenCode | any ACP agent       |
+---------------------------------------------------------------+
```

Decisions locked by research (do not relitigate without new evidence):

| Decision | Choice | Evidence |
|---|---|---|
| Core language | TypeScript 6 strict | Category norm; see research.md 3.1 |
| Desktop shell | Electron | Webview fragmentation; research.md 3.2 |
| Session state | Append-only event log, threads only | Azure selective-ES guidance; research.md 3.3 |
| Other state | SQLite + Drizzle (WAL) | research.md 3.7 |
| Provider integration | Typed subprocess bridges + ACP | research.md 3.4 |
| Extensibility | Skills folders + MCP first | research.md 3.8 |
| Packages | 5-8 to start, split on duplication | research.md 3.5 |
| Runtime | Node LTS; Bun benchmark-only | research.md 3.6 |

## Proposed package layout (start small)

```
noodlecup/
  apps/
    console/        # web UI (React + TanStack Router + Tailwind)
    server/         # core server + event log
    daemon/         # host daemon: processes, worktrees, bridges
    cli/            # `noodlecup` CLI
  packages/
    domain/         # shared types, event schemas, protocol contracts
    db/             # Drizzle schema + migrations
    bridges/        # provider adapters (one folder per harness)
    ui/             # shared console components
  vendor/           # native hot-path modules (empty at start)
```

Plugins/skills come later; the SDK shape is decided in planning, guided by the
skills + MCP standards rather than a bespoke system.

## Milestones (rough)

- **M0 — Skeleton (spike):** monorepo scaffold, one harness (Claude Code)
  running in a worktree, thread events appended to SQLite, console streams the
  session over WebSocket. No auth, no cloud, no plugins.
- **M1 — Supervision:** multi-thread console, dispatch panel, diff review,
  failure detection (process exit, non-zero checks), notifications.
- **M2 — Loops:** failure-routing back to owning worker; scheduled runs;
  per-workspace setup scripts and port allocation.
- **M3 — Portability:** freeze/move/resume of a live session between two
  Noodlecup hosts (the teleport-grade feature), built on the event log.
- **M4 — Ecosystem:** skills + MCP support, ACP agent onboarding, remote
  sandbox execution (one sandbox + one branch per agent).

Desktop packaging (Electron) can start anywhere after M1; mobile is
deliberately deferred.

## Open questions for the planning session

1. Event log format: custom JSONL in SQLite vs a structured event table vs
   SQLite as the log with snapshot side-tables — needs a decision on
   projection strategy and how snapshots are taken.
2. Daemon restart semantics: what survives a daemon crash mid-session? The
   event log should make this a replay question; verify per provider.
3. Provider bridge contract: what is the minimal typed interface a new harness
   adapter must implement? (arXiv study suggests keeping it small.)
4. ACP versioning strategy and where protocol adapters are isolated.
5. Teleport security model: session histories contain code and prompts; what
   is the transport trust model between two Noodlecup hosts?
6. Billing/telemetry posture at launch: BYO-only (like Conductor/Cloudroom
   local), or do we ever host?
7. Repo layout for the monorepo: pnpm + Turborepo (category norm, with the
   pinning caveats) vs a lighter task runner until we exceed ~10 packages.
8. Name confirmed: **Noodlecup** — primary `noodlecup.app`, secondary
   `noodlecup.dev`, both verified no-registrant via Google Registry RDAP
   2026-12-18 (`.com` is registered). Register `noodlecup.app` +
   `noodlecup.dev` before the planning session. Backups free on .app/.dev:
   Wobblewob, Flumox, Cozblob, Gloopbot, Noodlepod.

## Immediate next steps

1. Run the planning session using this document + research.md as input.
2. Decide M0 scope precisely and scaffold the monorepo.
3. Prototype the event-sourced thread log first — it is the load-bearing wall.