# Where Does the Code Exist? — Breaking Down the Seven Steps

> Concept phase. Follow-up to open-source-workflow.md. The question "where does the
> code exist?" sounds trivial but is the crux: the answer changes at every step, and
> it determines whether the relay/resume mechanism works and whether "never break
> main" holds. This doc tracks the code's physical location through each step.
> Cross-references open-source-workflow.md, org-handoff-relay.md,
> git-scaling-ground-level.md, git-bottleneck-analysis.md, distribution-plan.md
> (Gap 2: execution substrate).

## Why this question matters more than it looks

"Where does the code exist" is really asking three things at once:

1. **Where is the working code** (the files an agent is editing) physically?
2. **Where is the committed code** (the durable history)?
3. **Who can see it** — and does it survive the operator leaving?

The answers differ per step, and conflating them is how designs break. In
particular, distribution-plan.md Gap 2 (execution substrate) is exactly this
question left unanswered: we assumed code lives in local worktrees, but the relay
requires it to be *reachable by other operators*. So tracking code location per step
exposes where the current assumptions hold and where they don't.

## The four places code can exist

Before the steps, name the locations:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Code exists in four distinct places", "Working tree, local object store, remote object store, and the agent's context/event log. They hold different copies with different durability and reachability.")

table = Table([
  Col("Location", ["1. Working tree (worktree)", "2. Local object store (.git)", "3. Remote object store (forge)", "4. Agent context / event log"], "string"),
  Col("What it is", ["The checked-out files an agent edits", "The local git history + objects", "The shared/published history on the forge", "The agent's prompt + the append-only event log"], "string"),
  Col("Durability", ["Volatile — lost if worktree removed", "Local — lost if host dies", "Durable — the source of truth", "Durable if committed to work state"], "string"),
  Col("Reachability", ["Only this host", "Only this host", "Everyone with repo access", "Whoever reads the work state"], "string")
])

note = TextContent("The working tree is volatile and host-local. The remote object store is the durable, shared source of truth. The gap between them — uncommitted work — is exactly what the relay must handle.")
```

The critical insight up front: **the working tree (where the agent edits) is
volatile and host-local, but the remote object store (the forge) is durable and
shared.** The whole design hinges on moving code from #1 into #3 safely, and the
relay hinges on #3 (and #4) being reachable by other operators.

## Code location through the seven steps

### Step 0 — the project exists

| Location | State |
|---|---|
| Working tree | Ana's main checkout (or none — bare) |
| Local object store | Ana's `.git` with the initial history |
| **Remote object store** | **The forge holds the canonical history** |
| Agent context | None yet |

**Code exists canonically on the forge.** Ana's local `.git` is a copy. This is the
baseline: the forge is the source of truth from the start.

### Step 1 — Cole joins (manifest)

| Location | State |
|---|---|
| Working tree | Cole has none yet |
| Local object store | Cole clones → gets a local copy |
| Remote object store | Unchanged (manifest entry is a commit) |
| Agent context | None |

**Cole's join is a clone.** Code now exists in Cole's local object store (a copy of
the forge's). The manifest entry is itself a commit, so it lives in the remote store
too. No new code is written yet.

### Step 2 — Cole's Noodlecup attaches

| Location | State |
|---|---|
| Working tree | Still none (or a base checkout) |
| Local object store | Cole's copy, up to date with the forge |
| Remote object store | Canonical |
| Agent context | Reads board + event log (not code yet) |

**No code is edited yet.** Cole's Noodlecup reads the board and event log to
understand state. The code is in the local object store (read-only at this point).

### Step 3 — a task is claimed

| Location | State |
|---|---|
| Working tree | A worktree may be created for the task |
| Local object store | A new branch ref exists locally |
| Remote object store | The claim (board update) is a commit |
| Agent context | Task assigned |

**A worktree is created** — this is where code *starts to be edited*. The branch
exists locally. The claim itself (board update) is committed. Code being worked on
now exists in Cole's working tree + local branch.

### Step 4 — Cole's agent builds on a branch  ← THE CRITICAL STEP

| Location | State |
|---|---|
| **Working tree** | **The agent edits files HERE — volatile, host-local** |
| Local object store | Commits accumulate on the local branch |
| Remote object store | **Nothing yet — uncommitted/unpushed work is invisible to others** |
| Agent context | The agent's prompt + event log of its actions |

**This is where the answer gets important.** The code the agent is writing exists in:
- **The working tree** (the files being edited) — volatile, only on Cole's host.
- **The local object store** (once committed to the local branch) — still only on
  Cole's host.
- **The agent's event log** (the record of what it did) — host-local unless shared.

**Crucially: none of this is on the forge yet.** Until Cole pushes, the code exists
*only on Cole's machine*. This is the relay's vulnerability: if Cole's host dies
here, the work is lost unless it was committed AND pushed (or the event log shared).

This is distribution-plan.md Gap 2 made concrete. The relay's "continue where the
agent left off" requires the agent's state to be **reachable by other operators** —
which means the code (and the event log) must move from Cole's host to somewhere
shared.

### Step 5 — verification (the gate)

| Location | State |
|---|---|
| Working tree | The branch's files, checked out for testing |
| Local object store | The commits to be verified |
| Remote object store | **The branch is pushed here to be verified by CI** (or verified locally) |
| Agent context | Verification results appended |

**Verification forces code toward the remote.** For the forge's CI to verify, the
branch must be **pushed to the remote object store**. So by end of step 5, the code
exists on the forge (at least as a pushed branch), even if not yet merged to main.
If verification is local-only, the code may still be host-local — but then the relay
can't use forge CI.

**This is a decision point:** does verification require a push (code on the forge)
or can it run locally? Pushing makes the code reachable (good for relay + CI); not
pushing keeps it private longer (but breaks relay/CI).

### Step 6 — merge to main

| Location | State |
|---|---|
| Working tree | main's checkout (wherever main is materialized) |
| Local object store | main updated locally after fetch |
| **Remote object store** | **main ref updated — the canonical, durable, shared location** |
| Agent context | Merge recorded |

**Code now exists canonically on the forge's main.** The merge updates the remote
main ref. This is the durable, shared, source-of-truth location. Everyone who
fetches gets it.

### Step 7 — others attach to the new state

| Location | State |
|---|---|
| Working tree | Ana/Ben fetch and check out main (or their branches off it) |
| Local object store | Their copies updated from the forge |
| Remote object store | Canonical main, updated |
| Agent context | Their agents read the new state |

**Code flows back out from the forge** to other operators' local stores. The forge
remains the hub; local stores are copies.

## The code-location lifecycle, summarized

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("warning", "Code is host-local while being written; forge-durable once pushed", "The agent edits in a volatile host-local working tree. Code becomes durable and shared only when committed and pushed to the forge. The relay lives or dies on how early code moves to the shared location.")

diagram = Diagram("flowchart LR\n  WT[Working tree\nvolatile, host-local]\n  LS[Local object store\nhost-local]\n  RS[Remote store / forge\ndurable, shared]\n  WT -->|commit| LS\n  LS -->|push| RS\n  RS -->|fetch| WT")

note = TextContent("The commit moves code from working tree to local store; the push moves it from local store to the shared forge. Until the push, the work is invisible to everyone else and lost if the host dies.")
```

## The three consequences that matter for the design

### Consequence 1 — the relay needs code (and event log) to move to the shared location EARLY

The relay's promise is "continue where the agent left off." But if the agent's work
only exists in Cole's working tree / local store, **Cole leaving = work lost.** For
the relay to work, the work state (code commits + event log) must be pushed to the
shared location *before* the operator detaches.

This means Noodlecup needs a **checkpoint/push policy**: periodically (or on
detach) push the agent's branch + event log to the shared location, so the work
survives the operator. This is the concrete answer to distribution-plan.md Gap 2.

### Consequence 2 — "never break main" is protected by the location separation

Main lives on the forge (remote object store). Agents work in host-local working
trees and local branches. **An agent physically cannot break main by editing** — it
can only break main by *pushing a bad merge to the remote main ref*, which the
verification gate + forge branch protection prevent. The location separation (local
vs remote) is itself a safety mechanism: writes are local, only verified changes
cross to the remote main.

### Consequence 3 — the working tree is cheap and disposable; the forge is the truth

git-scaling-ground-level.md measured worktrees as cheap (shared object store,
milliseconds). So the working tree is a **disposable workspace** — create it, edit,
commit, push, destroy it. The forge is the durable truth. This means Noodlecup can
freely create/destroy worktrees per task without worrying about losing code, *as
long as code is pushed*. The discipline is: **commit and push before the worktree
goes away.**

## The execution-substrate question this exposes (Gap 2, sharpened)

Tracking code location makes Gap 2 concrete. The question is no longer abstract —
it's: **at step 4, where does the agent's code live, and how does it become reachable?**

Options:
- **Local worktree + push-to-forge checkpoint** (current assumption): agent edits
  locally, Noodlecup pushes periodically/on-detach. Simple, forge-agnostic, but
  there's a window where work is host-local.
- **Shared/remote execution sandbox:** the agent runs in a sandbox whose filesystem
  is itself shared/accessible. Solves reachability but adds infra (and edges toward
  the Pando/Scion territory we avoided).
- **Hybrid:** local worktree for speed, with aggressive checkpointing to the forge
  for relay safety.

The chaos-zone-friendly answer is **local worktree + push-to-forge checkpoint** — it
keeps Noodlecup forge-agnostic and local-first, and the checkpoint policy is what
makes the relay work. The working tree stays cheap and disposable; the forge stays
the truth; the checkpoint bridges them.

## Open questions added (sharpening Gap 2)

100. **Checkpoint policy:** when does Noodlecup push the agent's branch/event log to
     the shared location — on every commit, periodically, on detach, or on demand?
101. **Verification location:** does verification require the code to be pushed to
     the forge (for CI), or can it run locally? What's the default?
102. **Event-log location:** does the agent's event log live in the worktree/repo
     (committed), in a shared store, or host-local? (Determines relay resume.)
103. **Lost-work window:** how large is the acceptable window where work is
     host-local and could be lost, and how does Noodlecup minimize it?
104. **Worktree disposal:** when is a worktree safely destroyed, and what guarantees
     code is pushed first?