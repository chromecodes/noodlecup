# Scaling Scenario — 10 Developers on One Project

> Planning concept. The previous scenario scaled *agents*; this scales *people*.
> 10 developers using Noodlecup on the same project. Cross-references
> agent-configuration.md, multi-agent-orchestration.md, and
> research-pando-scion.md (the Pando/Scion posts describe exactly this pressure).

## The setup

10 developers, one shared project. Each developer brings their own agents (their
own profiles/logins), spawns threads, and the project accumulates their work.
Unlike the 11-agent scenario, the scale axis here is **humans**, which introduces
problems agent-scaling never had: shared state, ownership, permissions, and
conflicting intent.

```openui-lang
root = Stack([
  intro,
  diagram
])

intro = Callout("info", "The unit changes from agent to person", "10 developers each run agents on one project. Now Noodlecup must manage shared project state, per-user credentials, ownership, and 10 sets of conflicting agent intent.")

diagram = Diagram("flowchart TD\n  P[Shared project]\n  D1[Dev 1 + agents]\n  D2[Dev 2 + agents]\n  D10[Dev 10 + agents]\n  D1 --> P\n  D2 --> P\n  D10 --> P")
```

## First: whose machine, whose Noodlecup?

This is the fork in the road, and Noodlecup's current design (local-first,
host-local secrets, SQLite WAL on one host) points one way but the scenario
pulls another.

| Model | What it means | Fits Noodlecup today? |
|---|---|---|
| **A. Each dev runs their own Noodlecup** | 10 independent consoles, each on the dev's machine, sharing the git remote | Yes — this is the local-first design |
| **B. One shared Noodlecup server** | A central console all 10 connect to; shared DB, shared daemon | No — SQLite WAL is single-host, secrets are host-local |

The research already flagged this: SQLite WAL "does not work over network
filesystems" and a shared remote DB "would need a different engine (Postgres via
Drizzle later, if ever)." So **Model A is what Noodlecup is built for**; Model B
is a future hosted/teams tier that would need a real backend.

Everything below assumes **Model A** (each dev runs their own Noodlecup, sharing
the git remote), because that's the current design. I note where Model B would
differ.

## What happens with 10 developers on one project

### 1. The git remote becomes the contention point

Each dev's agents work in local worktrees, but they all push/pull to **one
shared remote**. This is precisely the Pando/Scion problem at human scale:

- 10 devs × several agents each = many concurrent pushes to many branches.
- Branch proliferation: every agent thread tends to create a branch. 10 devs ×
  3 agents × several threads = a forest of branches on the remote.
- Merge conflicts between devs' agents are now *inter-human* conflicts — harder
  than the single-project case, because two devs may have different intent for
  the same code.

**Implication:** Noodlecup's worktree model isolates *locally* but does nothing
for remote contention. At 10 devs, the remote (and the merge strategy) is the
real coordination surface, and Noodlecup currently doesn't manage it.

### 2. Credentials: 10 developers × their own logins

Each dev has their own harness accounts (their own Claude/Codex/Antigravity
logins). In Model A, each dev's Noodlecup stores their own secrets in their own
keychain — clean isolation, no sharing needed. Good.

But it raises questions the single-user model never had:
- **Do profiles travel with the dev or the project?** A dev's "claude-work"
  profile is host-local (keychain), so it exists only on their machine. Another
  dev can't use it — they configure their own. That's correct for BYO-subscription
  billing, but means there's no shared "team agent" unless a team credential
  story exists.
- **Teleport across devs:** if a session moves between two devs' machines (the
  teleport moat), the event log travels but the *credential* doesn't (host-local
  secrets). The receiving dev must have a compatible profile configured, or the
  session re-authenticates as them. This is the secret-store vs teleport tension
  from agent-configuration.md, now concrete.

### 3. Ownership and "whose thread is this"

With one user, every thread is yours. With 10:
- **Who owns a thread?** Each dev's threads are on their own Noodlecup, so
  ownership is per-host and clear. But the *work* (branches, commits) lands on
  the shared remote, where attribution matters for review and failure routing.
- **Failure routing across devs:** the moat bounces failures to "the worker
  owning the branch." At 10 devs, the owning worker might be *another dev's
  agent*. Does Noodlecup route a fix to another human's console? That requires
  cross-host messaging and a trust/permission model that doesn't exist yet.
- **Review routing:** who reviews whose agents' output? Human review assignment
  is a teams concern Noodlecup hasn't addressed.

### 4. Shared project state that isn't git

Some state is naturally shared beyond git and would conflict:
- **Issue/task tracking** — if Noodlecup has tasks, 10 devs need shared tasks.
  Host-local SQLite can't do this.
- **Conventions/settings** — per-project agent config (skills, MCP servers,
  permission defaults) ideally shared across the team, not per-host.
- **The event log** — each dev's thread events are host-local. There's no shared
  audit trail of "what the team's agents did to this project" unless events are
  centralized.

### 5. Resource contention on shared infrastructure

If the 10 devs share CI, a build server, or staging:
- 10 devs × N agents each = a large burst of CI jobs and checkouts (the Scion
  "25M checkouts/day" problem, scaled down but real).
- Port allocation, sandbox resources, and rate limits are shared and can
  collide.

## The scaling math

```openui-lang
root = Stack([
  table,
  note
])

table = Table([
  Col("Dimension", ["Consoles", "Credential stores", "Branches on remote", "Merge conflicts", "Shared state needed", "Cross-host routing"], "string"),
  Col("1 developer", ["1", "1 keychain", "few", "rare", "none", "none"], "string"),
  Col("10 developers", ["10 (Model A)", "10 keychains", "many (devs × agents × threads)", "frequent + inter-human", "tasks, conventions, audit", "needed for failure/review routing"], "string")
])

note = TextContent("Model A (each dev own console) keeps credentials and threads isolated and matches the local-first design. But it leaves the shared surface — git remote, tasks, conventions, cross-dev routing — unmanaged. Those are the teams-layer gaps.")
```

## What Noodlecup handles vs. what breaks

| Concern | Current design | At 10 developers |
|---|---|---|
| Per-dev credential isolation | Host-local keychain | Works — each dev own secrets |
| Local worktree isolation | Worktree per thread | Works per dev |
| Shared git remote | Not managed | **Contention** — pushes, branches, merges |
| Shared tasks/issues | Host-local SQLite | **Broken** — needs shared store |
| Shared project config | Per-host | **Fragmented** — 10 copies drift |
| Cross-dev failure routing | Single-host | **Missing** — no cross-host model |
| Team audit trail | Host-local event log | **Missing** — no shared log |
| Shared DB / server mode | SQLite single-host | **Not supported** — needs Postgres tier |

## The honest answer

**Noodlecup as designed is a per-developer tool, not a per-team tool.** Model A
(each dev runs their own Noodlecup against a shared git remote) works and matches
the local-first, BYO-subscription design. Each dev gets isolated credentials,
isolated worktrees, and their own agents.

But **the shared surface is unmanaged**: the git remote (push/branch/merge
contention — the Pando/Scion problem), shared tasks, shared project conventions,
a team audit trail, and cross-developer failure/review routing. Those are teams
features, and they're exactly where a single-host SQLite design hits its ceiling.

This is the clearest signal yet that Noodlecup has **two products hiding in it**:
1. **The personal orchestration console** (current design) — one dev, many
   agents, local-first. Well-specified.
2. **The team orchestration platform** (future) — many devs, shared project
   state, cross-host routing, shared audit. Needs a real backend (Postgres), a
   permission/trust model, and a story for shared tasks and conventions.

The planning decision this forces: **is Noodlecup personal-first (ship the
console, add teams later on a new backend) or team-first (build the shared layer
now)?** The research's local-first posture says personal-first, but the 10-dev
scenario shows the teams layer is where the real differentiation and the real
hard problems live.

## Open questions added by this scenario

12. **Personal vs team positioning:** ship personal-first and add a teams tier
    later, or design the shared layer now?
13. **Shared backend:** if/when teams arrive, what's the migration from SQLite
    (host-local) to a shared store (Postgres)? Does the event log model survive
    centralization?
14. **Cross-host failure routing:** can a failure bounce to another dev's
    console, and what's the trust/permission model for that?
15. **Shared project state:** tasks, conventions, skills, MCP config — what's
    shared vs per-host, and how does it sync?
16. **Credential portability:** should a profile ever be shareable across devs
    (team account), or strictly host-local per dev?