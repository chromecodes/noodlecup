# Open-Source Project Workflow — End to End on Our Setup

> Concept phase synthesis. Walks a concrete open-source contribution through the
> whole Noodlecup chaos-zone setup we've designed, to show the pieces fit together.
> No new decisions — this applies what's already decided. Cross-references
> org-stages-chaos-and-enterprise.md (chaos zone, never-break-main),
> org-connection.md + public-repo-membership.md (manifest), forge-assumption.md,
> org-handoff-relay.md, org-collaboration-dashboard.md, branching-merging-scaling.md,
> agent-configuration.md, multi-agent-orchestration.md.

## The setup we're describing

A recap of the decided pieces this workflow uses:

- **Chaos zone:** flat open-source project, no hierarchy, BYO subscriptions/keys.
- **Forge:** any git remote (GitHub common, but forge-agnostic). Public repo.
- **Membership:** the org manifest in the repo — stable member ids, independent of
  repo visibility. Security comes from the forge + verification gate, not membership.
- **Never break main:** main only accepts verified changes; mechanism replaces authority.
- **Work state:** repo + branches + manifest + task board + event log; operators
  attach/detach (the relay).
- **Agents:** each dev runs their own harness instances (profiles) in worktrees.

## Cast

- **Repo:** a public open-source project, e.g. `noodlecup-community/tooling`, on
  GitHub (but any forge works).
- **Members:** Ana (core), Ben (core), Cole (newcomer). All in the manifest.
- **Each runs Noodlecup** on their own machine, with their own harness logins.

## The workflow, step by step

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "A contribution flows: join → claim → build → verify → merge", "Membership is the manifest; work happens on branches; main is only updated by verified changes. No hierarchy is involved at any step.")

diagram = Diagram("flowchart TD\n  J[Cole joins via manifest]\n  C[Cole claims a task on the board]\n  B[Cole's agent builds on a branch]\n  V{Verification\nbuild / test / check}\n  M[main updated]\n  X[Failed - bounce to branch]\n  J --> C --> B --> V\n  V -->|pass| M\n  V -->|fail| X --> B")

note = TextContent("Every step is either manifest-based (membership), branch-based (isolation), or verification-gated (safety). None require an admin or hierarchy.")
```

### Step 0 — the project exists

Ana creates the project: a public repo on the forge, with the work state seeded —
the **org manifest** (listing Ana as the first member), the **task board**, and
`main` as the protected trunk. `main` is set up so it only accepts verified changes
(branch protection on the forge + Noodlecup's verification gate).

### Step 1 — Cole joins (membership via manifest)

Cole finds the public repo. He can read it (public), but reading ≠ membership. To
join:
- Cole adds himself to the **org manifest** (self-assert, the chaos-zone default),
  or an existing member (Ana/Ben) approves his entry.
- He gets a **stable member id** in the manifest.
- Noodlecup now treats him as a member: his `actorId` is attributed, he can use the
  board and coordination channel.

Note: Cole does **not** need forge write-access to be a member. Membership is the
manifest. (He'll need push access later to land code — that's the forge's concern,
separate from membership.)

### Step 2 — Cole's Noodlecup attaches to the work state

Cole's Noodlecup fetches the repo, reads the manifest (sees the members), reads the
task board (sees what's planned and in-flight), and reads the event log (sees what
happened). This is the relay's "attach" — Cole connects to a flow that already
exists, without needing Ana or Ben present.

### Step 3 — a task is claimed

The task board shows open tasks (e.g. "add a CLI flag for X"). Cole claims one:
- His Noodlecup updates the board: task marked in-progress, owner = Cole's member id.
- The claim is a commit to the work state (durable, attributed).
- Because it's a flat org, anyone can claim; the board records who did (attribution,
  not authority).

If Ana was already on that task (the relay concurrency case), the claim/lease
mechanism surfaces the conflict and they reconcile — but in the happy path, Cole
just claims an open task.

### Step 4 — Cole's agent builds on a branch

Cole's Noodlecup spawns his agent (his own harness profile — his own Claude/Codex/
Antigravity login, BYO) in a **worktree on its own branch** (e.g. `cole/feat-x`).
The agent implements the change.

- **Isolation:** the worktree + branch means Cole's agent can't touch main or
  anyone else's work (branching/merging measurements: this is cheap and safe).
- **BYO:** Cole's agent uses Cole's subscription/keys. No org cost pool.
- **Event log:** the agent's actions append to the thread's event log (durable,
  resumable — the relay's mechanism-b).

### Step 5 — verification (the gate)

When Cole's change is ready, it must pass **verification** before it can reach main:
- Build succeeds, tests pass, and/or a check passes (project-defined — open q #75).
- This is the "never break main" gate. Verification can be:
  - Cole's own Noodlecup running checks locally, and/or
  - the forge's CI running on the branch/PR.

**If verification fails:** the change does **not** land on main. The failure-routing
moat kicks in — the failure bounces back to Cole's branch/agent, who fixes it. Main
stays green throughout. (This is the chaos zone's core safety mechanism.)

**If verification passes:** the change is eligible to merge to main.

### Step 6 — merge to main (the integration point)

The verified change merges to main. This is the one contended point (branching/
merging measurements: merge mechanics scale fine; conflicts are an overlap problem).
- Because work is isolated on branches and slices touch different files (task board
  interface boundaries), conflicts are rare.
- If there *is* a conflict, it's resolved on the integration step, not by blocking
  all writing.
- Main is updated **only** with the verified change. Main is never broken.

The merge can be done by Cole's Noodlecup, by a member's Noodlecup, or via the
forge's merge mechanism (PR merge) — the point is it's *verified-then-merge*, not
*merge-then-check*.

### Step 7 — others attach to the new state

Ana or Ben (or Cole again) fetch the updated repo. They see the new main, the
updated board (task done), and the event log. The cycle continues. If Cole steps
away mid-project, the relay lets someone else pick up his in-flight task from the
durable work state.

## How each decided piece shows up

| Workflow step | Decided concept it uses |
|---|---|
| Cole joins | org-connection.md + public-repo-membership.md (manifest, member id) |
| Membership ≠ access | public-repo-membership.md (manifest is the gate, not forge access) |
| Attach to work state | org-handoff-relay.md (fetch, read board/log, attach) |
| Claim a task | org-collaboration-dashboard.md (board, ownership) + relay (claim/lease) |
| Agent builds in worktree | agent-configuration.md (profiles, BYO) + git-scaling (worktree isolation) |
| BYO subscription | org-stages-chaos-and-enterprise.md (chaos zone = BYO) |
| Verification gate | org-stages-chaos-and-enterprise.md (never break main) |
| Failure bounce | multi-agent-orchestration.md (failure-routing moat) |
| Merge to main | branching-merging-scaling.md (integration is the contended point) |
| Forge-agnostic | forge-assumption.md (any git remote) |
| No hierarchy anywhere | org-stages-chaos-and-enterprise.md (mechanism replaces authority) |

## What makes this work without hierarchy

The whole workflow has **no admin, no approver, no gatekeeper** — and it's still
safe. That's the chaos zone's core achievement, and it works because:

1. **Membership is the manifest** (coordination), not forge access (security).
2. **Isolation is branches/worktrees** — no one can break main by writing.
3. **Verification is the gate** — only validated changes reach main.
4. **Failure routing** fixes bad changes on their branch, never on main.
5. **Attribution is the member id** — everyone's actions are recorded, so
   accountability exists without authority.

**Mechanism replaces authority.** That's the one-line summary of the chaos-zone
workflow.

## Where the relay / handoff fits (the dynamic case)

The happy path above assumes Cole is present the whole time. The relay cases slot
in naturally:

- **Cole runs out of tokens mid-build:** his agent's event log is durable; anyone
  (or Cole with a fresh budget) resumes from the log. Main is untouched.
- **Cole goes offline mid-task:** his claimed task stays on the board; when he
  returns (or someone else claims it via the lease mechanism), work continues.
- **Ana and Ben delegate to their agents while on a call:** the agents split the
  work on the board (org-collaboration-dashboard.md), humans approve the split,
  agents execute against it.

In every case, main is only ever updated by verified changes, so the relay dynamics
never threaten the trunk.

## The honest edge cases (what could still go wrong)

- **A member pushes unverified code to main** (if forge protection is weak).
  Mitigation: forge branch protection + Noodlecup's verification gate; membership
  being soft doesn't matter because the *verification gate* is the real defense.
- **Two members claim the same task.** Mitigation: the claim/lease mechanism +
  reconciliation (relay doc).
- **Verification is too weak** (tests don't catch a real break). Mitigation: this is
  open q #75 — the definition of "verified" is project-defined and must be strong
  enough to protect main.
- **A malicious member games the manifest** (public repo, self-assert). Mitigation:
  accepted in chaos (trust-based); membership is advisory, and security comes from
  the forge + verification gate, not membership.

## Open questions this workflow surfaces (refinements, not new gaps)

96. **Verification runner:** does verification run in Cole's Noodlecup (local), the
    forge's CI, or both? What's the minimal verified-change definition?
97. **Merge actor:** who/what performs the merge to main — the contributor's
    Noodlecup, a member's, or the forge? Does it matter in a flat org?
98. **Board ↔ forge PR relationship:** does Noodlecup's task board mirror/replace
    forge PRs, or do they coexist? (forge-assumption.md said board is Noodlecup's.)
99. **First-member bootstrap:** how is the very first manifest entry (Ana) created
    and trusted, before any members exist to approve?