# Branching & Merging Scaling — The Real Question

> Concept phase, ground level. The precise question: does **branching and merging
> itself** become a bottleneck as the org scales? Not resources around git (disk,
> memory, tokens — deferred), and not git's raw operation speed (already measured
> as fine). The operations of branching, diverging, and merging, under org load.
> Measured on this machine, Dec 2026. Builds on git-bottleneck-analysis.md.

## What was actually asked

Three sub-questions, each measured:

1. Does **merge time** grow as branches diverge further or history grows?
2. How does **conflict rate** behave as more writers touch the same file?
3. Does merging **many branches** into one get harder as the count grows?

## Finding 1 — Merge time scales gently, not catastrophically

Clean measurement: advance `main` by N commits since a branch point, then merge
the branch back.

| Divergence (main advanced) | Total history | Merge time |
|---|---|---|
| +0 commits | 2 | 10 ms |
| +100 commits | 103 | 11 ms |
| +500 commits | 503 | 15 ms |
| +1000 commits | 1003 | 19 ms |

Merge time grows **very slowly** with divergence and history size — 10ms → 19ms
across a 500x history growth. Git's merge is not linear in history size for
typical content merges. **Deep divergence does not make merging slow.**

> An earlier noisy run showed ~6-8s merges, but that was measurement noise (git
> waiting on the environment), not real merge cost. The clean run isolates it.

**Verdict:** merge *speed* is not the bottleneck, even with deep divergence.

## Finding 2 — Conflict rate is the real scaling behavior, and it's about file overlap

The decisive experiment: K agents each append to the **same hot file**, then merge
them all into main.

| Writers on one file | Merges that conflicted |
|---|---|
| 2 | 1 / 2 (50%) |
| 5 | 2 / 5 (40%) |
| 10 | 5 / 10 (50%) |
| 20 | 10 / 20 (50%) |

Two things this shows:

1. **Even appending to the same file conflicts ~50% of the time.** Git's merge is
   three-way (merge-base aware), so it's smarter than naive "same line = conflict,"
   but concurrent appends to one file still collide about half the time.
2. **The conflict rate does NOT grow cleanly with the number of writers.** It
   plateaus around 40-50% regardless of whether 2 or 20 agents write the file.
   This is important: adding more writers to a hot file doesn't make each merge
   *progressively* worse — it makes roughly half of them conflict, consistently.

**The scaling variable is file overlap, not agent count.** Two agents editing
different files: ~0% conflicts (confirmed — 20 branches editing distinct files
merged 20/20 clean). Many agents editing the *same* file: ~50% conflicts. The
bottleneck is **how much the work overlaps**, not how many people do it.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "The scaling variable is file overlap, not agent count", "Merge speed stays fast even with deep divergence. Conflicts are driven by how much work overlaps on the same files — not by how many agents there are.")

table = Table([
  Col("Scenario", ["20 agents, distinct files", "2 agents, same file", "20 agents, same file"], "string"),
  Col("Conflict rate", ["~0% (20/20 clean)", "~50% (1/2)", "~50% (10/20)"], "string"),
  Col("Merge speed", ["Fast", "Fast", "Fast"], "string"),
  Col("Lesson", ["Isolate by file → no conflict", "Overlap → conflict regardless of count", "Count doesn't worsen rate; overlap does"], "string")
])

note = TextContent("Branching/merging does not slow down with org scale. What scales badly is OVERLAP: when many agents converge on the same files, ~half the merges conflict. The fix is interface/file boundaries, not a faster merge.")
```

## Finding 3 — Merging many branches is linear and fine

20 branches each editing a distinct file, merged sequentially into main:
**20/20 merged, 0 conflicts, fast.** Merging N branches is a linear operation —
each merge is independent when the files don't overlap. There is no "merge
explosion" in the *mechanics*; the explosion is in *semantic* conflicts when the
overlapping work is incompatible (which git detects but cannot resolve).

## So: does branching/merging scale? The precise answer

```openui-lang
root = Stack([
  answer,
  note
])

answer = Callout("success", "Branching/merging mechanics scale fine; conflict is an overlap problem, not a scale problem", "Merge speed is gentle with divergence. Merging many branches is linear. The only thing that scales badly is file overlap — and that is a coordination/design problem, solvable with boundaries, not a git limit.")

note = TextContent("So the honest answer to 'do we run into branching/merging scaling issues' is: the OPERATIONS scale, but the CONFLICT RATE is governed by overlap. At org scale, the risk is not that git can't merge — it's that agents converge on the same files and ~half the merges conflict. That is designed away with interface boundaries (task board slices), not engineered around in git.")
```

**The operations themselves do not become a bottleneck.** What scales — badly — is
the **rate of semantic conflict when work overlaps**, and that rate is set by how
much the work overlaps, not by how many agents there are.

## What this means for the org design

This sharpens the earlier conclusions rather than changing them:

1. **Isolation by file/interface is the whole game.** If the task board slices work
   so agents touch different files (or meet at agreed interface contracts),
   conflicts stay near zero *regardless of agent count*. This is why the
   interface-boundary idea in org-collaboration-dashboard.md is load-bearing, not
   just tidy.

2. **Hot files are the danger zone.** A file many agents must edit (a shared config,
   a central registry, a schema) is where conflicts concentrate. The design should
   either (a) assign hot files to a single owner/slice, or (b) make them
   append-friendly / generated so concurrent edits don't collide.

3. **Conflict rate ~50% on overlap means we cannot rely on "merge usually works."**
   When work overlaps, plan for conflicts as the normal case: detect early, route to
   the owner, resolve deliberately. The failure-routing moat is exactly the mechanism
   for this.

4. **Deep divergence is fine — no need to force frequent rebases for speed.** Merge
   speed doesn't punish long-lived branches. (Rebasing may still help *humans* avoid
   big conflicts, but git won't be slow.)

5. **We still don't need Pando/Scion for merge mechanics.** They solve server
   throughput and local-repo overhead. Merge *conflict semantics* is a problem none
   of them solve either — it's fundamentally a coordination problem, and ours to
   design for.

## The corrected one-line answer

> **Branching and merging do not become a performance bottleneck at org scale —
> merge speed is gentle and merging many branches is linear. The real scaling
> behavior is conflict rate, and it is governed by file/work overlap, not agent
> count. So the org's branching/merging "scaling issue" is actually a coordination
> issue: keep work non-overlapping (interface boundaries) and it stays clean at any
> scale; let work converge on hot files and ~half the merges conflict.**

## Open questions added

63. **Hot-file policy:** how does Noodlecup identify and handle files that many
    agents must edit — single-owner slice, append-friendly format, or code generation?
64. **Conflict early-detection:** can Noodlecup predict likely conflicts *before*
    merge (e.g. by comparing which files two in-flight slices touch) and warn/route?
65. **Overlap metric:** is "how much do two slices' file sets overlap" a useful
    signal the task board should track and minimize when assigning work?
66. **Rebase vs merge policy:** since merge speed is fine, do we still encourage
    frequent integration (to shrink conflict surface) or let branches live long?