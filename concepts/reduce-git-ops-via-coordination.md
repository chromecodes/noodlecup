# Final Conceptual Layer — Reduce Local Git Ops, Reduce Merges via Coordination

> Concept phase, final layer. Two refinements that reshape the execution model:
> (1) **reduce git operations on the user's local system** — cloning, branching,
> worktrees; (2) **reduce merges by having agents communicate over the org
> connection** instead of resolving conflicts through merges. These trade off against
> each other and against earlier decisions, so this doc works through both honestly.
> Cross-references code-existence-by-step.md, git-scaling-ground-level.md,
> branching-merging-scaling.md, org-abstraction-as-smoothing-layer.md,
> org-coordination-channel.md, org-collaboration-dashboard.md, distribution-plan.md
> (Gap 2: execution substrate).

## The two proposals

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Two reductions to the git-heavy model", "Reduce local git operations (clone/branch/worktree), and reduce merges by coordinating agents over the org connection before they collide.")

table = Table([
  Col("Proposal", ["1. Reduce local git ops", "2. Reduce merges via coordination"], "string"),
  Col("What it means", ["Less cloning, branching, worktree churn on each user's machine", "Agents talk over the org connection to avoid collisions, so fewer merges are needed"], "string"),
  Col("Why", ["Local git ops are friction: disk, setup, complexity, per-operator cost", "Merges are the contended point (measured); avoiding them beats resolving them"], "string"),
  Col("Risk", ["If agents don't share a local checkout, how do they see each other's work?", "Coordination is not a guarantee; some conflicts still need merges"], "string")
])

note = TextContent("Both aim to move work OFF the fragile, contended git paths and ONTO cheaper paths: less local git machinery, and fewer merges. But each trades against an earlier decision, so we must be careful.")
```

## Proposal 1 — Reduce local git operations

### What we currently assume

Every scenario so far has each operator's Noodlecup maintaining a **local clone +
worktrees + branches** on their machine (git-scaling-ground-level.md,
code-existence-by-step.md). That's real local cost: a clone per operator, worktrees
per agent, dependency installs per worktree, branch management.

### What "reducing" could mean

There are different depths of reduction:

| Depth | What's reduced | How |
|---|---|---|
| Shallow | Worktree/branch *churn* | Reuse worktrees across tasks; fewer create/destroy cycles |
| Medium | Per-agent local checkouts | Agents share a checkout, or work remotely |
| Deep | Local clone entirely | Agents operate against a remote/shared substrate, not a local clone |

The user's intent reads as **medium-to-deep**: reduce the burden of every operator
maintaining full local git machinery.

### The tension this creates

Here's the honest problem: **reducing local git ops trades against the relay and the
smoothing layer.**

- The relay (org-handoff-relay.md) works because each operator has a local work state
  they attach to. Remove the local clone and you need a different mechanism for
  "attach to the work."
- Code-existence-by-step.md showed agents edit in a **local working tree**. If there's
  no local checkout, where does the agent edit?
- git-scaling-ground-level.md measured worktrees as *cheap* — so reducing them is
  optimizing something that wasn't the bottleneck (the bottleneck was dependencies,
  not git ops).

So "reduce local git ops" is real, but it must not break the relay or the agent's
ability to edit. The question is *what replaces* the local machinery.

### The likely resolution: a shared/managed workspace, not no workspace

The smooth version of "reduce local git ops" is probably **not "no local checkout"**
but **"the operator doesn't manually manage clone/branch/worktree"** — Noodlecup
manages it, and possibly shares or centralizes it:

- **Noodlecup owns the git machinery.** The operator doesn't run `git clone` or
  manage branches; Noodlecup does it as part of the smoothing layer (consistent with
  org-abstraction-as-smoothing-layer.md — the abstraction hides git complexity).
- **Worktrees are managed, not manual.** Created/reused/destroyed by Noodlecup, with
  a dep cache (git-scaling-ground-level.md's finding). The operator sees "a workspace,"
  not "a worktree I must manage."
- **Optionally, a shared or remote workspace.** For heavier cases, the workspace could
  be a shared/remote execution substrate (distribution-plan Gap 2), so the operator's
  local machine holds less. But this edges toward the Pando/Scion territory and adds
  infra — so it's an option, not the default.

**The principle:** reduce the *operator's burden* of git ops (Noodlecup automates and
hides them), while keeping *a* workspace for agents to edit in. Whether that workspace
is local, shared, or remote is an execution-substrate decision (Gap 2), not a given.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Reduce the operator's git burden, not the workspace itself", "Agents still need a place to edit. The reduction is that Noodlecup manages clone/branch/worktree automatically, so the operator doesn't. The workspace may be local, shared, or remote — that is the execution-substrate decision.")

table = Table([
  Col("Git op", ["Clone", "Branch", "Worktree create/destroy", "Dep install", "Commit/push"], "string"),
  Col("Before (manual)", ["Operator runs git clone", "Operator/Noodlecup manages branches", "Manual worktree churn", "Per-worktree install", "Manual commit/push discipline"], "string"),
  Col("After (reduced)", ["Noodlecup clones/refreshes automatically", "Noodlecup creates branches per task", "Managed + reused worktrees", "Shared dep cache", "Automatic checkpoint/push"], "string")
])

note = TextContent("The reduction is automation and hiding, not removal. The operator's mental model becomes 'I have a workspace and a task,' not 'I manage a git repo.' This fits the smoothing layer's job.")
```

## Proposal 2 — Reduce merges by communicating over the org connection

### What we currently assume

branching-merging-scaling.md measured that merge *mechanics* scale fine, but
**conflicts are an overlap problem** — and integration (merge to main) is the one
contended point. The current model resolves overlap *through merges* (and conflict
resolution).

### The proposal

Instead of letting agents overlap and resolving via merge, **have agents communicate
over the org connection to avoid overlap in the first place.** If agents coordinate
*before* they collide, there's less to merge.

This is a real shift: from **merge-and-resolve** (react to collisions) to
**coordinate-and-avoid** (prevent collisions).

### Why this is attractive

- Merges are the contended point (measured). Fewer merges = less contention.
- Conflict resolution is expensive and sometimes semantic (git can't catch it).
  Avoiding the conflict beats resolving it.
- The org connection (org-coordination-channel.md) already exists as the live
  signaling channel — using it to prevent collisions is a natural extension.

### How agents would reduce merges via coordination

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart TD\n  A[Agent A about to edit X]\n  C{Check org connection}\n  B[Agent B already on X]\n  R[Renegotiate / split / defer]\n  P[Proceed on non-overlapping scope]\n  A --> C\n  C -->|B is on X| B --> R --> P\n  C -->|X free| P")

note = TextContent("Before editing, an agent checks the org connection: is anyone else on this file/scope? If yes, renegotiate (split, defer, or take a different slice). If no, proceed. Collisions are prevented at the source, so fewer merges are needed.")
```

Concretely, coordination reduces merges by:
1. **Scope negotiation** — agents agree on non-overlapping slices *before* editing
   (the task board's interface boundaries, made dynamic over the live channel).
2. **Real-time awareness** — "I'm editing file X now" is broadcast, so another agent
   doesn't start on X.
3. **Hand-off instead of merge** — if two agents' work must meet, they coordinate a
   hand-off (A finishes the interface, B builds on it) rather than both editing and
   merging.
4. **Locking/leasing at the scope level** — an agent leases a file/scope, preventing
   others from starting there (a softer version of the claim/lease, at file granularity).

### The honest limit: coordination reduces merges, it doesn't eliminate them

This is the crucial caveat. **Coordination is not a guarantee.**

- Agents can't perfectly predict overlap. Two agents might both start on "the
  dashboard" before either announces it.
- The org connection can drop; an agent might act on stale awareness.
- Some integration is *inherent* — two slices must eventually meet at their interface,
  and that meeting is a merge (or an interface contract check).
- Coordination overhead has a cost: constant messaging to avoid a merge that might
  not have conflicted anyway.

So the right model is **coordination-first, merge-as-fallback**: agents coordinate to
*minimize* collisions, but the verification-gated merge remains the safety net for
when coordination wasn't enough. You reduce merges; you don't remove the merge path.

```openui-lang
root = Stack([
  caveat,
  note
])

caveat = Callout("warning", "Coordination reduces merges; it does not eliminate them", "Agents coordinate to avoid collisions, but coordination is best-effort. The verification-gated merge remains the safety net. Reduce merges, don't remove the merge path.")

note = TextContent("Over-relying on coordination is dangerous: if agents assume 'we coordinated, so no conflict,' a missed coordination becomes a broken main. The merge gate must stay, even as coordination reduces how often it is used.")
```

## How the two proposals interact

They reinforce each other, but also interact:

- **Reducing local git ops** means agents may work in *shared or managed* workspaces
  rather than isolated local clones. If workspaces are shared, **collision risk goes
  up** — which makes **reducing merges via coordination more important.** The two
  proposals are linked: less local isolation → more need for coordination.
- Conversely, **strong coordination** (agents avoid overlap) makes it *safer* to
  reduce local isolation, because agents are less likely to clobber each other.

So the two reductions are a package: **if you reduce local isolation, you must
strengthen coordination; if you strengthen coordination, you can safely reduce local
isolation.** They balance each other.

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "The two reductions balance each other", "Reducing local isolation raises collision risk, which coordination mitigates. Strengthening coordination lets you safely reduce local isolation. They are a package, not independent choices.")

diagram = Diagram("flowchart LR\n  R1[Reduce local git ops]\n  R2[Reduce merges via coordination]\n  R1 -->|less isolation = more collision risk| R2\n  R2 -->|stronger coordination = safer to reduce isolation| R1")

note = TextContent("Choose the balance deliberately. Too little local isolation without enough coordination = collisions. Too much local isolation = the git-op burden you wanted to reduce. The smoothing layer sets the balance.")
```

## Where this leaves the execution substrate (Gap 2)

This final layer sharpens distribution-plan Gap 2 (execution substrate). The
question is now: **what workspace do agents edit in, given we want to reduce local
git ops?**

Options, in order of increasing "reduction":

| Option | Local git ops | Collision risk | Coordination need |
|---|---|---|---|
| A. Full local clone + worktree (current) | High | Low (isolated) | Low |
| B. Noodlecup-managed local workspace | Reduced (automated) | Low-medium | Medium |
| C. Shared workspace per project | Lower | Medium-high | High |
| D. Remote/shared execution substrate | Lowest | High | Highest |

The chaos-zone-friendly choice is **B (managed local workspace)** — it reduces the
operator's git burden (Noodlecup automates clone/branch/worktree/deps) while keeping
local isolation (low collision risk). C and D reduce local ops further but raise
collision risk and infra cost, requiring stronger coordination.

**Recommendation for the concept phase:** default to **B**, with the org-connection
coordination (proposal 2) as the mechanism that *would* allow moving toward C/D later
if needed. This keeps the chaos zone simple and safe, while the coordination layer
provides the path to reduce local ops further as the project scales.

## The smoothing-layer connection

This final layer is the smoothing layer doing its job at the git boundary:

- **Reducing local git ops** = the abstraction hides git machinery from the operator
  (smooth downward: operator intent → Noodlecup-managed git).
- **Reducing merges via coordination** = the abstraction prevents collisions before
  they reach git (smooth the contended point by avoiding it).

Both are the org abstraction absorbing friction so agents and git stay simple —
consistent with org-abstraction-as-smoothing-layer.md. The final layer is the
smoothing thesis applied specifically to git operations and merges.

## The position, stated

```openui-lang
root = Stack([
  position,
  note
])

position = Callout("success", "Reduce the operator's git burden and prevent merges by coordination — as a balanced package", "Noodlecup automates and hides clone/branch/worktree so the operator doesn't manage git (default: managed local workspace). Agents coordinate over the org connection to avoid collisions, reducing merges — but the verification-gated merge stays as the safety net. Reducing local isolation and strengthening coordination balance each other.")

note = TextContent("This is the final conceptual layer: the execution model that reduces git friction at both ends — fewer local git ops, fewer merges — while keeping 'never break main' intact through the merge safety net. The chaos zone defaults to a managed local workspace with strong coordination; shared/remote substrates are a later option enabled by the coordination layer.")
```

## Open questions added

114. **Workspace substrate default:** confirm the chaos-zone default is a
     Noodlecup-managed local workspace (option B), with shared/remote (C/D) deferred.
115. **Coordination granularity:** do agents coordinate at file level, module level,
     or task-slice level? Finer = more messages, fewer collisions; coarser = fewer
     messages, more collisions.
116. **Coordination vs merge balance:** what's the trigger to fall back to a merge
     when coordination fails or is skipped? How is "coordination was enough" decided?
117. **Stale-awareness handling:** when an agent acts on stale coordination info
     (someone started on the file after the agent checked), how is that detected and
     resolved without breaking main?
118. **Coordination overhead:** is the cost of constant org-connection messaging worth
     it, or should coordination be selective (only for known hot files/scopes)?
119. **Local-op reduction depth:** how much local git machinery does Noodlecup actually
     remove vs automate — does the operator ever see git, or is it fully hidden?