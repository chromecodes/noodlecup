# Remote Developer Problem — Multiple Devs, One Feature, One Branch

> Concept theory / brainstorm. No code. Works through the scaling-10-developers
> scenario's sharpest case: several developers each running agents, all working
> on the *same feature*, and how branch strategy changes the whole flow.
> Cross-references git-scaling-ground-level.md, scenario-matrix.md (R5/R6),
> scaling-10-developers.md.

## The question, made concrete

Three developers — Ana, Ben, Cole — each run Noodlecup on their own machine
(Model A: local consoles, shared git remote). They're all told: "build the
notifications feature." Each spawns agents. The question is: **what branch
topology do they use, and how does that change everything downstream?**

There are only a few real topologies, and each produces a different flow. Let's
enumerate them, because the answer to "how does it affect the flow" is entirely
determined by which one we pick.

## The topology options

```openui-lang
root = Stack([
  intro,
  diagram
])

intro = Callout("info", "Branch topology determines the whole flow", "Same feature, same remote, three devs with agents. The branch strategy decides coordination, conflicts, review, and integration — before any agent writes code.")

diagram = Diagram("flowchart TD\n  M[main]\n  T1[T1: shared feature branch]\n  T2[T2: per-dev branches]\n  T3[T3: per-agent branches]\n  M --> T1\n  M --> T2\n  M --> T3")
```

### T1 — One shared feature branch (all three devs + agents push to `feature/notifications`)

Everyone and every agent commits to the same branch.

- **Flow:** maximally shared, maximally concurrent. Agents from three machines
  push to one ref.
- **What breaks:** this is the worst case for git. Concurrent pushes to the
  *same ref* force non-fast-forward updates and force-pushes or rebase chains.
  Three devs' agents each committing means a constant "pull --rebase, resolve,
  push" loop. Noodlecup's failure-routing can't cleanly own a branch that three
  humans' agents all write. Review is impossible — there's no boundary around
  "Ana's change."
- **Verdict:** breaks ownership, review, and failure routing. Reject as default.

### T2 — Per-developer branches (`ana/notifications`, `ben/notifications`, `cole/notifications`)

Each dev works on their own branch; agents live under the dev's branch. Integration
happens when devs merge their branches to main (or to a shared feature branch).

- **Flow:** isolated per dev, coordinated at merge time. Each dev's Noodlecup
  owns its branch; agents inside it are that dev's responsibility.
- **What works:** ownership is clean (branch ↔ dev ↔ agents). Failure routing
  works (a failed check bounces to the dev who owns the branch). Review has a
  boundary (one PR per dev).
- **What breaks:** the three devs can drift — Ana rewrites the schema, Ben builds
  on the old one, and the conflict surfaces only at merge, when it's expensive.
  "Same feature" becomes "three incompatible halves." Coordination is deferred to
  the merge, which is exactly where semantic conflicts hide.
- **Verdict:** workable, but drift is the risk. Needs a shared contract up front.

### T3 — Per-agent branches (each agent gets its own branch, even within a dev)

Finer than T2: within Ana's work, her Planner/Worker/Reviewer agents each get a
branch (from git-scaling-ground-level.md, worktree-per-agent already implies a
branch per agent).

- **Flow:** maximum isolation, maximum parallelism. Ana's worker and Ben's worker
  are on different branches; integration is a tree of merges.
- **What works:** finest-grained failure routing (a bad change bounces to the
  specific agent's branch). Best parallelism.
- **What breaks:** merge explosion. Ana's 3 agent-branches + Ben's 3 + Cole's 3 =
  9 branches to reconcile for one feature. The merge tree is complex, and
  cross-dev merges (Ana's agent-branch needs Ben's agent-branch) cross the
  human boundary. Ownership is clear but the *topology* is a graph, not a line.
- **Verdict:** powerful but heavy. Right for large features, wrong for small ones.

## How each topology affects the flow — the dimensions that matter

```openui-lang
root = Stack([
  table,
  note
])

table = Table([
  Col("Flow aspect", ["Ownership", "Failure routing", "Review boundary", "Conflict timing", "Parallelism", "Coordination overhead", "Merge complexity"], "string"),
  Col("T1 shared branch", ["Broken — 3 writers", "Broken — no owner", "None", "Immediate but constant", "Low (serialized by ref)", "High (constant rebase)", "Low count, high churn"], "string"),
  Col("T2 per-dev branch", ["Clean — dev owns", "Works — dev bounces", "1 PR per dev", "Deferred to merge (drift)", "Medium", "Medium (contract + merge)", "3 branches"], "string"),
  Col("T3 per-agent branch", ["Finest — agent owns", "Finest — agent bounces", "Per-agent or per-dev", "Deferred, cross-dev", "High", "High (merge tree)", "9+ branches"], "string")
])

note = TextContent("T2 is the sweet spot for most features: clean ownership and review, with drift managed by an up-front contract. T3 for large features that need agent-level parallelism. T1 is never the default.")
```

## The real problem isn't branches — it's the shared contract

Here's the brainstorm's core insight: **the branch topology is the easy part.**
Git handles T2 and T3 fine (ground-level measurements confirmed worktrees and
branches are cheap and safe). The hard problem the "same feature, multiple devs"
case exposes is that **the devs and their agents need a shared understanding of
what they're building before they diverge.**

If Ana's agent and Ben's agent both "build notifications" from their own
interpretation, they produce incompatible code, and no branch strategy fixes
that. The branches just decide *when* the incompatibility surfaces (T1: fast and
painful; T2/T3: slow and expensive).

So the flow needs a **coordination layer above the branches**:

1. **A shared spec/contract** — the feature is defined once (the plan from the
   multi-agent-orchestration.md Planner role, but shared across devs), and each
   dev's agents build to it. This is the artifact that prevents drift.
2. **Interface boundaries** — the feature is split so Ana owns the API, Ben owns
   the storage, Cole owns the UI, with agreed interfaces between them. Then their
   branches touch different files and merge cleanly.
3. **Integration points** — agreed moments (or automated checks) where the
   branches are validated against each other, so drift is caught early, not at
   the final merge.

## How Noodlecup fits (concept-level)

Noodlecup currently models *one dev's* agents (profiles, worktrees, threads). The
remote-dev case needs it to also model the **shared feature** that spans devs:

- **A feature/project object** that multiple devs' Noodlecup instances reference.
  But this is host-local SQLite (Model A) — so the shared feature state has to
  live somewhere shared: the git repo itself (a spec file, a contract doc), or a
  future shared store (Model B / teams tier).
- **Contract-aware hand-offs** — if Ana's agent produces the API spec, Ben's
  agent consumes it. Noodlecup could treat the spec as a first-class artifact
  that flows between devs' instances (via the git repo or a shared channel).
- **Cross-dev failure routing** — if Ben's branch fails because Ana's interface
  changed, the failure should notify *Ana*, not just Ben. This needs a
  cross-host messaging model (open question from scaling-10-developers.md #14).

This is the teams-layer gap again, now concrete: **Noodlecup's single-dev model
has no representation of "the shared feature other devs are building."**

## The brainstorm's tentative position

For concept theory, the leaning is:

- **Default topology: T2 (per-dev branches)** with a **shared contract up front.**
  Clean ownership, workable review, drift managed by the contract.
- **Escalate to T3 (per-agent branches)** only for large features where
  agent-level parallelism pays for the merge complexity.
- **Never T1** as a default — it destroys ownership and review.
- **The coordination layer matters more than the branch choice.** A shared spec +
  interface boundaries + integration checks prevent the conflicts that no branch
  strategy can fix after the fact.
- **Noodlecup needs a "shared feature" concept** that spans devs — the first
  concrete pull toward the teams tier (Model B), even if it's just a spec file in
  the repo for now.

## Open questions added (kept for the grill session)

25. **Default topology:** is T2 (per-dev branch + shared contract) the right
    default, or does the answer depend on feature size?
26. **Shared contract mechanism:** where does the cross-dev spec live — a file in
    the repo, a Noodlecup artifact, or a future shared store? How is it kept
    current as devs diverge?
27. **Interface boundaries:** does Noodlecup help devs split a feature into
    interface-aligned slices, or is that purely a human/team decision?
28. **Cross-dev failure notification:** when one dev's branch breaks due to
    another's change, how does the failure reach the other dev's console?
29. **Drift detection:** can Noodlecup detect that two devs' agents are building
    incompatible things *before* merge (e.g. by comparing against the contract)?
30. **Feature-object modeling:** what is the "shared feature" object in
    Noodlecup's data model, given host-local state? (Bridges to teams tier.)

---

*Parked for grill-me session: #21–#24 (git ground-level questions) plus these
#25–#30. Concept theory only — no implementation decisions yet.*