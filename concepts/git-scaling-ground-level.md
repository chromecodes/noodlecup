# Git Scaling — Ground-Level Measurements

> Concept phase, ground level. Before designing anything, measure what Git
> actually costs and where it actually breaks under agent-scale use. All numbers
> below are measured on this machine (Dec 2026), not quoted from the Pando/Scion
> posts. Cross-references research-pando-scion.md and scenario-matrix.md.

## Why start here

Every Noodlecup scenario rests on **git worktree per agent**. If worktrees are
cheap and safe at our scale, the substrate is settled and we move up the stack.
If they're expensive or racy, the whole design needs rethinking first. So:
measure, don't assume.

## What was measured

A scratch repo (500-line file + 200-line file), then scaled: 10 → 20 worktrees,
200 branches, concurrent commits, concurrent pushes, cleanup.

## Finding 1 — Worktrees are cheap because they share the object store

| Measurement | Result |
|---|---|
| Base repo `.git` | ~436 KB |
| Each worktree's working files | ~36 KB |
| 10 worktrees total footprint | ~796 KB |
| After 20 worktrees + 200 branches + commits | `.git` = 1.8 MB |

**A worktree is NOT a clone.** It's a pointer (`gitdir: .../.git/worktrees/wt-N`)
into the shared object store. 10 worktrees cost roughly the working files only —
the history is stored once. This is the single most important fact: **worktree-per-
agent is disk-cheap at the git layer.** The Pando/Scion disk horror (100 GB
histories, 25 GB working copies) is about *one giant monorepo*, not about
worktree count.

> **Implication:** for a normal-sized project, 10–100 worktrees is a non-issue at
> the git level. The disk wall we feared in scaling-11-agents.md is really the
> **dependency dirs** (node_modules, .venv), not git. See Finding 5.

## Finding 2 — Worktree operations are fast

| Operation | Time |
|---|---|
| `git worktree add` (cold checkout) | ~9 ms |
| `git status` in a worktree | ~3 ms |
| `git worktree remove` ×20 | ~45 ms total |
| `git gc --aggressive` | ~50 ms |

Checkout, status, and cleanup are all milliseconds. Spawning and tearing down an
agent's worktree is essentially free **at the git layer**. Setup-script cost
(deps) dominates, not git.

## Finding 3 — Branch isolation is real and clean

Each worktree sits on its own branch (`agent-1`, `agent-5`, ...). Concurrent
commits from different worktrees landed independently with no cross-talk:

```
6d1e3be w1 commit
7cfd102 w5 commit
f8a1472 initial
```

10 worktrees each committing to their own branch simultaneously produced 10
clean, separate commits. **Git's worktree isolation works exactly as advertised.**

## Finding 4 — Concurrent writes to the shared object store are SAFE

This was the biggest risk assumption, and it held. 10 worktrees committing
simultaneously to the *same* `.git/objects`:

- All 10 commits landed (verified by count).
- `git fsck --connectivity-only` passed clean — no corruption.
- 10 parallel `git log` reads across worktrees: no lock errors.

Git's object store is content-addressed and append-only; concurrent writers add
distinct objects without stepping on each other. **We do not need a Pando-style
custom backend for correctness at this scale.** Git's built-in locking handles it.

## Finding 5 — Where Git actually starts to hurt (the real scaling issues)

The primitives are fine. The scaling problems are one layer up, and they're the
ones worth solving:

### 5a. Dependency dirs, not git, are the disk cost
A worktree's *git* footprint is tiny, but a fresh worktree lacks `node_modules`,
`.venv`, build artifacts. `npm install` per worktree is the real GBs and the real
minutes. **This is the #1 ground-level scaling issue.** (Matches Conductor's
"setup scripts are mandatory" lesson and the worktree-pool concept.)

### 5b. Branch proliferation is a *management* problem, not a perf problem
200 branches: `git branch` listing ~4 ms, `git log --all` fast, `gc` fast. Git
doesn't slow down. But *humans and tooling* lose track: which branch owns which
agent's work, which are stale, which are merged. The cost is cognitive and
operational, not computational. Noodlecup must track branch↔agent↔thread
ownership so the forest stays navigable.

### 5c. Concurrent pushes to a shared remote — the real contention point
10 worktrees each pushing a different branch to one bare remote: all 10 landed
clean here (different branches = no conflict). **But** this is exactly where
Pando/Scion problems appear at scale: many agents pushing, merges between
branches, and the remote becoming the coordination bottleneck. At 10 devs × N
agents (scaling-10-developers.md), push/merge contention on the remote is the
first genuine wall. Git handles *different-branch* pushes fine; it's *same-branch*
merges and remote load that bite.

### 5d. The object store is shared, so cleanup must be coordinated
Removing a worktree is fast, but the shared object store accumulates. With many
short-lived agent worktrees, `git gc` / `worktree prune` / reflog expiry become
housekeeping Noodlecup should automate, or the repo slowly bloats with
unreachable objects from dead branches.

## What this settles for the design

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("success", "Git worktrees are settled at our scale", "Cheap (shared object store), fast (ms), isolated (per-branch), and safe under concurrent writes. No custom VCS needed. The real scaling issues are one layer up.")

table = Table([
  Col("Concern", ["Worktree disk (git)", "Worktree disk (deps)", "Checkout/cleanup speed", "Branch isolation", "Concurrent writes", "Branch proliferation", "Remote push/merge", "Repo housekeeping"], "string"),
  Col("Measured / verdict", ["Tiny — shared store", "THE cost — node_modules per wt", "Milliseconds", "Clean per branch", "Safe, fsck clean", "Fast but unmanageable", "Real contention at scale", "Needs automation"], "string"),
  Col("Action", ["None", "Dep cache + setup scripts", "None", "None", "None", "Ownership tracking", "Merge strategy + remote mgmt", "Auto gc/prune"], "string")
])

note = TextContent("The substrate is Git worktrees, and it holds. Design effort goes to: (1) dependency caching + setup scripts, (2) branch<->agent ownership tracking, (3) a merge/remote strategy, (4) automated housekeeping. Not to a custom VCS.")
```

## The scaling issues to solve, in order

Ground level means solving the cheapest, most-certain problems first:

1. **Dependency caching + worktree setup** — the dominant real cost. A shared
   dep cache (or pnpm/npm content-addressable store) so 10 worktrees don't each
   re-download `node_modules`. Plus per-workspace setup scripts (Conductor lesson).
   *This is the first thing to build and benchmark.*

2. **Worktree lifecycle management** — create on spawn, reuse across threads
   where safe, remove + prune on completion. The worktree-pool concept (keep
   ready worktrees warm) fits here.

3. **Branch↔agent↔thread ownership tracking** — Noodlecup records which branch
   belongs to which agent/thread so the branch forest stays navigable and
   failure-routing knows who owns what. This is a Noodlecup DB concern, not git.

4. **Housekeeping automation** — periodic `git worktree prune`, `git gc`, reflog
   expiry so dead agent branches don't bloat the shared object store.

5. **Merge/remote strategy** — decide branch topology (each agent on its own
   branch off main, sequential integration) and how/when branches integrate,
   before agents start writing. Defer heavy remote-scale concerns (Pando territory)
   until actually hit.

## What we explicitly do NOT need (yet)

- **A custom VCS.** Git worktrees are correct and fast at our scale. Pando/Scion
  solve problems that appear at *their* scale (tens of thousands of engineers,
  100 GB monorepos). We measure, and revisit only when our own numbers say so.
- **A distributed object store.** The shared `.git/objects` handled concurrent
  writes cleanly. No coordination layer needed for correctness.
- **Remote-scale engineering now.** Different-branch pushes worked fine at 10.
  Design the merge strategy, but don't build a Pando.

## Measurement reproducibility

All numbers from a scratch repo at `/tmp/git-scaling-test` (git 2.x, this host).
Method: `git worktree add` ×10/×20, concurrent `git commit`/`git push` in
background, `git fsck --connectivity-only`, `du -sh`, `time`. Re-run anytime to
confirm on different hardware or repo sizes.

## Open questions added

21. **Dependency cache strategy:** npm/pnpm content-addressable store, a shared
    `node_modules` symlink, or a per-workspace cache dir? Benchmark each.
22. **Worktree reuse policy:** can two threads share one worktree, or is it
    strictly one-worktree-per-thread? (Affects isolation vs efficiency.)
23. **Housekeeping cadence:** when to prune/gc so live agents aren't disturbed
    by a gc mid-operation?
24. **Branch naming + ownership schema:** how Noodlecup maps branch↔agent↔thread
    in its DB so failure routing and cleanup are reliable.