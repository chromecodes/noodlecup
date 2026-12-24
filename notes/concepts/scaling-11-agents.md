# Scaling Scenario — 1 Conductor + 10 Workers (+ nested swarms)

> Planning concept. Stress-tests the design from agent-configuration.md and
> multi-agent-orchestration.md at a concrete scale. Cross-references
> risks-and-open-questions.md and research-pando-scion.md.

## The setup

One project. **11 Noodlecup instances**: 1 Main Conductor (orchestrator) + 10
Worker agents. And the question adds a second layer: each worker *also* runs a
**swarm of 10 sub-agents** (the harness's native delegation, e.g. Antigravity
`/swarm`).

```openui-lang
root = Stack([
  intro,
  diagram,
  arithmetic
])

intro = Callout("info", "Two layers of delegation", "Noodlecup orchestrates 11 instances; each worker's harness internally swarms 10 sub-agents. The console sees 11; the harnesses may spawn up to 100 more.")

diagram = Diagram("flowchart TD\n  C[Conductor: 1 instance]\n  W1[Worker 1]\n  W2[Worker 2]\n  Wn[... Worker 10]\n  C --> W1\n  C --> W2\n  C --> Wn\n  W1 --> S1[swarm: 10 sub-agents]\n  W2 --> S2[swarm: 10 sub-agents]\n  Wn --> Sn[swarm: 10 sub-agents]")

arithmetic = Table([
  Col("Layer", ["Noodlecup instances", "Harness sub-agents (if all swarm)", "Total agents in play"], "string"),
  Col("Count", ["11", "10 × 10 = 100", "111"], "string"),
  Col("Who controls it", ["Noodlecup console", "Each harness, independently", "Two uncoordinated layers"], "string")
])
```

The headline: **Noodlecup's model controls 11 things, but the real system can be
111 agents.** The 100 sub-agents are invisible to the console unless we bridge
harness internals (the black-box stance from risks-and-open-questions.md). That
mismatch is the central problem at this scale.

## What happens layer by layer

### Layer 1 — the 11 Noodlecup instances (this layer works, with cost)

This is the design's home turf. 11 instances = 11 profiles = 11 processes + 11
worktrees, coordinated by the Conductor.

- **Process/memory:** 11 harness processes on one host. Each holds context,
  buffers, and its own model session. 11 is fine on a dev machine; this is where
  per-host concurrency limits and scheduling matter.
- **Worktree disk:** 11 checkouts of the same repo (+ deps after setup). This is
  the first real wall — see the Pando/Scion research. 11 × (repo + node_modules)
  is real GBs. Needs a shared dependency cache and worktree GC.
- **Conductor load:** every hand-off routes through the Conductor. With 10
  workers it's a fan-out/fan-in hub: 10 dispatches, 10 results, plus review
  routing. The Conductor's context grows with every worker's output it reads.
  This is the bottleneck — a frontier model summarizing 10 workers' diffs is
  expensive and slow.
- **Quota:** if the 10 workers share one harness/account, 10 concurrent agents
  burn one quota pool 10x faster. If they're 10 separate instances (our model),
  it's 10 pools — which is exactly why multi-instance exists, but also means 10
  logins to manage.

**Verdict:** 11 instances is supported by the model. The friction is Conductor
context growth, worktree disk, and process count — all manageable with caching,
GC, and scheduling.

### Layer 2 — 10 workers each swarming 10 sub-agents (this is where it breaks)

Now each worker's harness spawns its own 10 sub-agents. Problems compound:

1. **The console loses visibility.** Noodlecup sees 11 threads. The 100
   sub-agents live inside each worker's harness session. The Conductor cannot
   route a failure to "sub-agent #7 that wrote the bad line" — it can only bounce
   to the Worker instance. Failure routing goes coarse exactly when it needs to
   be fine.

2. **Worktree stacking.** Antigravity's swarm already creates its own isolated
   worker worktrees under its app-data dir. So each of the 10 Noodlecup worker
   worktrees may itself contain 10 nested swarm worktrees. That's up to 100
   nested checkouts, owned by the harness, outside Noodlecup's cleanup. Whose
   GC wins? (risks doc open q #9.)

3. **Double delegation / duplicated work.** The Conductor tells Worker 1 "build
   feature X." Worker 1's swarm also assigns X across its 10 sub-agents. If the
   Conductor also has Worker 2 doing part of X, work is duplicated or conflicts.
   Two uncoordinated orchestration layers.

4. **Merge explosion.** 10 workers produce 10 branches; each worker's swarm
   produces more. Merging 10 agent-authored branches is already hard (the Pando/
   Scion problem); merging the *outputs of 100 sub-agents* folded into 10 worker
   branches is a semantic-conflict nightmare git cannot detect.

5. **Cost/quota multiplier.** 11 instances is 11x token spend. 111 agents is up
   to ~100x. At frontier-model prices, a single "swarm the project" command can
   burn a large budget in one run. There's no built-in brake.

```openui-lang
root = Stack([
  table,
  verdict
])

table = Table([
  Col("Resource", ["Processes", "Worktrees", "Conductor context", "Merge surface", "Token spend", "Console visibility"], "string"),
  Col("11 instances", ["11", "11", "10 worker outputs", "10 branches", "11x", "Full — all 11 seen"], "string"),
  Col("+ nested swarms", ["11 (+100 inside harnesses)", "11 (+ up to 100 nested)", "Same (sub-agents hidden)", "100 sub-agent outputs → 10 branches", "Up to ~100x", "Blind — only 11 of 111 visible"], "string")
])

verdict = Callout("warning", "The gap is visibility, not process count", "11 processes is fine. The problem is that 100 of the 111 agents are invisible to the console, so failure routing, ownership, and cleanup all go coarse or unmanaged.")
```

## What Noodlecup's current design does vs. doesn't do

| Concern | Current design | At 111 agents |
|---|---|---|
| Instance isolation | Profiles + worktrees | Works — 11 isolated instances |
| Conductor coordination | Routes hand-offs | Works but context-bloated at 10 workers |
| Sub-agent visibility | Black box (stance A) | **Fails** — 100 agents unseen |
| Failure routing | To owning instance | Coarse — can't reach sub-agents |
| Worktree cleanup | Noodlecup GC | **Ambiguous** — harness owns nested worktrees |
| Merge/conflict | Detect + route | Overwhelmed by 100-agent output |
| Cost control | None yet | **No brake** — ~100x spend unbounded |

## What would actually make this work

1. **Pick the sub-agent stance deliberately.** At this scale, black-box (A)
   means the Conductor is steering 11 pawns that each contain a hidden 10-agent
   army. If we want real control, we need Option B (bridge harness internals) or
   Option C (disable native sub-agents, make Noodlecup instances the only
   delegation layer). **Recommendation: for swarms, prefer C** — let Noodlecup's
   instances be the swarm, not a wrapper around someone else's.

2. **One orchestration layer, not two.** If the user wants 100 parallel workers,
   express them as 100 Noodlecup instances (100 profiles + worktrees), not 10
   instances each hiding 10. Then the Conductor sees and routes all 100. This is
   the cleanest answer: **flatten the hierarchy into Noodlecup's own layer.**

3. **Cap and budget.** A "swarm" command needs a hard ceiling: max concurrent
   instances, max tokens per run, max worktree disk. Without it, 111 agents is a
   footgun. This is a missing feature, not a tuning detail.

4. **Stagger and schedule.** 11 (or 111) simultaneous processes exceed sane host
   limits. The Conductor should schedule in waves (e.g. 3–4 concurrent workers),
   reusing worktrees and respecting per-host concurrency limits — which is what
   the worktree pool and concurrency-limit concepts are for.

5. **Merge strategy before dispatch.** Decide branch topology up front (each
   worker on its own branch off main, sequential integration) so the Conductor
   knows how results combine *before* 10 agents write code. Don't discover the
   merge plan after the fact.

## The honest answer

**At 11 instances:** the design works. It's the intended shape — isolated
profiles, worktrees, a Conductor routing hand-offs. Friction is Conductor context
growth, worktree disk, and process count, all solvable with caching, GC, and
scheduling.

**At 111 (with nested swarms):** the design does *not* cleanly work, because two
uncoordinated delegation layers stack. The console controls 11 and is blind to
100. Failure routing, ownership, cleanup, and merge all degrade. The fix is not
to bridge 100 hidden sub-agents — it's to **not nest**: express the swarm as
Noodlecup instances so there is one orchestration layer the Conductor actually
controls, plus hard caps and staggered scheduling so the host and budget survive.

This scenario is a strong argument for making **Noodlecup's instances the unit of
swarm** (stance C by default for multi-agent work), rather than wrapping harness
swarms we can't see into.