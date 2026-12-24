# Org Coordination — Two Channels: Live WebSocket + Shared Board, with Delegable Permissions

> Concept theory / brainstorm. Refines the org connection from
> org-handoff-relay.md into two distinct channels: a **live coordination channel**
> (the user's "websocket between agents") for real-time coordination, and the
> **shared board** for durable state. New idea: **delegable permissions** — when
> developer A's first-layer agent is waiting on A's permission for a decision that
> is *not* user-system-specific (a design/implementation/naming choice), developer
> B can decide it instead. Cross-references enterprise-posture.md (seams, RBAC),
> org-handoff-relay.md (work state), org-collaboration-dashboard.md (task board),
> and acp-provider behavior (permission prompts).

## The two channels, separated

The org connection is not one thing. The scenario distinguishes two channels with
different jobs, lifetimes, and consistency needs:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "The org connection is two channels", "A live coordination channel for real-time agent-to-agent signaling, and a shared board for durable state. They serve different jobs and need different guarantees.")

table = Table([
  Col("Channel", ["Live coordination (websocket)", "Shared board"], "string"),
  Col("Job", ["Real-time signaling: 'I'm waiting', 'I decided X', 'take this', 'I'm online'", "Durable state: tasks, ownership, plan, status, history"], "string"),
  Col("Lifetime", ["Ephemeral — present while connected", "Durable — persists across operators"], "string"),
  Col("Analogy", ["A walkie-talkie / presence channel", "A notice board / ledger"], "string"),
  Col("If it's lost", ["Coordination stalls until reconnect", "Nothing is lost — state is committed"], "string")
])

note = TextContent("Keep them separate. The websocket is for liveness and negotiation; the board is for truth. A decision made over the websocket must be committed to the board to be real. Ephemeral coordination must not be the only record of a decision.")
```

### Channel 1 — the live coordination channel (the "websocket")

A real-time channel between the org's connected agents/instances. Its job is
**liveness and negotiation**, not storage:

- "I'm online / offline" (presence).
- "My agent is waiting on a permission."
- "I'm taking task X."
- "I decided the naming convention is Y."
- "Heads up — I changed the interface."

This is fast, push-based, and good for the *conversation*. But it's ephemeral: if
nobody's connected, or the channel drops, the coordination stalls. **Nothing said
only on the websocket is durable.**

### Channel 2 — the shared board

The durable work state from org-handoff-relay.md: tasks, ownership, plan, status,
and the committed history. This is where decisions *land* to become real. The
board is the source of truth; the websocket is how operators and agents talk about
it in the moment.

**The rule that keeps them honest:** a decision made over the websocket is only
real once it's committed to the board. The websocket coordinates; the board
records.

## The new idea: delegable permissions

Here's the sharp new concept. In the current design, when an agent needs
permission (to edit a file, run a command, make a choice), the prompt goes to
**that agent's owner** — developer A. But the scenario proposes: if the decision
is **not user-system-specific**, developer B (also in the org, also connected) can
decide it instead.

This is meaningful because it splits the permission space into two kinds:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Not all permissions are delegable", "Some decisions are about the user's private system and must stay with the owner. Others are shared design/implementation choices any qualified org member can make.")

table = Table([
  Col("Decision type", ["User-system-specific (NOT delegable)", "Shared design/implementation/naming (delegable)"], "string"),
  Col("Examples", ["Accessing the user's credentials, personal files, local env, spending money, destructive ops on their machine", "Naming a component, choosing a library, an implementation approach, a code-structure decision"], "string"),
  Col("Who decides", ["Only the owner (developer A)", "Any qualified org member (A, B, or Cole)"], "string"),
  Col("Why", ["It touches A's private system, identity, or resources — B has no standing", "It's about the shared project's code/design — the org owns the outcome, so any member can decide"], "string")
])

note = TextContent("The boundary is 'who owns the consequence.' If the consequence lands on A's private system, only A decides. If the consequence lands on the shared project, any org member can decide — because the project, not the person, owns it.")
```

### The boundary rule

The cleanest way to state it: **a permission is delegable if and only if its
consequence is owned by the org/project rather than by the individual.**

- **Not delegable:** anything that touches the individual's private system,
  identity, credentials, money, or resources. Developer B has no standing to spend
  A's money or touch A's personal files.
- **Delegable:** anything whose consequence lands on the *shared project* — the
  code, the design, the naming, the architecture. Since the org owns the project's
  outcome, any qualified member can decide.

This maps directly onto the `actorId` and ownership seams from
enterprise-posture.md: a delegable decision is one where the org is the
beneficiary, so any org member's `actorId` is a valid actor for it.

## How the delegation actually flows

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart TD\n  AG[A's agent needs a decision]\n  K{Delegable?}\n  OWNS[Owner A decides]\n  BC[Broadcast to org channel]\n  B[B or Cole decides]\n  CM[Commit decision to board]\n  RES[Agent proceeds]\n  AG --> K\n  K -->|no: user-system| OWNS --> RES\n  K -->|yes: shared design| BC --> B --> CM --> RES")

note = TextContent("A delegable request is broadcast on the live channel to qualified org members; the first (or a designated) responder decides; the decision is committed to the board so it's durable and attributed. A non-delegable request goes only to the owner.")
```

1. A's agent hits a decision point.
2. The system classifies it: **delegable** (shared design) or **owner-only**
   (user-system).
3. **Owner-only** → the prompt goes to A, as today.
4. **Delegable** → the request is **broadcast on the live channel** to qualified
   org members (A, B, Cole). The first to respond (or a designated decider) decides.
5. The decision is **committed to the board** — durable, attributed to the decider's
   `actorId`, and visible to everyone.
6. A's agent proceeds with the decision.

The board commit is what makes it real and auditable: "B decided the naming
convention at 14:32, for A's task." If B's decision later conflicts with the
project's direction, there's a record and an owner.

## What "qualified org member" means

Delegation isn't unlimited. A few guards keep it sane:

- **Membership:** only members of the org can decide (not outsiders).
- **Scope:** a member can only decide within their competence/scope — e.g. Cole can
  decide a frontend naming choice if he's a frontend member, but maybe not a
  security-boundary choice. (This is lightweight RBAC from enterprise-posture.md,
  not a heavy permission system.)
- **Override:** the original owner (A) can usually override or veto a delegated
  decision when they return, because it's their task — but the delegation was
  legitimate while they were away.
- **Attribution:** every delegated decision is attributed to the decider, so
  accountability doesn't vanish into "the org decided."

## Why this matters (and the tension it manages)

This idea solves a real problem and creates a real tension.

**The problem it solves:** in a relay org (org-handoff-relay.md), operators come
and go. If every permission waits for the specific task owner, work stalls whenever
that owner is unavailable — which is exactly the Cole-relay case. Delegable
permissions let work keep moving when the owner is away, *without* handing a
stranger control over the owner's private system.

**The tension it manages:** autonomy vs. accountability. Delegating a decision to B
is faster (no waiting for A) but dilutes A's ownership of the outcome. The design
manages this by (a) restricting delegation to project-owned consequences, (b)
requiring a board commit for attribution, and (c) letting the owner override on
return.

**The hard boundary to get right:** the classification of "delegable vs
owner-only." Misclassify a user-system decision as delegable, and B could touch A's
private system — a serious trust violation. Misclassify a design decision as
owner-only, and work stalls waiting for A. The classification is the safety-critical
piece.

## How this connects the dots

- **org-handoff-relay.md** — the live channel is the real-time layer on top of the
  durable work state; delegation is what keeps a task moving when its operator is
  away (the relay case).
- **org-collaboration-dashboard.md** — the board is where delegated decisions are
  committed; the task board already holds ownership, so delegation updates it.
- **enterprise-posture.md** — delegation is lightweight RBAC: "qualified org
  member" is a scope, and `actorId` attributes the decision. The delegable/owner-only
  split is the first concrete permission rule.
- **acp-provider behavior** — agents already raise permission prompts (edits,
  commands, questions). This idea routes those prompts: to the owner, or broadcast
  to the org, based on the decision's consequence.

## The tentative position

```openui-lang
root = Stack([
  position,
  note
])

position = Callout("success", "Two channels, one delegation rule", "The org connection is a live coordination channel (ephemeral signaling) plus a shared board (durable truth). Permissions split into owner-only (user-system consequences) and delegable (project-owned consequences: design, implementation, naming). Delegable requests broadcast to qualified org members; the decision commits to the board for durability and attribution.")

note = TextContent("The safety-critical piece is the delegable/owner-only classification: misclassify and you either stall work or expose a user's private system. Start conservative — default to owner-only, and make delegation an explicit, scoped capability.")
```

## Open questions added

49. **Channel split confirmation:** is the live coordination channel separate from
    the board, or can one substrate serve both (e.g. a shared store with both push
    and committed state)?
50. **Delegable classification:** who/what decides whether a permission request is
    delegable — the agent, a rule, the org's config? How is the boundary encoded?
51. **Decision latency:** when a delegable request is broadcast, who decides first
    — first-responder, a designated decider, or a quorum? What if no one responds?
52. **Owner override:** how and when can the original owner override a delegated
    decision after returning? Does it block the agent mid-task?
53. **Delegation scope (RBAC):** what defines a member's competence scope for
    delegation — role, task type, or explicit config?
54. **Audit of delegation:** how is "B decided for A's task" surfaced in the audit
    trail so accountability is clear after the fact?

---

*This scenario introduces the first concrete permission rule (delegable vs
owner-only) and separates the org connection into ephemeral coordination and
durable state. Parked with #21–#48 for the grill-me session.*