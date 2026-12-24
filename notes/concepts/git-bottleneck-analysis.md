# When Does Git Become the Bottleneck? — Measured Org-Scaling Limits

> Concept phase, ground level. The question: at what point, and on what axis, does
> git become the bottleneck as the org scales? Answered by measurement, not
> theory. Builds on git-scaling-ground-level.md (which showed worktrees are cheap
> and safe at small scale) and pushes toward the breaking point. All numbers
> measured on this machine, Dec 2026.

## The method

A realistic seed repo (200 files, multiple commits), pushed to a bare remote. Then
each suspected bottleneck axis was pushed toward its limit:

1. **Ref count** — branches up to 10,401.
2. **Same-branch concurrent push** — 10–20 clones pushing to one branch.
3. **Worktree count** — 50 worktrees.
4. **Object accumulation** — deleting 2,000 branches, measuring bloat and gc.

## Finding 1 — Ref/branch count is NOT the bottleneck (until absurd scale)

At **10,401 branches**, every core git operation stayed fast:

| Operation | Time at 10k branches |
|---|---|
| `git branch` (list all refs) | 66 ms |
| `git log --all --oneline` | 41 ms |
| `git fetch` (advertise 10k refs) | 89 ms |
| `git push` (negotiate vs 10k refs) | 60 ms |
| `git status` | 3 ms |

Creating 10k branches took ~4 seconds (parallelized). Git handles tens of
thousands of refs without complaint. **Branch proliferation will not bottleneck
the org at any realistic scale** — the cost is human/tooling navigation
(a management problem), not git performance.

> **Verdict:** ref count is a non-issue for git itself. Noodlecup's job is
> ownership/navigation, not git performance.

## Finding 2 — Same-branch concurrent push IS the bottleneck (the real wall)

This is the decisive result. Ten separate clones, each one commit ahead of the
same `shared-feature` branch, pushing:

```
RESULT: 0 succeeded, 10 rejected out of 10 concurrent same-branch pushes
```

**Every single push was rejected** as non-fast-forward. Git's model is: a branch
ref can only move forward from the tip the client last saw. When two writers
diverge from the same tip, the second push is rejected and must pull-rebase-push.

What this means for the org:

- **Different branches = fine.** 10 agents each on their own branch push
  simultaneously with zero conflict (confirmed in the ground-level doc).
- **Same branch = a serialization point.** If multiple agents/devs push to one
  shared branch, they form a **convoy**: each push waits for the previous to land,
  then rebases. At N concurrent writers to one branch, effective throughput drops
  and conflict-resolution cost grows.

**This is the git bottleneck.** It appears the moment the org decides to "work on
one shared branch" — which is exactly the T1 topology that
remote-dev-branch-flow.md already rejected. The measurement confirms *why* T1 is
wrong: it turns git into a serialized queue with a rebase tax on every push.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("error", "Same-branch concurrent push is the wall", "10 clones pushing to one shared branch: 0 succeeded, 10 rejected. Git serializes same-branch writes and charges a rebase tax. This is the org-scaling bottleneck.")

table = Table([
  Col("Pattern", ["Many agents, many branches", "Many agents, one shared branch"], "string"),
  Col("Push result", ["All succeed, no conflict", "0/10 succeed — all rejected"], "string"),
  Col("Throughput", ["Parallel, linear", "Serialized convoy + rebase tax"], "string"),
  Col("Org implication", ["Scale agents freely", "Cap writers per branch, or serialize"], "string")
])

note = TextContent("The bottleneck is not a git limit to engineer around — it is a design choice. Per-branch isolation (T2/T3) avoids it entirely. A shared branch (T1) hits it immediately. The fix is topology, not a faster git.")
```

## Finding 3 — Worktree count scales, but deps dominate disk

50 worktrees created in **541 ms**; `git worktree list` in 3 ms. The git layer is
cheap. But the 50 checkouts consumed **40 MB** of working files — and that's a
tiny repo with *no dependencies*.

In a real project, each worktree's `node_modules`/`.venv` is the real cost (often
100s of MB each). So the disk bottleneck is **dependencies per worktree**, not git.
This confirms the ground-level doc's finding #1: the wall is dep installs, and the
fix is a shared dependency cache + worktree reuse.

> **Verdict:** worktree *count* is fine for git. Worktree *disk* is bounded by
> dependency duplication, solved by caching, not by git changes.

## Finding 4 — Object accumulation is real but recoverable

After deleting 2,000 branches, the object store stayed large (70 MB) until `git gc`
ran, which reclaimed it down to 37 MB — but **gc took 5.2 seconds** on this small
repo. On a large monorepo, gc is minutes to hours.

Implications:
- Short-lived agent branches leave unreachable objects that accumulate.
- Periodic `gc` is required, but it's expensive and can't run constantly.
- This is a **housekeeping** bottleneck, not a throughput bottleneck — it degrades
  over time, not at peak load.

> **Verdict:** automate prune/gc on a schedule (ground-level doc finding 5d). Not
> a scaling wall, but a maintenance tax that grows with agent churn.

## The answer: where and when git bottlenecks the org

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Git bottlenecks on ONE axis: same-branch write contention", "Ref count, worktree count, and checkout speed all scale fine. The single real bottleneck is concurrent writes to a shared branch — and it is a design choice, not a git limit.")

table = Table([
  Col("Axis", ["Ref/branch count", "Same-branch concurrent push", "Worktree count", "Worktree disk (deps)", "Object accumulation", "Checkout/fetch speed"], "string"),
  Col("Bottleneck?", ["No — 10k refs fine", "YES — 0/10 pushes succeed", "No — 50 wts in 0.5s", "Yes, but deps not git", "Yes, but recoverable", "No — ms at scale"], "string"),
  Col("When it appears", ["Never at realistic scale", "Immediately, on a shared branch", "Never for git; deps limit it", "With agent count × dep size", "Over time, with churn", "Never"], "string"),
  Col("Fix", ["Navigation/ownership (Noodlecup)", "Topology: per-branch isolation", "Dep cache + reuse", "Shared dep cache", "Scheduled gc/prune", "None needed"], "string")
])

note = TextContent("The org scales on git as long as every writer has its own branch. The bottleneck arrives only when the org converges on a shared branch — which is a coordination/design failure, not a git failure. Noodlecup's job is to keep the org on isolated branches and manage the integration, not to make git faster.")
```

## The org-scaling trajectory

Tracing it over org growth:

1. **1–3 devs, few agents, per-branch:** no bottleneck. Git is invisible.
2. **More agents, still per-branch:** still no git bottleneck. Dep disk and
   worktree management grow, but git holds.
3. **Org decides to integrate on a shared branch:** **bottleneck appears here.**
   Concurrent pushes to one branch serialize and reject. This is the first real
   wall.
4. **Heavy branch churn (many short-lived agent branches):** object accumulation
   and gc tax grow — a maintenance bottleneck, not throughput.
5. **Very large monorepo (Pando/Scion territory):** fetch/clone data volume and
   gc time become genuine infrastructure problems. Not our scale yet.

**The org hits the git bottleneck at step 3 — the moment it tries to write to a
shared branch concurrently.** Everything before that is fine; everything after
step 3 is about integration design, not git speed.

## What this means for the design

The bottleneck is **topology, not tooling.** The design rules that follow:

1. **Never let the org converge on a shared write branch.** Per-branch isolation
   (T2/T3 from remote-dev-branch-flow.md) is not just cleaner — it's what keeps
   git off the critical path. This is now a *measured* requirement, not a
   preference.
2. **The integration point is the contended resource.** When branches merge, that
   is where contention lives. Design integration (merge strategy, the task board's
   interface boundaries) to serialize *integration*, not to serialize *writing*.
3. **Dependency caching is the first real scaling work** (disk, not git).
4. **Housekeeping (gc/prune) must be automated** so churn doesn't degrade the repo
   over time.
5. **Don't build a faster git.** Pando/Scion solve problems at *their* scale. At
   org-of-developers scale, correct topology makes git a non-issue. Revisit only
   when our own numbers say so.

## Open questions added

55. **Integration serialization:** when branches merge, what serializes the merge
    (a queue, the task board, a human)? This is the contended point by design.
56. **Branch lifetime policy:** how long do agent branches live before merge/close,
    to bound object accumulation and keep the branch forest navigable?
57. **Dep cache mechanism:** shared content-addressable store vs symlinked
    node_modules vs per-workspace cache — benchmark for the disk bottleneck.
58. **gc scheduling:** when can gc/prune run without disturbing live agents, and
    how often, given the churn rate?
59. **Shared-branch guardrail:** should Noodlecup actively prevent/warn when two
    agents are assigned to push the same branch, since that's the measured failure?