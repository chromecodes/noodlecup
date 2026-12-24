# Org Collaboration — Two Users, One Feature, Agents Splitting the Work Themselves

> Concept theory / brainstorm. The most demanding scenario so far: two users in
> the same org, same project, same feature (the dashboard page). Each gives their
> first-level agent an instruction, and the agents are expected to **collaborate
> across the org connection** to decide how to split the work and execute faster
> and safer. Cross-references enterprise-posture.md (the seams),
> remote-dev-branch-flow.md (topology), scenario-matrix.md (R5/R6/R10), and
> scaling-11-agents.md (the visibility problem).

## The scenario, concretely

Two developers — **Ana** and **Ben** — are in the same org, working the same
project. They both decide to build the **dashboard page**. Each hands their
first-level agent an instruction:

- Ana → her agent: "build the dashboard page"
- Ben → his agent: "build the dashboard page"

The hope: the two agents **talk to each other over the org connection**, agree on
how to split the work (so they don't duplicate or collide), and then execute —
faster (parallel) and safer (no conflicts).

This scenario stacks four hard things at once:
1. **Org connection** — a shared channel between two users' Noodlecup instances.
2. **Agent-to-agent collaboration** — agents messaging each other, not just humans.
3. **Autonomous task-splitting** — the agents decide the division of labor.
4. **Same feature, same page** — maximum collision risk.

Let me work through each, because the answer hinges on details the scenario
glosses over.

## First: what "the org connection" actually is

The org connection is the teams-tier substrate — the thing enterprise-posture.md
said we design a *seam* for but defer the *feature* for. Concretely it needs:

- **Shared identity:** Ana and Ben are known to each other's instances as members
  of the same org (seam 1: `actorId` maps to an org member).
- **Shared project reference:** both instances point at the same project/repo.
- **A message channel:** a way for Ana's agent to send a message to Ben's agent
  that both instances understand and can act on.

Today (Model A, local consoles) **this channel does not exist.** Each instance is
host-local. So the org connection is either:
- **The git repo** — agents coordinate by reading/writing shared files (a spec, a
  task board) in the repo. Crude but real, no new infra.
- **A shared store (Model B)** — a central Noodlecup service brokers messages and
  shared state. This is the teams tier proper.

For concept theory, assume the **shared-store** version (the org connection is
real), because that's what the scenario imagines. Note where the git-repo
fallback would change the answer.

## The core question: who splits the task?

The scenario says the agents "collaborate and decide how to split the task." But
there are three different meanings, and they have very different implications:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Three kinds of 'agents split the task'", "Negotiation, delegation, or pre-planning. Each produces a different flow, a different failure mode, and a different amount of human control.")

table = Table([
  Col("Model", ["M1: Peer negotiation", "M2: Delegated splitter", "M3: Pre-planned split"], "string"),
  Col("What happens", ["Ana's agent + Ben's agent talk, agree on a split directly", "One agent (or a meta-agent) is assigned to divide the work, others execute", "Humans (or a Planner) agree the split before agents start"], "string"),
  Col("Who decides", ["The two agents", "A designated splitter", "Humans / Planner upstream"], "string"),
  Col("Risk", ["Deadlock, vague agreements, no arbiter", "Splitter is a SPOF + single point of misjudgment", "Rigid, may not fit what agents discover mid-work"], "string")
])

note = TextContent("M1 is what the scenario imagines but is the riskiest (no arbiter, agents can agree on something incoherent). M2 is cleaner (one accountable splitter). M3 is safest but least 'autonomous'. The design choice is really about where the human/Planner sits.")
```

### M1 — Peer negotiation (what the scenario literally describes)

Ana's agent and Ben's agent exchange messages and agree: "you take the chart,
I'll take the table and filters."

- **The appeal:** truly autonomous, parallel, no human bottleneck.
- **The problems:**
  - **No arbiter.** If the agents disagree, or each thinks the other took the
    better half, nothing resolves it. They can deadlock or each grab overlapping
    work.
  - **Incoherent agreements.** Two LLM agents can agree on a split that sounds
    fine but is technically incoherent (e.g. both assume they own the data layer).
    There's no ground truth to check against.
  - **No accountability.** If the split fails, who's responsible? Neither agent,
    because neither was told to own the outcome.
  - **Visibility.** This is scaling-11-agents.md's problem again: the org
    connection sees two *instances*, but each instance's internal work is a black
    box. The agents can negotiate a split, but can't see what the other is
    actually doing inside.

### M2 — Delegated splitter (one agent owns the division)

Designate one agent (Ana's, or a neutral "meta-agent") as the **splitter**. It
receives the feature, analyzes it, and produces a task division. The other agents
execute their assigned slice.

- **The appeal:** one accountable decision-maker, mirrors the conductor pattern
  from multi-agent-orchestration.md, but *across* the org connection.
- **The problems:**
  - **SPOF + misjudgment.** If the splitter divides the work badly, everyone
    follows a bad plan.
  - **Cross-org trust.** Ben's agent must *trust* Ana's splitter's division. Why
    does Ana's agent get to decide Ben's work? This needs an org-level
    agreement, not just one user's agent asserting authority.
  - **Still black-box underneath.** The splitter divides at the task level, but
    each agent's internal sub-agents are invisible.

### M3 — Pre-planned split (humans or a Planner agree first)

Ana and Ben (or a shared Planner agent they both trust) agree on the split
*before* any implementation agent starts. The split is a **shared artifact** (a
task board, a spec) that both sides commit to.

- **The appeal:** safest, accountable (humans own the decision), and the split is
  a durable artifact both instances can read and check against.
- **The problems:**
  - Least "autonomous" — it's the opposite of agents deciding on their own.
  - Rigid — if implementation reveals the split was wrong, it's expensive to
    change.

## The insight: autonomous splitting needs a shared ground truth

Here's the brainstorm's core finding. **Agents cannot safely split work by
negotiating in the air.** M1 fails because there's no object both agents can
point at and say "this is the plan, we both agree to it." Negotiation without a
shared artifact produces agreements that can't be verified, enforced, or
accounted for.

What makes splitting *safe* is not the conversation — it's the **shared task
artifact** that the conversation produces and both sides commit to:

1. A **task board / split spec** — a structured list of tasks, each with an owner,
   an interface boundary, and a done-criteria.
2. Both agents **read it, propose against it, and commit to it.** The split lives
   in a durable object (in the org connection, or a file in the repo), not in a
   chat transcript that evaporates.
3. **Humans approve the split** (or a trusted Planner does), so accountability is
   human, not emergent-from-two-LLMs.

So the "agents collaborate to split" dream is achievable, but the *safe* version
is: **agents propose a split into a shared artifact, a human (or trusted planner)
approves it, then agents execute against the approved artifact.** The
collaboration is real; the accountability is human; the ground truth is the
artifact.

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart TD\n  A[Ana's agent]\n  B[Ben's agent]\n  T[Shared task board]\n  H[Human approval]\n  A -->|propose split| T\n  B -->|propose split| T\n  T -->|review| H\n  H -->|approved| T\n  T -->|Ana executes slice A| A\n  T -->|Ben executes slice B| B")

note = TextContent("The safe shape: agents propose into a shared board, a human approves, then both execute against the approved board. The board is the ground truth that makes the split verifiable and accountable — the conversation alone is not.")
```

## How the work actually splits (and why "faster and safer" needs boundaries)

For the dashboard page, a sensible split is by **interface boundary**, not by
arbitrary halves:

- **Ana's slice:** the data layer + API integration (fetching dashboard data).
- **Ben's slice:** the chart/graph components (the visual pieces).
- **Shared contract:** the data shape the charts consume (a TypeScript interface
  or schema both agree on).

This is remote-dev-branch-flow.md's "interface boundaries" idea applied. The split
is safe *because* the slices touch different files and meet at an agreed
interface. Two agents editing the same component file is the collision; two
agents meeting at a schema is the collaboration.

**"Faster"** comes from parallelism (both slices build at once). **"Safer"** comes
from the interface contract (they can't break each other if they honor the
boundary). Neither comes from the agents "talking" — it comes from the **contract
and the boundary.**

## What this requires from Noodlecup (concept-level)

Stacking on enterprise-posture.md's seams, this scenario needs:

1. **The org connection** — shared identity + project reference + message channel
   (the teams-tier seam, made concrete).
2. **A shared task board artifact** — a first-class object both instances read and
   write, with owner/interface/done-criteria per task. This is the ground truth.
3. **Proposal + approval flow** — agents propose splits into the board; a human
   (or trusted planner) approves; execution follows the approved board.
4. **Interface contract as data** — the schema/interface both slices honor is a
   shared artifact, not just prose in a prompt.
5. **Cross-org failure routing** — if Ben's slice fails because Ana's interface
   changed, the failure routes to Ana (open q #28), over the org connection.
6. **Branch topology** — per-user branches (T2 from remote-dev-branch-flow.md)
   with the slices as tasks under each, merging at the interface boundary.

The big new object is the **shared task board** — it's the thing that turns
"agents negotiating in the air" into "agents committing to a plan." It's also the
first concrete teams-tier artifact beyond identity and ownership.

## The honest tension

The scenario imagines maximum autonomy ("agents decide and work faster and
safer"). The safe design requires *less* autonomy than imagined: a human (or
trusted planner) must own the split, because two LLM agents negotiating without a
ground truth and an arbiter is how you get incoherent, unaccountable work.

The reconciliation: **autonomy in execution, accountability in planning.** The
agents are free to parallelize, propose, and even renegotiate the split — but the
split itself is an approved artifact, and a human owns the outcome. That's faster
and safer than either "humans micromanage the split" or "agents freelance it."

## Open questions added

37. **Org connection substrate:** is the message channel a shared Noodlecup
    service (Model B), or do agents coordinate through shared repo artifacts
    (git-repo fallback)? What's the minimum viable org connection?
38. **Shared task board schema:** what is a task (owner, interface, done-criteria,
    status)? Where does it live so both instances see the same truth?
39. **Split authority:** who may approve a split — both users, one user, or a
    trusted planner agent? What's the default?
40. **Interface contract representation:** is the cross-slice contract a typed
    schema (TypeScript interface, JSON schema), a doc, or something else both
    agents can mechanically check against?
41. **Renegotiation flow:** can agents re-propose the split mid-work after
    discovering it's wrong, and what re-approval does that need?
42. **Conflict arbitration:** when two slices' interface contracts disagree, what
    resolves it — human, planner, or a rule?

---

*This scenario is the clearest articulation yet of the teams tier: it needs the
org connection, a shared task board, and cross-org routing — all teams-tier
objects. Parked with #21–#36 for the grill-me session.*