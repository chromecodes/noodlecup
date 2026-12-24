# The Org Abstraction as the Smoothing Layer Between Agents and Git

> Concept phase. Captures the user's framing: the org abstraction's purpose is to
> **smooth the process between multiple agents and git.** This doc articulates what
> "smoothing" means concretely — the friction the abstraction absorbs so that agents
> and git each stay simple. Builds on org-abstraction-layer.md. Cross-references
> multi-agent-orchestration.md, org-collaboration-dashboard.md,
> org-handoff-relay.md, branching-merging-scaling.md, code-existence-by-step.md.

## The framing

The user's point: the org abstraction exists to **smooth the process between multiple
agents and git.** Put differently — agents and git are both simple in isolation, but
combining *many* agents with *one* git repo creates friction. The abstraction is the
layer that absorbs that friction.

- **Git alone is simple:** store objects, move refs, version files. It doesn't know
  about agents, tasks, or members.
- **An agent alone is simple:** take a prompt, edit files, produce a change. It
  doesn't know about other agents or the org.
- **Many agents + one git repo = friction:** who edits what, when do they merge, who
  owns a task, what happens when one leaves, how does work not collide on main.

The org abstraction sits between them and **takes the friction so neither side has
to.** Agents keep acting like simple editors; git keeps acting like simple storage;
the abstraction handles the "many-to-one" complexity.

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "The abstraction absorbs the many-to-one friction", "Agents stay simple editors, git stays simple storage. The org abstraction handles the complexity of many agents sharing one repo and one trunk.")

diagram = Diagram("flowchart LR\n  A1[Agent 1]\n  A2[Agent 2]\n  An[Agent N]\n  OA[Org abstraction\nSMOOTHING LAYER]\n  GIT[Git + main]\n  A1 --> OA\n  A2 --> OA\n  An --> OA\n  OA --> GIT")

note = TextContent("Agents talk to the abstraction, not directly to git's concurrency. The abstraction translates many agents' intent into safe, serialized, verified git operations. That translation IS the smoothing.")
```

## What friction the abstraction smooths

"Smoothing" is not vague — it's a concrete list of frictions the abstraction absorbs.
Each is a place where "many agents + one git" would otherwise break or require human
coordination:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Six frictions the abstraction absorbs", "Each is a point where many-agents-one-git fails without coordination. The abstraction handles it so agents and git stay simple.")

table = Table([
  Col("Friction", ["Concurrency — many writers, one repo", "Ownership — who does what", "Collision — overlapping edits", "Safety — protecting main", "Continuity — operators/agents come and go", "Translation — agent intent to git ops"], "string"),
  Col("Without the abstraction", ["Agents clobber each other; pushes rejected", "Unclear who owns a task; duplicate work", "Merge conflicts on shared files", "Main gets broken by unverified changes", "Work lost when an operator leaves", "Humans manually coordinate everything"], "string"),
  Col("How the abstraction smooths it", ["Task board assigns non-overlapping slices; claim/lease", "Board records owner per task; attribution", "Interface boundaries; slices touch different files", "Verification gate; never-break-main", "Durable work state + event log; relay/resume", "Noodlecup translates board intent into branch/commit/merge ops"], "string")
])

note = TextContent("The abstraction is not extra bureaucracy — it is the mechanism that makes many-agents-one-git safe and parallel. Remove it and you are back to humans manually shepherding agents around a shared repo.")
```

## The smoothing, step by step

Watching a single contribution, the abstraction smooths at each friction point:

1. **Agent starts** → abstraction gives it an isolated **worktree + branch** (smooths
   concurrency + collision: the agent can't touch others' work or main).
2. **Agent works** → abstraction records **ownership** on the board (smooths
   ownership: everyone knows who's doing what).
3. **Agent finishes a change** → abstraction runs the **verification gate** (smooths
   safety: only verified changes are eligible for main).
4. **Change is ready to land** → abstraction performs the **serialized, verified
   merge** (smooths concurrency at the one contended point: integration).
5. **Agent/operator leaves** → abstraction has the **durable work state + event log**
   (smooths continuity: someone else resumes).

At every step, the **agent just edits files** and **git just stores commits** — the
abstraction is doing the coordination between them.

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart LR\n  AG[Agent edits files]\n  AB[Abstraction smooths]\n  GT[Git stores commits]\n  AG -->|simple edit| AB\n  AB -->|safe git op| GT\n  AB -->|isolation, ownership, gate, merge, resume| AB")

note = TextContent("The agent's interface to git is mediated: it edits, the abstraction ensures the edit lands safely. The abstraction is the difference between 'an agent that happens to use git' and 'many agents safely sharing git.'")
```

## Why this is the right place for the complexity

The abstraction is the correct home for the coordination complexity because of where
the alternatives would put it:

| If the abstraction didn't exist... | Where the complexity would go |
|---|---|
| Agents handle coordination directly | Every agent needs org-awareness; N agents = N× the logic; brittle |
| Git handles coordination | Git can't — it has no concept of agents/tasks; you'd bolt on a forge workflow |
| Humans coordinate manually | Back to a human orchestrating agents around a repo — the thing we're replacing |
| **The abstraction handles it** | **One place, understood once, serves all agents and any forge** |

So the abstraction concentrates the complexity in **one layer** instead of
distributing it across every agent, every git interaction, and every human. That's
the architectural payoff: **complexity is centralized where it can be understood and
tested, instead of smeared across the system.**

## What "smooth" means as a design property

For the abstraction to genuinely smooth (not just exist), it should have these
properties:

1. **Invisible to the agent.** The agent should feel like it's "just editing files in
   a worktree." If agents had to consciously manage org protocol, it wouldn't be
   smooth — it would be another burden. The abstraction hides the org machinery.
2. **Invisible to git.** Git should stay "just storing commits." The abstraction
   doesn't change git; it adds meaning on top. (Forge-agnostic, per forge-assumption.md.)
3. **Safe by default.** The smooth path should be the safe path — isolation,
   verification, and serialization happen automatically, not as opt-in steps.
4. **Resumable.** Smoothness includes continuity: if an agent or operator leaves, the
   abstraction has preserved enough state to continue. The relay is smoothing across
   time, not just space.
5. **Attributing.** Every smoothed action is attributed (member id, actorId), so
   smoothness doesn't mean anonymity — accountability is preserved.

## The abstraction's two smoothing jobs

It helps to see the abstraction as smoothing in two directions:

```openui-lang
root = Stack([
  twojobs,
  note
])

twojobs = Card([
  CardHeader("The abstraction smooths in two directions"),
  Table([
    Col("Direction", ["Agents → Git (downward)", "Git → Agents (upward)"], "string"),
    Col("What it does", ["Translates agent intent into safe git ops: isolated branches, verified merges, serialized integration", "Presents git state as agent-friendly context: what's the task, what's mine, what changed, what's safe to build on"], "string"),
    Col("Smooths", ["Many agents writing to one repo safely", "Agents understanding repo state without raw git complexity"], "string")
  ])
])

note = TextContent("Downward: agent intent becomes safe git operations. Upward: raw git state becomes agent-friendly task/context. The abstraction is a two-way translator that makes 'many agents + git' feel like 'one careful developer + git.'")
```

- **Downward (agent → git):** translate what an agent wants to do into safe git
  operations — isolated branch, verified, serialized merge. The agent says "I made a
  change"; the abstraction ensures it lands safely.
- **Upward (git → agent):** present raw git state as agent-friendly context — "here's
  your task, here's what's yours to edit, here's what changed, here's what's safe to
  build on." The agent doesn't parse raw git; it gets oriented context.

The abstraction is a **two-way translator** that makes "many agents + git" feel like
"one careful developer + git."

## The connection to the moat

This framing connects the org abstraction to Noodlecup's core moat (event-sourced
sessions + failure routing):

- **Failure routing is smoothing across failure.** When a change fails verification,
  the abstraction bounces it to the right owner — smoothing the "what do we do now"
  friction so a human doesn't have to triage.
- **Event-sourced sessions are smoothing across time.** The durable event log lets
  work resume after an agent/operator leaves — smoothing the continuity friction.

So the moat capabilities *are* smoothing capabilities. The abstraction's job (smooth
agents↔git) and the moat (portability + failure routing) are the same project viewed
from two angles.

## The honest caveat: smoothing has a cost

Smoothness isn't free, and it's worth naming:

- **The abstraction adds a layer** — agents and git don't talk directly; there's
  Noodlecup in between. That's a component to build, run, and get right.
- **It can become a bottleneck** — if the abstraction is the single point all git ops
  flow through, its reliability matters (the orchestrator-SPOF concern from
  scaling-11-agents.md).
- **Over-smoothing hides control** — if the abstraction is *too* invisible, users may
  not understand what's happening to their code. Smooth should not mean opaque.

The mitigation: keep the abstraction's smoothing **additive** (it makes the simple
path safe) rather than **restrictive** (it doesn't block direct git access when a user
wants it). A user can always use git directly; the abstraction is there to make the
*multi-agent* path safe, not to gatekeep the single-agent path.

## The position, stated

```openui-lang
root = Stack([
  position,
  note
])

position = Callout("success", "The org abstraction is the smoothing layer between agents and git", "Its job is to absorb the many-agents-one-git friction — concurrency, ownership, collision, safety, continuity, translation — so agents stay simple editors and git stays simple storage. It translates agent intent into safe git operations (downward) and git state into agent-friendly context (upward). The moat capabilities (failure routing, event-sourced resume) are smoothing capabilities.")

note = TextContent("This is the clearest statement of what Noodlecup's core layer IS: not a new git, not a new agent, but the smoothing interface that makes many agents and git work together safely. Build it well and the whole system feels effortless; build it badly and it becomes bureaucracy.")
```

## Open questions added

110. **Invisibility balance:** how much of the abstraction should be visible to users
     vs hidden? Smooth should not mean opaque — what's the right transparency level?
111. **Bottleneck risk:** is the abstraction a single point all git ops flow through,
     and how is its reliability/SPOF risk managed?
112. **Additive vs restrictive:** confirm the abstraction makes the multi-agent path
     safe without blocking direct git access for users who want it.
113. **Two-way translator scope:** what exactly does the "upward" direction present to
     an agent (task context, diff summary, safe-build-on hints), and how rich is it?