# Distribution Plan — The Remote/Org System First, Local Second

> Concept phase. A deliberate sequencing decision: plan the **distributed/remote**
> org system first (the harder half of scaling), then descend to the **local**
> model, which is less complex to scale. This doc maps what the org system
> comprises, what we have covered, and — most importantly — **what we have missed.**
> Cross-references every org doc: org-handoff-relay.md, org-coordination-channel.md,
> org-collaboration-dashboard.md, enterprise-posture.md, scaling-10-developers.md,
> branching-merging-scaling.md, git-bottleneck-analysis.md.

## Why remote-first, local-second

The instinct to plan the distributed system first is correct, and here's the
reason it's not obvious:

- **The local model is the distributed model with N=1.** Everything a local console
  does (worktrees, branches, agents, event log) is a degenerate case of what a
  distributed org does. Design the distributed shape, and local falls out as the
  simplest instance.
- **The hard scaling problems live in the distributed half.** Local scaling is
  bounded by one machine (one host, one disk, one set of processes). Distributed
  scaling introduces the problems local never has: shared state across hosts,
  coordination between independent operators, cross-host trust, and the network
  itself.
- **Retrofitting distribution onto a local-first tool is the trap.** If we build
  local-first and "add remote later," the remote layer fights the local
  assumptions (host-local secrets, single-host SQLite, "it's my machine"
  ownership). Planning remote first forces the seams that local then inherits
  cleanly.

So: **design the org as a distributed system; let the local console be the N=1
case.** This is consistent with enterprise-posture.md (design enterprise seams
now) but sharper about *which* seams and in what order.

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "Local is the distributed model with N=1", "Design the distributed org system first; the local console is the simplest instance of it, inheriting the seams cleanly instead of fighting them later.")

diagram = Diagram("flowchart TD\n  D[Distributed org system]\n  L[Local console = N=1 case]\n  D -->|simplifies to| L\n  L -->|generalizes to| D")

note = TextContent("Plan the hard half first. The local model is easier to scale precisely because it is a special case — get the distributed shape right and local follows.")
```

## What the distributed org system comprises

Pulling together everything the org docs have established, the distributed system
has these components. This is the map:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "The org system has seven components", "Some are covered in the docs; some are gaps. This is the full inventory the distribution plan must account for.")

table = Table([
  Col("#", ["1", "2", "3", "4", "5", "6", "7"], "string"),
  Col("Component", ["Work state (durable)", "Coordination channel", "Task board", "Identity & membership", "Permissions & delegation", "Execution substrate", "Observability & audit"], "string"),
  Col("Job", ["The shared thing operators rotate through: repo + branches + event log", "Live signaling between connected agents/operators", "Durable task/ownership/plan state", "Who is in the org, who is who", "Who can decide/act on what", "Where agents actually run (hosts/sandboxes)", "What happened, by whom, when"], "string"),
  Col("Covered?", ["Partly — relay doc", "Partly — coordination doc", "Partly — dashboard doc", "GAP — only 'no hierarchy' assumed", "Partly — delegation doc", "GAP — assumed local worktrees", "Partly — event log, but not org-level"], "string")
])

note = TextContent("Components 1-3 are the core and partly covered. Components 4, 6, 7 are the biggest gaps. Component 5 is partly covered but needs the org-level permission model.")
```

## What we have covered (recap)

- **Work state** — org-handoff-relay.md: durable, shared, operators attach/detach;
  git is the minimum viable substrate; the event log makes resume native.
- **Coordination channel** — org-coordination-channel.md: live websocket (ephemeral
  signaling) separate from the board (durable truth); decisions commit to the board.
- **Task board** — org-collaboration-dashboard.md: shared ground truth for splits;
  propose → approve → execute; interface boundaries.
- **Permissions/delegation** — org-coordination-channel.md: delegable vs owner-only;
  broadcast to qualified members; commit to board.
- **Branching/merging** — branching-merging-scaling.md: operations scale; conflict
  is an overlap problem; isolate by file/interface.

## What we have MISSED — the gaps

Here is the honest inventory of what the org system has not yet accounted for.
These are the things that will bite the distributed design if left unplanned.

### Gap 1 — Identity and membership (the org's front door)

We have assumed "three developers, same org, no hierarchy" but never defined:
- **What is org membership?** How does a developer join? How is membership
  verified? What stops an outsider from attaching to the work state?
- **What is an identity across hosts?** Ana on her laptop and Ana on her desktop
  — same `actorId`? How is it established? (enterprise-posture.md seam 1, but not
  designed.)
- **How does Cole "come online" and discover the org?** The relay scenario assumes
  he fetches the repo and reads the board — but how did he get repo access, and how
  did he learn the board exists?
- **Membership lifecycle:** join, leave, revoke. What happens to a departed
  member's in-flight tasks and claimed work?

**This is the biggest gap.** Everything else (permissions, audit, delegation) hangs
off identity, and we have no model for it yet.

### Gap 2 — The execution substrate (where agents actually run)

Every scenario so far has *assumed* agents run in local worktrees on the operator's
machine. But a distributed org raises:
- **Do agents run on the operator's host, or on shared/remote sandboxes?** If Ana's
  agent runs on Ana's laptop, the work is tied to her machine — which fights the
  relay (Cole can't resume an agent that only exists on Ana's host).
- **Where does the event log live while an agent runs?** If it's host-local on
  Ana's machine, Cole can't resume it (the relay's mechanism-b requires the log to
  travel).
- **Sandbox vs local:** the M4 milestone mentions remote sandboxes, but the org
  model hasn't decided whether execution is local, remote, or mixed.

**This is the second-biggest gap.** The relay's "continue where the agent left off"
only works if the agent's state is reachable by other operators — which means the
execution substrate and event-log location must be designed for distribution, not
assumed local.

### Gap 3 — Org-level observability and audit

The event log is per-thread and (currently) host-local. But an org needs:
- **A org-level view:** "what is the whole org's agents doing right now?" — not just
  per-thread.
- **Cross-operator audit:** "Ana started this task, Cole continued it, B approved
  the naming" — a single task's history across operators and hosts.
- **Attribution across the org:** the `actorId` seam exists, but org-level querying
  ("show me everything member X did") is not designed.

### Gap 4 — The network itself (failure, latency, partition)

Every scenario assumes the coordination channel and shared state are reachable.
Distributed systems don't get that luxury:
- **What happens when the coordination channel drops?** Agents mid-negotiation lose
  their live channel. The board is durable, but in-flight coordination is not.
- **Latency between operators:** Ana's agent proposes a split; Ben is across the
  world. How long until the proposal lands, and does the agent wait?
- **Partition:** if two operators lose contact, do they keep working (and risk
  divergence) or pause? This is the CAP-tradeoff question for the org.
- **Offline operators:** the relay assumes Cole comes online and fetches. But what
  about an operator who goes offline *mid-task* with uncommitted work?

### Gap 5 — Consistency of the shared work state

The board and work state are shared, but distributed state has consistency
questions we've skipped:
- **Read-your-writes / stale reads:** if Cole reads the board, does he see Ana's
  latest commit? What if the repo fetch is stale?
- **Concurrent board updates:** two operators claim tasks simultaneously. The
  relay doc mentioned a lease/claim mechanism, but the consistency model isn't
  defined.
- **Event-log ordering:** if two operators append to a shared event log (or related
  logs), what's the ordering guarantee?

### Gap 6 — Security boundaries in a distributed org

enterprise-posture.md flagged the orchestrator→worker trust boundary, but a
distributed org has more:
- **Cross-operator trust:** when Cole's agent acts on a task Ana started, what does
  Cole's instance trust about Ana's prior decisions? How much does it re-verify?
- **Delegation security:** org-coordination-channel.md's delegable permissions need
  a security model — who is "qualified," how is that verified across hosts, and
  what stops a compromised member from deciding everything?
- **Data exposure:** the work state contains code and prompts. In a distributed org,
  who can read what? (Member-only? Role-scoped?)

### Gap 7 — Resource governance at org scale

scaling-11-agents.md and the resource discussion flagged caps, but org-level:
- **Who pays for tokens?** Each operator's own subscription (BYO), or an org pool?
- **Org-wide concurrency limits:** 10 operators × N agents each — is there a cap on
  total concurrent agents for the project?
- **Cost attribution:** when an org runs 50 agents, whose budget is consumed, and
  how is it tracked?

### Gap 8 — The bootstrap / chicken-and-egg problem

How does a distributed org *start*?
- The first operator creates the project and work state. How do subsequent operators
  join and get the initial state?
- Is there a "project creation" step that establishes the org connection, or does it
  emerge from the first git remote?
- What's the minimal bootstrap that lets operator #2 attach to operator #1's work?

## Prioritizing the gaps

Not all gaps are equal. Ranked by how much they block the distributed design:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("error", "Three gaps block everything else", "Identity, execution substrate, and work-state consistency are load-bearing. Permissions, observability, network, security, and governance build on them.")

table = Table([
  Col("Priority", ["P0 — blocks all", "P1 — blocks core", "P2 — blocks scale/trust", "P3 — refine later"], "string"),
  Col("Gaps", ["Identity & membership (#1); Execution substrate (#2); Work-state consistency (#5)", "Coordination channel durability (#4); Org observability/audit (#3)", "Security boundaries (#6); Resource governance (#7)", "Bootstrap (#8); network latency tuning"], "string"),
  Col("Why", ["Everything hangs off identity; relay needs reachable state; shared state needs a consistency model", "Coordination and audit need to survive network reality; org needs a view", "Trust and cost need models before scale", "Needed but can be deferred once P0-P1 exist"], "string")
])

note = TextContent("Plan identity, execution substrate, and work-state consistency first. They are the load-bearing walls of the distributed org. The rest build on them.")
```

## The distribution plan, sequenced

Given the gaps, the order to plan the distributed system:

1. **Identity & membership** — who is in the org, how identities are established
   and verified across hosts, membership lifecycle. (Unblocks permissions, audit,
   delegation.)
2. **Execution substrate** — where agents run (local vs sandbox), and where the
   event log lives so it's reachable by other operators. (Unblocks the relay.)
3. **Work-state consistency model** — how the shared board/work state stays
   consistent under concurrent operators; the claim/lease mechanism; stale-read
   handling. (Unblocks reliable coordination.)
4. **Coordination channel durability** — what survives a dropped channel; how
   in-flight coordination recovers.
5. **Org observability & audit** — the org-level view and cross-operator attribution.
6. **Security & delegation model** — cross-operator trust, delegation verification,
   data exposure.
7. **Resource governance** — token attribution, org concurrency caps, cost tracking.
8. **Bootstrap** — how an org starts and how operator #2 joins.

Then — and only then — **descend to local**, which inherits all of this as the N=1
case and is where the scaling is easier (one host, no network, no cross-operator
consistency).

## The honest caveat

Planning remote-first is the right *sequencing*, but it carries a risk: it's easy
to over-design the distributed system and never ship anything. The mitigation is
the same as enterprise-posture.md — **design the seams, ship the simple case.**
Plan the distributed shape so the seams exist, but the first *shipped* product can
still be the local console (N=1), as long as it doesn't paint into a corner.

The local model being "less complex in scaling" is exactly why it's the right
first *ship*, while the distributed model is the right first *plan*.

## Open questions added

67. **Identity model:** what is an org identity, how is it established/verified
    across hosts, and what's the membership lifecycle (join/leave/revoke)?
68. **Execution substrate:** do agents run on the operator's host or shared
    sandboxes, and where does the event log live so other operators can resume?
69. **Work-state consistency:** what consistency model does the shared board/work
    state use under concurrent operators (claim/lease, stale reads, ordering)?
70. **Coordination durability:** what happens to in-flight coordination when the
    live channel drops, and how does it recover?
71. **Org observability:** what is the org-level view of "what are all our agents
    doing," and how is cross-operator audit queried?
72. **Cross-operator trust:** what does one operator's instance trust about another's
    prior decisions, and how much is re-verified?
73. **Token/cost attribution:** BYO per operator, or org pool? How is org-wide cost
    tracked and capped?
74. **Bootstrap:** how does an org start, and what's the minimal path for operator
    #2 to join operator #1's work?