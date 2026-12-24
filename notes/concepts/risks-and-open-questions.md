# Risks, Space Complexity, and Harness Subagents

> Planning concept. The issues the current design has not yet resolved, and the
> hard questions the orchestration scenario forces. Feeds the planning session.

## Part 1 — Issues we might face

### 1.1 Two orchestration layers colliding

The scenario has an orchestrator (Claude) dispatching Planner/Worker/Reviewer
(Antigravity instances). But each Antigravity instance *also* has its own native
sub-agent system (`/swarm`, and a native-subagent mode). So a single "Worker"
thread can spawn its own children, while the Claude orchestrator is already
dispatching the Worker as a peer. Two layers of delegation can:

- **Duplicate work** — the orchestrator asks the Worker to do X; the Worker's
  internal swarm also assigns X to a sub-worker.
- **Lose ownership** — when a fix bounces back (failure routing), does it go to
  the Worker instance, or to whichever internal sub-agent wrote the bad code?
  The console only sees the Worker's ACP session, not its internal swarm.
- **Confuse the audit trail** — the event log records the Worker's turn, but the
  real work happened in sub-agents the console never saw.

**Mitigation direction:** decide whether Noodlecup orchestrates *instances* only
and treats each instance's internal sub-agents as a black box, or whether it
reaches inside. Reaching inside means bridging each harness's native sub-agent
protocol (agy's swarm board, Claude's sub-agents) — much more work, and it
ties Noodlecup to per-harness internals. Leaning: **instances are the unit of
orchestration; internal sub-agents are the harness's business**, surfaced only
as activity in the thread timeline.

### 1.2 Worktree sprawl and disk cost

Worktree-per-agent is the isolation primitive, but a worktree is a full checkout
of the repo (plus `node_modules` etc. after setup scripts). With Planner +
Worker + Reviewer + orchestrator, that's 4+ checkouts of the same repo, each
possibly gigabytes with dependencies. Add parallel workers and it multiplies.
Fresh worktrees also lack `node_modules`/`.env`, so each needs a setup script —
four setups per project, and they can be slow.

**Mitigation direction:** worktrees share the git object store (cheap), but the
working trees and dependency dirs are real disk. Need a policy: shared
dependency cache, lazy setup, and cleanup of finished threads' worktrees. This
is a real space-cost axis (see Part 2).

### 1.3 Merge/reconcile is the hard part nobody designed

The scenario assumes stages hand off cleanly (plan → code → review). But three
writers on one repo eventually produce **conflicting branches**. The Planner's
plan may imply a structure the Worker's branch doesn't match; the Reviewer's
fixes may conflict with the Worker's in-flight edits. Git merge conflicts are
the classic failure, and they're *semantic* here, not just textual — a
reviewer's suggestion that contradicts the plan is a logic conflict git can't
detect.

**Mitigation direction:** the orchestrator must own branch topology and
reconciliation. Decide: sequential branches (each stage branches off the
previous stage's result, so conflicts are rare) vs. parallel branches off main
(requires real merge). Sequential is safer for the first design.

### 1.4 The orchestrator is a single point of failure and a bottleneck

Every hand-off routes through the Claude orchestrator. If it stalls, hits its
own quota, or misroutes, the whole pipeline waits. It's also a cost center — a
frontier model steering everything. And it must *understand* artifacts well
enough to route them, which means reading the plan, the diff, the review.

**Mitigation direction:** the pipeline should be expressible as a durable state
machine (Noodlecup policy), with the orchestrator as the decision-maker but the
*console* as the reliable executor. If the orchestrator dies, the console can
pause and resume from the event log rather than losing the flow.

### 1.5 Credential/quota coupling across instances

Three Antigravity instances = three quota pools, three login lifecycles. If one
account's quota exhausts mid-pipeline, the Worker stalls while the Planner and
Reviewer sit idle. Quota resets are unpredictable (agy reports "resets in …" but
it can be hours). And re-authenticating one instance must not disturb the others
(the instance model guarantees this, but the *pipeline* doesn't).

**Mitigation direction:** plan-aware routing (prefer an instance with headroom)
and graceful degradation (pause the affected stage, keep others running). This
ties directly to the open question in agent-configuration.md.

### 1.6 Cross-harness event normalization

The orchestrator is Claude; the workers are Antigravity. Their event streams
have different shapes (tool calls, permission requests, compaction reports,
steering support). The console's event log must normalize all of them into one
internal thread-event format, or the orchestrator can't reason uniformly about
what the workers did. This is the bridge contract's real job.

### 1.7 Security boundary between orchestrator and workers

The Claude orchestrator can dispatch and message Antigravity instances. That's
a powerful capability — a compromised or confused orchestrator could steer
workers to do harmful things. The console is the enforcement point, but the
trust model between "orchestrator instance" and "worker instance" is undefined.
Especially important because sessions can teleport (move between hosts), which
moves this trust boundary across machines.

## Part 2 — Space complexity

"Space" here means several distinct resources, all of which grow with the number
of instances and the length of the event log.

| Resource | Grows with | Concern |
|---|---|---|
| **Disk: worktrees** | # active agents × repo size | Full checkouts + deps per agent; the biggest immediate cost |
| **Disk: event logs** | # threads × events/thread | Append-only logs grow forever; long sessions + forks compound |
| **Memory: live processes** | # running instances | Each harness process (agy, claude) holds context, buffers |
| **Memory: projections** | # events | Rebuilding state by replaying the log gets slow without snapshots |
| **API/context tokens** | # agents × conversation length | Each instance carries its own context; orchestrator reads all artifacts |
| **Git objects** | # branches × commits | Shared object store helps, but many branches add refs |

The two that deserve explicit design:

1. **Event-log growth.** Append-only is the moat, but an unbounded log is a
   space and replay problem. A long-running Worker thread that forks, retries,
   and steers accumulates events fast. Need **snapshots/projections**: periodically
   materialize "current state" so replay isn't the only way to read history. This
   is open question #1 in plan.md (snapshot strategy) and it's now load-bearing.

2. **Worktree disk.** Four agents × a repo with `node_modules` is real GBs. Need
   a **dependency cache** shared across worktrees, and **worktree GC** for
   finished threads. Otherwise disk becomes the scaling limit before CPU does.

Rough scaling intuition:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Space grows on three axes at once", "Disk (worktrees + logs), memory (live processes + projections), and tokens (context per agent) all scale with instance count and session length.")

table = Table([
  Col("Axis", ["Worktree disk", "Event-log disk", "Process memory", "Projection memory", "Context tokens"], "string"),
  Col("Scales with", ["# agents × repo size", "# threads × events", "# running instances", "# events (without snapshots)", "# agents × conversation length"], "string"),
  Col("First wall", ["Dependency dirs", "Unbounded append", "Concurrent harnesses", "Replay latency", "Per-agent context caps"], "string")
])

note = TextContent("The event log is the moat but also the biggest long-term space cost. Snapshots/projections are not an optimization — they are required for the log to stay usable, which makes open question #1 (snapshot strategy) a design blocker, not a detail.")
```

## Part 3 — Harness subagent systems

This is the part most likely to be underestimated. Each harness already has its
own internal delegation, and Noodlecup's orchestration sits *on top* of it.

### What the harnesses do natively

| Harness | Native sub-agent system | Notes |
|---|---|---|
| **Antigravity** | `/swarm` with isolated worker worktrees + a board; a native-subagent mode (toggleable) | Workers get their own worktrees; board files are audit logs; coordinator cleans up via `swarm(kill)` |
| **Claude Code** | Sub-agents (Task tool) | Can spawn children that inherit the session |
| **Codex / Pi / others** | Varies; some have none | Depends on harness |

### The three problems this creates

1. **Double delegation.** Noodlecup orchestrates instances; the harness also
   orchestrates sub-agents. A Worker told "implement X" may internally swarm X
   across sub-workers. The console sees one thread; the real work is N-way.

2. **Ownership ambiguity for failure routing.** The moat is "bounce failures to
   the owning worker." But if the bad code was written by a sub-agent *inside*
   the Worker's swarm, the console doesn't know that. It only knows the Worker
   instance owns the branch. Failure routing works at instance granularity, but
   the harness's internal granularity is finer.

3. **Worktree stacking.** Antigravity's swarm *already creates isolated worker
   worktrees* under its app-data dir. If Noodlecup also gives the Worker a
   worktree, and the Worker swarms, you get worktrees inside worktrees — nested
   isolation that's hard to reason about, clean up, or audit.

### The design decision this forces

Noodlecup must pick a stance on harness sub-agents:

- **Option A — Black box.** Noodlecup orchestrates instances only. Internal
  sub-agents are the harness's business, surfaced as timeline activity but not
  controlled. Simple, harness-agnostic, but ownership/failure-routing is coarse.
- **Option B — Bridge the internals.** Noodlecup reaches into each harness's
  sub-agent protocol (agy swarm board, Claude sub-agents) to see and control
  children. Fine-grained ownership and failure routing, but per-harness work and
  tight coupling to internals.
- **Option C — Replace.** Disable native sub-agents (agy has a
  `subagentsDisabled` toggle) and make Noodlecup's instances the only delegation
  layer. Uniform and controllable, but loses the harness's native strengths and
  may slow work down.

**Leaning:** start with **Option A (black box)** for M0–M2, because it keeps the
bridge contract harness-agnostic and matches the "instances are the unit"
model. Revisit Option B only if failure routing needs sub-agent granularity.
Option C is a per-harness policy the user can choose, not a default.

### Open questions added by this

8. **Sub-agent stance:** black box (A), bridge internals (B), or disable-and-
   replace (C) as the default? Per-harness override?
9. **Nested worktrees:** how does Noodlecup's worktree-per-instance interact with
   a harness that creates its own worktrees (agy swarm)? Whose cleanup wins?
10. **Event-log fidelity:** do we record harness-internal sub-agent activity in
    the thread's event log, or only the top-level instance's events?
11. **Failure-routing granularity:** instance-level (console-visible) or
    sub-agent-level (requires bridging internals)?

## Summary of the hardest problems

1. **Snapshot/projection strategy** — the event log is the moat *and* the space
   bomb; snapshots are a design blocker (plan.md open q #1).
2. **Sub-agent stance** — black box vs bridge vs replace; decides how fine
   failure routing can be.
3. **Branch topology + merge** — sequential vs parallel branches; semantic
   conflicts git can't catch.
4. **Orchestrator as SPOF** — durable pipeline state so a stalled orchestrator
   doesn't lose the flow.
5. **Worktree disk** — dependency caching and GC before disk becomes the limit.