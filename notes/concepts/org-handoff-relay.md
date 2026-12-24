# Org Handoff as Relay — Work Persists, Operators Are Ephemeral

> Concept theory / brainstorm. The user's org-and-collaboration idea, grounded in
> git as the foundation. Three developers in one org (no hierarchy, kept simple):
> two active (they hop on a video call, plan, dedicate tasks to each other,
> execute), one inactive. When the inactive one comes online and the others are
> unavailable, how does he connect? Two proposed mechanisms: (a) he talks to the
> first-layer agents and splits their process, (b) if an agent ran out of tokens,
> he continues the task where the agent left off.
> Cross-references enterprise-posture.md (seams), org-collaboration-dashboard.md
> (shared task board), remote-dev-branch-flow.md (topology), and the event-sourced
> session moat.

## The scenario, restated

- **Org:** three developers, same org, no hierarchy (deliberately simple for now).
- **Active phase:** Ana and Ben hop on a video call, talk about the project,
  dedicate tasks to each other, plan the process, and execute (their agents do the
  work).
- **The relay moment:** Cole was inactive. He comes online. Ana and Ben are now
  unavailable (busy, offline, or their agents ran out of tokens). Cole has to
  connect into a flow that's already running, without them.

The question is really: **how does a work-in-progress survive a change of
operator?**

## The core principle this reveals

The scenario works only if we accept one idea, and it's the load-bearing idea:

> **The work is the durable thing. The humans (and their agents) are ephemeral
> operators who attach to it, do a stint, and detach.**

Ana, Ben, and Cole are not "three devs who each own their work." They are three
**operators** taking turns on **one shared work state**. When Ana steps out, the
work doesn't step out with her — it stays in the repo, on the task board, in the
event log. Cole attaches to that same state and continues.

This reframes the whole org model. It's not "N developers with N sets of agents."
It's **one persistent work state that N developers operate on, interchangeably.**
The org connection is just the mechanism that lets an operator discover and attach
to the work state.

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "Work persists; operators are ephemeral", "The repo, task board, and event log are the durable work state. Ana, Ben, and Cole are operators who attach, work, and detach. A relay race: the baton is the work, the runners change.")

diagram = Diagram("flowchart LR\n  W[Shared work state\nrepo + board + event log]\n  A[Ana operates]\n  B[Ben operates]\n  C[Cole operates]\n  A -->|attaches / detaches| W\n  B -->|attaches / detaches| W\n  C -->|attaches / detaches| W")

note = TextContent("Nothing is bound to a person. A task is not 'Ana's task' — it's a task in the work state that Ana is currently operating on. When she leaves, the task stays; Cole can pick it up. This is what makes the relay possible.")
```

## Why git is the right foundation for this

The user's instinct to ground this in git is correct, and it's worth saying why
explicitly:

- **Git is already a durable, shared, distributed work state.** Push/pull *is* an
  org connection — no new infrastructure needed for the basic relay. Cole fetches
  and sees everything Ana and Ben produced.
- **Branches = task isolation.** Each task (or each operator's slice) lives on a
  branch, so operators don't clobber each other's in-flight work.
- **Commits = durable progress.** Work that's committed survives the operator who
  made it. Uncommitted work is the only thing that's "stuck" with an operator.
- **The task board and plan can live in the repo** (as committed files), so they
  are versioned, shared, and part of the same durable state as the code.

So the org connection, at its minimum viable form, **is the git remote plus a
convention for where the work state lives.** The shared-store (Model B) is a
later enhancement, not a prerequisite. This keeps the relay achievable *today*,
on local consoles, with just a shared repo.

## The two mechanisms, as one mechanism

The user proposed two ways Cole connects. They're actually the same mechanism
seen from two angles:

```openui-lang
root = Stack([
  table,
  note
])

table = Table([
  Col("Proposed mechanism", ["(a) Cole talks to the first-layer agents and splits their process", "(b) An agent ran out of tokens; Cole continues where it left off"], "string"),
  Col("What it really is", ["Task takeover — Cole reads the work state, claims an in-flight task, and continues it", "Session resume — Cole's agent reloads the task's event log and continues from the last state"], "string"),
  Col("Shared requirement", ["Both need the work state to be durable, shared, and resumable by someone other than the original operator", "Both need ownership to be transferable and the agent's memory to be external to the agent"], "string")
])

note = TextContent("Both are 'attach to the shared work state and continue.' (a) is takeover of a whole task; (b) is resume of a task mid-flight. The enabling machinery is identical: durable shared state + transferable ownership + resumable agent memory.")
```

### Mechanism (a) — Cole talks to the agents and splits their process

Cole doesn't wait for Ana and Ben. He connects to the running flow and asks the
first-layer agents (Ana's and Ben's agents) what's in flight, then takes a slice.

For this to work, the agents must be able to answer, from the work state (not from
a private chat history):
- What tasks exist, and what's their status?
- Which are in-flight, and by whom?
- What's the current plan, and what's left?

That answer comes from the **task board + event log**, which are in the shared
work state. Cole's agent reads them, and Cole claims a task (updating ownership on
the board). The "splitting their process" is Cole carving work out of the
in-flight state — which is safe only because the state is durable and the slices
have interface boundaries (org-collaboration-dashboard.md).

### Mechanism (b) — Cole continues where the agent left off (token exhaustion)

Ana's agent runs out of tokens mid-task. The task is half-done. Cole (or Ben, or
Ana with a fresh budget) resumes it.

This is **exactly the event-sourced session moat**, applied to a human handoff
instead of a host move. The agent's memory *is* the event log. If the log is
durable and shared (committed to the repo, or in a shared store), then "continue
where the agent left off" is just **replay the log, keep going.** The new operator
doesn't need to be the old one; they need the log.

This is the strongest argument for the event-sourced design in the whole project:
**the relay only works if the agent's state is external to the agent and durable.**
A mutable, host-local session can't be handed off. An append-only log can.

## What Cole's onboarding actually looks like

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart TD\n  C[Cole comes online]\n  F[Fetch the repo]\n  R[Read task board + event log]\n  S[See in-flight tasks]\n  T[Claim a task, update ownership]\n  X[Continue: resume the event log or start the slice]\n  C --> F --> R --> S --> T --> X")

note = TextContent("Cole's path: fetch, read the durable state, see what's in flight, claim a task, continue. No dependency on Ana or Ben being present. The work state does the remembering so the operators don't have to.")
```

1. **Fetch** the repo → Cole gets the full current state.
2. **Read the task board + event log** → he sees the plan, the tasks, the statuses,
   and what's in flight.
3. **See the in-flight tasks** → Ana's and Ben's tasks are marked in-progress, with
   their owners and last-known state.
4. **Claim a task** → Cole updates ownership on the board (a commit). In a
   no-hierarchy org, anyone can claim, with attribution recorded.
5. **Continue** → either resume the task's event log (mechanism b) or work the
   slice fresh (mechanism a).

The critical property: **steps 1–5 never require Ana or Ben.** The work state
carries everything they knew.

## The design requirements this surfaces

For the relay to work, the work state must have five properties:

1. **Durable and shared.** The repo + board + event log outlive any operator.
   (Git gives durability; sharing needs a common remote.)
2. **Ownership is transferable.** A task's owner is a field on the board, not a
   property of a person. Claiming is a commit.
3. **Agent memory is external and resumable.** The event log is the agent's state;
   replaying it resumes the task. This is the moat, doing real work.
4. **Operators are attachable/detachable.** Nothing binds a task to a human. An
   operator attaches (fetch + claim), works, detaches (push).
5. **Discovery.** A new operator can answer "what's in flight and what needs doing"
   from the work state alone.

## The hard parts (stated honestly)

The relay is clean in the happy path. Three things need care:

### 1. The concurrency hazard: Cole claims a task Ana is still on

Ana is "unavailable" but not *gone* — she might be back in five minutes. If Cole
claims her in-flight task and Ana returns, they're both on it. This needs a
**lease / claim mechanism**: a claimed task is marked with an owner and a
timestamp, and a returning operator sees "this was claimed by Cole while you were
away" and reconciles (continue together, hand back, or split). Optimistic
concurrency on the board, with attribution, keeps it honest without a lock server.

### 2. The event log must actually be shared

In the current design, the event log is host-local. For Cole to resume Ana's
agent's work, **the log has to travel** — committed to the repo, or in a shared
store. This is the shared-state corner from enterprise-posture.md, and the relay
scenario is the first case where it's not optional. (The git-repo fallback: commit
the event log or its checkpoint into the repo as part of the work state.)

### 3. Attribution vs. identity

When Cole resumes Ana's task, the work is attributed to the **task**, and the
operator changes mid-task. The `actorId` seam (enterprise-posture.md) must record
*who operated when*, so the audit trail shows "Ana started, Cole continued." The
task's history is continuous; the operator is not.

## How this connects the dots across the project

This scenario is the unifying one — it pulls together threads from earlier docs:

- **Event-sourced sessions (the moat)** — mechanism (b) is resume-from-log, which
  is the moat's core capability, now applied to human handoff.
- **Shared task board (org-collaboration-dashboard.md)** — the board is the
  discovery + ownership surface that makes claiming possible.
- **Enterprise seams** — `actorId` gives attribution across operator changes;
  ownership-as-data gives transferable ownership; the shared-state corner is now
  mandatory, not optional.
- **Git ground level** — the relay runs on worktrees + branches + a shared remote,
  all measured as cheap and safe.
- **The personal-vs-team fork** — the relay is a *teams-tier* capability, but the
  git-repo fallback means a minimal version works even on local consoles today.

## The tentative position

```openui-lang
root = Stack([
  position,
  note
])

position = Callout("success", "Model the org as a relay on a durable work state", "One shared work state (repo + task board + event log); developers are ephemeral operators who attach, claim tasks, and detach. Task takeover and token-exhaustion resume are the same mechanism: reattach to the durable state and continue. Git is the minimum viable org connection; the event log makes resume native.")

note = TextContent("This is the clearest statement yet of what Noodlecup's teams tier actually is: not 'share a repo,' but 'share a durable, resumable work state that operators rotate through.' The moat (event-sourced sessions) is what makes the resume part possible.")
```

## Open questions added

43. **Work-state definition:** what exactly composes the "work state" — repo +
    board + event log? Is the event log committed to the repo, or referenced?
44. **Claim / lease semantics:** how does an operator claim an in-flight task, and
    how does a returning operator reconcile a task claimed while they were away?
45. **Event-log sharing:** does the agent's event log travel with the task (so any
    operator can resume), and where does it live — repo, shared store, or both?
46. **Operator attribution:** how is "Ana started, Cole continued" recorded on a
    single task's history (the actorId-across-operators question)?
47. **Minimal org connection:** what's the smallest viable org connection — just a
    shared git remote + board convention, or does it need a service?
48. **Unavailable vs. gone:** how does the system distinguish "Ana is briefly away"
    from "Ana has left the project," and does the claim behavior differ?

---

*This scenario elevates the event-sourced session moat from a session feature to
the enabler of human handoff — the relay is only possible because agent state is
durable and resumable. Parked with #21–#42 for the grill-me session.*