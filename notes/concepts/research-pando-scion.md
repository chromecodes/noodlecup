# Research — OpenAI Pando & Anthropic Scion

> Source: OpenAI "Scaling Git at OpenAI" (Nov 2, 2026) and Anthropic "Redesigning
> source control" (Oct 13, 2026). Both describe the source-control backends each
> company built *because* agentic coding broke human-scale Git. Relevant to
> Noodlecup because our worktree-per-agent model and failure-routing loops sit
> exactly on top of this layer.

## What they are

| | **Pando** (OpenAI) | **Scion** (Anthropic) |
|---|---|---|
| What | A new **backend** for Git repositories | An **in-house VCS** replacing Git entirely |
| Git compatibility | Keeps the Git protocol + client | Diverges from Git; new client (`scn`) + protocols |
| Problem solved | Concurrent pushes to many branches; massive read fan-out | 30k merges/day; 25M checkouts/day; 100 GB history |
| Approach | Relaxed consistency (causal), reusable packfiles, blob+metadata store | Changesets in a WAL, server-side commits, sparse/virtualized checkouts |
| Status | Powers all OpenAI monorepo dev | Monorepo fully migrated in 5 months |
| Built in | Rust, greenfield | Built *by Claude* |

The trigger is identical at both companies: **agents changed the scale of
development.** One engineer now has several changes ready for CI at once; each
push triggers several jobs fetching the same commit. Git's assumptions (offline
clients, full local copies, repo-wide consistency) stopped holding.

## Pando — scaling Git without leaving Git

OpenAI kept the Git client and protocol and rebuilt the backend. Two goals:
horizontally scalable **writes** (concurrent pushes to many branches) and
maximized **read throughput**.

Key design choices:
- **Per-branch independent coordination.** Unrelated branches update in
  parallel; no single ordering point for all writes. Trade-off: a reader
  viewing several branches may see them at different points in time.
- **Relaxed consistency (causal)** instead of repo-wide point-in-time snapshots.
- **Reusable packfiles.** The server reuses one pack across many clients instead
  of generating a unique pack per client — this is what makes reads cheap at
  scale (57 TB served in one hour, >99% from local disk cache).
- **Blob store + metadata store**, both horizontally scalable. A push stores the
  pack as an immutable blob; a "ref version" records the new tip + the pack +
  its dependencies.

They explicitly rejected two conventional designs: **3PC** (quorum coordination
puts latency on the push path) and a **shared WAL/manifest** (every push, even
to unrelated branches, contends on one compare-and-swap).

Results: median push latency cut ~5x (~80% reduction), ~1 PB of Git data/day on
a handful of CPU cores, merge reliability improved. Notably, OpenAI used agents
extensively to build it (Lean + TLA+ formalization via GPT-6 Astra, continuous
sessions running hundreds of hours, 24/7 red-teaming) — and is **exploring ways
to share Pando with users**, including for "workloads where large numbers of
agents need to collaborate on a shared Git repository."

## Scion — replacing Git for agent scale

Anthropic concluded Git's decentralization was actively hurting them: nearly all
clients are agents and jobs that are **online by definition**, so the
full-local-copy model was pure overhead. Their principles:

- **Clients are always online** — fetch what you need, no full clone.
- **Client-server asymmetry** — the server does history/blame/merge/rebase; the
  client keeps a bounded cache and a working copy.
- **Everything via API** — CI jobs and tools query source control without a
  local repo at all.
- **Horizontally scalable, no full materialized copy anywhere** — no packfiles,
  no repo maintenance.
- **Commits are cheap, incremental, lock-free** — server-side; cost scales with
  change size, not repo size. Refs are discouraged (global state = scaling
  problem).
- **Working copy optional, sparse by design** — sparse and virtualized checkouts;
  materialize files only when read.

Mechanism: the unit of work is a **changeset** (an entry in a write-ahead log)
storing changed files + content-addressed pointers to compressed contents in
blob storage. **Derived data** (blame, path history, commit-graph skip lists) is
computed recursively from parents, eagerly or lazily as needed. Servers are
essentially large caches over Spanner.

Their candid caveats: Scion is **not** a Git replacement for general use — it
only makes sense for enormous monorepos with tens of thousands of engineers or
swarms of agents, and Anthropic's token budget is unreplicable. They expect this
**class of problems to hit other companies in 6–12 months** and are sharing the
thinking so others can apply parts of it to Git.

## Why this matters for Noodlecup

These are the *substrate* problems one layer below us, and they validate and
complicate several of our design choices.

### 1. Our worktree model is the human-scale answer; agents may outgrow it

Noodlecup gives each agent a **git worktree** — a full local checkout. That is
exactly the model Pando and Scion are escaping at their scale. For a single
project with a handful of agents, worktrees are right (isolation, standard
tooling, agents keep their native Git workflow). But the research confirms the
pressure points we flagged in risks-and-open-questions.md:

- **Worktree disk cost** is real and grows with agent count.
- **Fresh worktrees lack deps** → setup scripts per agent.
- At high agent concurrency, **branch/merge contention** appears — the very
  thing Pando's per-branch coordination and Scion's lock-free changesets solve.

**Implication:** Noodlecup should stay Git-native (worktrees) for now, but design
the worktree layer so it could later sit on a scalable backend (Pando-style) or
an API-first VCS (Scion-style) without rearchitecting the agent model. The agent
abstraction (profile + worktree + event log) is already decoupled enough for
this.

### 2. "Agents collaborating on a shared repository" is literally Pando's next goal

OpenAI says they're exploring Pando for "workloads where large numbers of agents
need to collaborate on a shared Git repository." That is **our multi-agent
orchestration scenario** (Planner/Worker/Reviewer on one repo). It confirms the
problem is real and that the industry's answer is a smarter *server*, not a
smarter client. Noodlecup orchestrates agents; the merge/conflict problem below
us is being solved at the VCS layer. We should not try to solve semantic merges
ourselves — we should detect and route them.

### 3. Failure routing needs reliable branch/merge state

Our moat bounces failures to "the worker owning the branch." Both posts show
that at agent scale, **merge reliability and branch state are the fragile
parts** (OpenAI had reliability below 90% before Pando; Anthropic abandoned the
merge queue entirely because "a proper merge queue doesn't make much sense at
agent scale"). If our failure routing depends on clean branch state, it inherits
those fragilities. Anthropic's pivot to **post-merge and pre-deploy testing**
(instead of a global merge-queue lock) is a model: route failures based on
observed results, not on blocking a queue.

### 4. Anthropic's "derived data" mirrors our event-sourcing projections

Scion computes blame/path-history/commit-graph as **derived data** from
changesets, recursively, eagerly or lazily. That is structurally the same idea as
our **event-sourced thread log + projections/snapshots**: an append-only source
of truth (changesets / events) plus materialized views computed from it. Scion is
a working, large-scale instance of the pattern we're adopting for sessions. Their
lesson — make derived data additive, lazy-when-possible, and invisible to clients
— maps directly onto our snapshot strategy (open question #1).

### 5. Both were built by agents — a data point for our own build

Pando: agents wrote Lean/TLA+ proofs, ran continuous multi-hundred-hour sessions,
and red-teamed 24/7. Scion: "built by Claude," among their most-tested codebases,
with Claude finding optimizations that "would have taken an expert days or weeks."
This is evidence for Noodlecup's own thesis: agentic tools can build and harden
complex systems. It also warns that the *infrastructure* burden (source control,
CI) is what actually blocks agent productivity — the layer we sit on.

## What to take into planning

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "The layer below us is being rebuilt for agents", "Pando scales Git for concurrent agent pushes; Scion replaces Git for agent-scale monorepos. Both confirm worktree-per-agent has a ceiling and that merge/branch state is the fragile part.")

table = Table([
  Col("Their finding", ["Git breaks at agent scale", "Worktrees/local copies are the problem", "Merge reliability < 90% before fix", "Merge queues don't work at agent scale", "Derived data from an append-only log works at scale"], "string"),
  Col("Noodlecup implication", ["Worktree model is human-scale; design for a future scalable backend", "Keep agent abstraction decoupled from the VCS layer", "Failure routing must tolerate messy branch state", "Route on observed results (post-merge testing), not a blocking queue", "Validates event log + projections; make snapshots additive + lazy"], "string")
])

note = TextContent("Neither Pando nor Scion is something Noodlecup should build — they are infrastructure for tens of thousands of engineers. But both validate our event-sourcing design and warn that our worktree + failure-routing model will hit the same ceilings Anthropic and OpenAI hit, just at a smaller scale. Stay Git-native now; keep the door open to swap the substrate later.")
```

## Sources

- https://openai.com/index/scaling-git-at-openai/ (Nov 2, 2026)
- https://www.anthropic.com/research/redesigning-source-control (Oct 13, 2026)