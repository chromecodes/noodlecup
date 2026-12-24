# Multi-Agent Orchestration — One Project, Many Instances

> **Superseded / Reordered:** Active v1.0 implementation is governed by [`docs/v1-blueprint.md`](../docs/v1-blueprint.md). Multi-agent orchestration now uses switch-mediated shared-workspace concurrency with worktree promotion (not mandatory worktree-per-agent), governed by [`docs/m0-blueprint.md`](../docs/m0-blueprint.md) (scheduled as v1.1). This document is kept as historical context only.

> Planning concept. The concrete scenario that validates the instance model in
> agent-configuration.md. Feeds open question #3 (bridge contract) and the
> failure-routing loops moat (research/plan.md).

## The scenario

One project (this noodlecup repo). Four agent **instances**, each a separate
login/plan, each on a different model, working toward one goal:

| Role | Harness | Model | Account / plan | Job |
|---|---|---|---|---|
| **Planner** | Antigravity | Neon | Google acct A — Pro | Plan the UI, produce the plan |
| **Worker** | Antigravity | Hydrogen | Google acct B — different plan | Implement the plan |
| **Reviewer** | Antigravity | Neon | Google acct C — own quota | Review the Worker's code |
| **Orchestrator** | Claude Code | Fable | Claude account | Dispatch, route, decide done |

Three Antigravity instances, three separate logins and plans — possible only
because a profile is an **independent instance** (its own credential home), not a
switchable login. The orchestrator is a *different harness* (Claude), which is
fine: orchestration is just another instance the console can spawn and steer.

## Why this needs isolation: same repo, three writers

All three Antigravity instances touch the **same repository**. If they shared a
checkout they would clobber each other. The isolation primitive is **git
worktree per agent**, and each agent gets a worktree *and* its own instance:

```
noodlecup repo (main checkout)
  ├── worktree: planner    ← Antigravity instance A (Neon, acct A)  → writes PLAN.md
  ├── worktree: worker     ← Antigravity instance B (Hydrogen, acct B) → writes src/
  └── worktree: reviewer   ← Antigravity instance C (Neon, acct C)  → reads worker's diff, writes reviews
```

Each worktree is a separate branch. The Planner's plan, the Worker's
implementation, and the Reviewer's notes never collide on disk, because they are
three directories with three checkouts. Merge/reconcile happens at the branch
level (or the orchestrator decides), not by three agents editing one tree.

## How they "work together"

They share **artifacts and the event stream**, not a live memory or a shared
process. Coordination is explicit hand-offs routed by the orchestrator:

```openui-lang
root = Stack([
  intro,
  diagram,
  notes
])

intro = Callout("info", "Separate instances, one goal", "Three Antigravity instances (Neon/Hydrogen/Neon, three logins) + one Claude orchestrator, each in its own worktree, coordinated by hand-offs.")

diagram = Diagram("flowchart TD\n  O[Claude Fable orchestrator]\n  P[Planner: agy Neon acct A]\n  W[Worker: agy Hydrogen acct B]\n  R[Reviewer: agy Neon acct C]\n  O -->|dispatch: plan the UI| P\n  P -->|plan.md hand-off| O\n  O -->|dispatch: implement| W\n  W -->|diff / PR| O\n  O -->|dispatch: review| R\n  R -->|review notes| O\n  O -->|route fixes back to worker| W")

notes = TextContent("The orchestrator owns the flow: it spawns each instance, passes the previous stage's output as the next stage's input, and routes failures back to the owning worker until a human or the reviewer approves. Agents never call each other directly; every hand-off goes through the console.")
```

The hand-off payload is a **file in the worktree** (or a referenced artifact):
the Planner writes `PLAN.md`, the Worker reads it and writes code, the Reviewer
reads the Worker's diff. Noodlecup's job is to move those artifacts between
stages and keep the audit trail in each thread's event log.

## What the orchestrator does

The Claude orchestrator is a first-class instance too — it gets its own
worktree/login like any agent. Its responsibilities:

1. **Dispatch** — spawn the Planner, Worker, Reviewer instances with the right
   model and prompt, in the right order.
2. **Route hand-offs** — feed the Planner's plan to the Worker, the Worker's
   diff to the Reviewer.
3. **Failure-routing loop** — when the Reviewer flags issues, or CI fails, bounce
   the fix back to the *Worker instance that owns the branch*, until approved.
   This is the headline moat (research/plan.md), and multi-instance makes it
   concrete: the failure goes to the specific instance + worktree that caused it.
4. **Decide done** — reconcile branches, or hand the result to a human.

The orchestrator can be a plain Claude instance driving the others through the
console, or Noodlecup's own policy engine can encode the flow. Either way the
console is the single point that knows which instance owns which worktree.

## What this requires from the system

1. **Independent instances per role** (already established) — separate logins,
   separate credential homes, so three Antigravity accounts coexist.
2. **Worktree per agent, branch per agent** — so three writers on one repo never
   collide; each stage's output is a branch the next stage reads.
3. **A hand-off mechanism** — a typed way to pass an artifact (plan, diff,
   review) from one thread's output to another thread's input, recorded in the
   event log.
4. **Cross-harness orchestration** — the orchestrator (Claude) steering
   Antigravity instances. The bridge contract must let any instance spawn and
   message any other, regardless of harness.
5. **Per-instance model selection** — "Neon" and "Hydrogen" are models *within*
   Antigravity; the instance's profile pins which model it runs. Two Antigravity
   instances on different models is just two profiles with different
   `defaultModel`.
6. **Ownership tracking for failure routing** — the console must know which
   instance/branch owns which change, so a failed check bounces to the right
   worker.

## Open questions

1. **Hand-off format:** how does stage A's output become stage B's input — a
   file in the shared repo, an event-log reference, or a console message? Needs
   a typed artifact contract.
2. **Branch topology:** does each agent work on its own branch off main, or do
   Planner/Worker/Reviewer share a feature branch with sequential commits? The
   failure-routing model depends on this.
3. **Orchestrator authority:** does the Claude orchestrator *decide* hand-offs
   (agent-driven), or does Noodlecup encode the pipeline as a fixed DAG
   (policy-driven)? Likely both: a default pipeline plus agent discretion.
4. **Model naming:** "Neon"/"Hydrogen" are Antigravity-internal model ids. The
   instance profile stores the harness's model id; confirm the picker surfaces
   them cleanly (agy reports its own model list).
5. **Concurrency vs sequence:** Planner → Worker → Reviewer is sequential, but
   could two Workers run in parallel on sub-tasks? That multiplies worktrees and
   needs merge coordination.
6. **Cost/quota across instances:** three Antigravity plans means three quota
   pools. Does the orchestrator prefer an instance with headroom (ties into
   plan-aware routing from agent-configuration.md)?

## Relationship to other concepts

- **agent-configuration.md** supplies the instance model: this scenario is three
  Antigravity instances + one Claude instance, each independently configured.
- **Bridge contract (open q #3)** must support cross-harness spawn/message, since
  the orchestrator is Claude and the workers are Antigravity.
- **Failure-routing loops** (the moat) get their concrete form here: a failed
  review or check bounces to the specific worker instance + branch that owns it.