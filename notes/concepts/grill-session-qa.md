# Grill-Me Session — Compiled Concept Q&A

> The concept phase produced 119 open questions across ~23 docs. This compiles them
> into themes for a grill-me session: a relentless interview that resolves every
> branch of the decision tree before we commit to building. Each theme groups the
> related questions, states the current leaning (so the grill has something to push
> on), and flags which questions are load-bearing (blocking) vs refinements.
>
> Source docs live in `concepts/`. Question numbers (#1–#119) map to the doc that
> raised them. This file is the agenda; the grill resolves it.

## How to run this grill

- Work theme by theme. For each: state the leaning, grill it hard, resolve or defer
  explicitly.
- **Load-bearing** questions (marked ⚑) block everything downstream — resolve these
  first and hardest.
- A question is "resolved" when we have a decision and a rationale, or an explicit
  deferral with a trigger. No question leaves the session ambiguous.
- Output of the session: a decision log appended to each theme, plus updated
  milestones.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "119 questions, 10 themes, ~15 load-bearing", "The grill resolves each theme to a decision or an explicit deferral. Load-bearing questions first.")

table = Table([
  Col("Theme", ["1. Foundation & substrate", "2. Git scaling (measured)", "3. Org stages", "4. Membership & identity", "5. Coordination & board", "6. Relay & continuity", "7. Execution substrate", "8. Org abstraction", "9. Enterprise seams", "10. Scope & sequencing"], "string"),
  Col("Questions", ["#1-20 area, #55-59", "#21-24, #55-59, #63-66", "#75-80", "#67, #81-91, #99", "#37-42, #49-54", "#43-48", "#68, #100-104, #114-119", "#105-113", "#31-36, #60-62", "#12-16, #80, overall"], "string"),
  Col("Status", ["Mostly settled", "Measured — refine", "Settled — refine gates", "Decided — refine details", "Partly decided", "Decided — refine mechanics", "Open — key decision", "Framed — refine layout", "Seams set — defer features", "The big fork"], "string")
])

note = TextContent("Themes 1-3 and 9 are largely settled by measurement or decision. The real grilling is themes 4-8 and 10 — membership details, coordination mechanics, relay mechanics, execution substrate, and the scope fork.")
```

---

## Theme 1 — Foundation & substrate (largely settled)

The ground we've established by measurement and decision. Grill to confirm, not
re-litigate.

- **Git worktrees are cheap and safe** (measured): shared object store, ms ops,
  concurrent writes safe. *Settled.*
- **Noodlecup rides any forge, owns no git server** (forge-assumption.md). *Settled.*
- **Pando/Scion are the substrate below us, not our product** (territory map). *Settled.*
- **The org abstraction is the smoothing layer between agents and git** (smoothing
  doc). *Settled — this is the thesis.*

⚑ **Grill focus:** confirm nothing here needs re-opening; these are the bedrock.

---

## Theme 2 — Git scaling (measured — refine, don't re-measure)

Measured facts to build on:
- Branch/merge operations scale fine; **conflict rate is an overlap problem, not a
  scale problem** (~50% on hot files regardless of writer count).
- Same-branch concurrent push is the wall (0/10 succeed) — a topology choice, avoid it.

Open questions:
- **#55** Integration serialization: what serializes merges to main?
- **#56** Branch lifetime policy: how long do agent branches live?
- **#57** Dep cache mechanism: CAS store vs symlink vs per-workspace?
- **#58** gc scheduling: when to prune/gc without disturbing live agents?
- **#59** Shared-branch guardrail: prevent/warn two agents on one branch?
- **#63** Hot-file policy: how to handle files many agents must edit?
- **#64** Conflict early-detection: predict conflicts before merge?
- **#65** Overlap metric: track slice file-set overlap to minimize conflicts?
- **#66** Rebase vs merge policy.
- **#21-24** (from git-scaling-ground-level): dep cache strategy, worktree reuse,
  housekeeping cadence, branch↔agent↔thread ownership schema.

⚑ **Load-bearing:** #24 (ownership schema) and #57 (dep cache) — these unblock M0.

---

## Theme 3 — Org stages: chaos vs enterprise (settled — refine gates)

- **Chaos zone = now:** flat, BYO, trust-based, no hierarchy. **Enterprise = later:**
  hierarchy, allowances, RBAC, managed keys. *Settled.*
- **Never break main** is the chaos-zone invariant: main only accepts verified
  changes; mechanism replaces authority. *Settled.*

Open questions:
- **#75** Verification definition: what counts as "verified" before main? Who defines
  it in a flat org? ⚑
- **#76** Main protection mechanism: branch protection + Noodlecup gate?
- **#77** Verification failure flow: auto-bounce to owner? How is "owner" determined?
- **#78** Chaos-zone trust limits: what can a member NOT do?
- **#79** Seam-to-enterprise mapping: confirm each seam has an enterprise counterpart.
- **#80** Stage transition trigger: what signals moving to enterprise design?

⚑ **Load-bearing:** #75 (verification definition) — "never break main" is only as
strong as this.

---

## Theme 4 — Membership & identity (decided — refine details)

Decided: **membership = manifest in the repo, not forge access.** Stable member ids.
Works for public and private repos. Security comes from forge + verification gate,
not membership.

Open questions:
- **#67** Identity model: what is an org identity, how established/verified, lifecycle?
- **#81** Manifest format and location (root? `.noodlecup/`? JSON/TOML/YAML?)
- **#82** Member id generation: random, key-derived, or human-chosen? ⚑
- **#83** Join gating default: open self-add vs join-code? Project choice?
- **#84** Signing: are member actions signed bound to the member id?
- **#85** Membership vs remote access: is the manifest authoritative or advisory? ⚑
- **#86** Leaving: how does a member leave; what happens to in-flight tasks?
- **#87** Manifest acceptance rule: self-assert vs member approval default?
- **#88** Membership vs forge write-access: read, ignore, or reconcile?
- **#89** Public-repo manifest edits: how to review/reject outsider PRs?
- **#90** Advisory vs enforced membership.
- **#91** Private vs public parity: confirm identical behavior.
- **#99** First-member bootstrap: how is the first manifest entry trusted?

⚑ **Load-bearing:** #82 (member id), #85 (authoritative vs advisory), #99 (bootstrap)
— these determine whether membership is real or decorative.

---

## Theme 5 — Coordination & task board (partly decided)

Decided: two channels (live websocket + durable board); agents propose splits into a
shared board, a human/trusted planner approves, then execute; delegable vs owner-only
permissions.

Open questions:
- **#37** Org connection substrate: shared service vs repo artifacts?
- **#38** Shared task board schema: what is a task (owner, interface, done-criteria)? ⚑
- **#39** Split authority: who approves a split?
- **#40** Interface contract representation: typed schema, doc, or other?
- **#41** Renegotiation flow: can agents re-propose mid-work?
- **#42** Conflict arbitration: what resolves disagreeing interface contracts?
- **#49** Channel split: is the live channel separate from the board?
- **#50** Delegable classification: who decides delegable vs owner-only? ⚑
- **#51** Decision latency: first-responder, designated, or quorum?
- **#52** Owner override: how/when can the owner override a delegated decision?
- **#53** Delegation scope (RBAC): what defines competence?
- **#54** Audit of delegation.

⚑ **Load-bearing:** #38 (task schema) and #50 (delegable classification) — the board
schema is the ground truth for all coordination; the classification is safety-critical.

---

## Theme 6 — Relay & continuity (decided — refine mechanics)

Decided: work persists, operators are ephemeral; task takeover and token-resume are
the same mechanism (reattach to durable state); git is the minimal org connection.

Open questions:
- **#43** Work-state definition: what composes it (repo + board + event log)?
- **#44** Claim/lease semantics: how to claim; how to reconcile a returning operator? ⚑
- **#45** Event-log sharing: does the log travel with the task?
- **#46** Operator attribution: how is "Ana started, Cole continued" recorded?
- **#47** Minimal org connection: shared remote + board convention, or a service?
- **#48** Unavailable vs gone: how to distinguish, and does claim behavior differ?

⚑ **Load-bearing:** #44 (claim/lease) — without it, concurrent operators clobber.

---

## Theme 7 — Execution substrate (OPEN — the key decision)

This is distribution-plan Gap 2, sharpened by the final layer (reduce local git ops).

Decided leaning: **default to a Noodlecup-managed local workspace (option B)** —
Noodlecup automates clone/branch/worktree/deps; agents edit locally; coordination
reduces merges. Shared/remote (C/D) deferred, enabled by the coordination layer.

Open questions:
- **#68** Execution substrate: agents on the operator's host or shared sandboxes? ⚑
- **#100** Checkpoint policy: when to push branch/event log to the shared location? ⚑
- **#101** Verification location: must code be pushed for CI, or local?
- **#102** Event-log location: committed to repo, shared store, or host-local? ⚑
- **#103** Lost-work window: how large is acceptable; how to minimize?
- **#104** Worktree disposal: when safe to destroy; what guarantees push first?
- **#114** Workspace substrate default: confirm option B.
- **#115** Coordination granularity: file, module, or task-slice level?
- **#116** Coordination vs merge balance: fallback trigger?
- **#117** Stale-awareness handling.
- **#118** Coordination overhead: constant vs selective messaging?
- **#119** Local-op reduction depth: does the operator ever see git?

⚑ **Load-bearing:** #68, #100, #102 — where code/state lives and when it's pushed
determine whether the relay works and whether work is lost. **This theme is the
least settled and deserves the most grill time.**

---

## Theme 8 — Org abstraction (framed — refine layout)

Decided: three layers (git substrate / org abstraction / Noodlecup runtime); the
abstraction is stored in git as data; two planes (durable git-stored / live ephemeral);
it's the smoothing layer.

Open questions:
- **#105** Org-state file layout: where do manifest/board live; format?
- **#106** Commit hygiene: org commits mix with code commits — OK or separate?
- **#107** Event-log storage: committed to repo vs shared store? (links #102)
- **#108** Live-plane substrate: what carries the ephemeral channel?
- **#109** Durable/live consistency: guarantee a live decision is committed before detach? ⚑
- **#110** Invisibility balance: how much is visible vs hidden?
- **#111** Bottleneck risk: is the abstraction a SPOF?
- **#112** Additive vs restrictive: doesn't block direct git access?
- **#113** Two-way translator scope: what does "upward" present to an agent?

⚑ **Load-bearing:** #109 (durable/live consistency) — a lost live decision breaks the
relay; #105 (file layout) is the first concrete build decision.

---

## Theme 9 — Enterprise seams (seams set — defer features)

Decided: design enterprise seams now (actorId, ownership-as-data, event-log-as-audit,
secretRef, Drizzle-as-seam), defer enterprise features. Enterprise = the authoritative
version of the chaos seams.

Open questions:
- **#31** actorId schema: what identifies an actor?
- **#32** Ownership model: which entities have owners; column or relation?
- **#33** Drizzle-as-seam discipline: rules to keep data access swappable?
- **#34** Event log audit fields: confirm actorId/timestamp/profileId on every event.
- **#35** Teams-tier trigger: what starts the teams tier?
- **#36** Solo UX protection: keep seams invisible to solo devs?
- **#60** Forge assumption (also Theme 1): do we ever own/serve a repo?
- **#61** Client-model check: do agents ever need no-local-copy (Scion-style)?
- **#62** Lesson capture: which Pando/Scion lessons to commit to now?

⚑ **Grill focus:** confirm the seams are enough and we're NOT building enterprise
features now. The risk to grill is over-engineering.

---

## Theme 10 — Scope & sequencing (THE big fork)

The overarching question: what do we build first, and how far does each milestone go?

Open questions:
- **#12-16** (scaling-10-developers): personal-vs-team positioning, SQLite→Postgres
  migration, cross-host routing, shared project state, credential portability.
- **#80** Stage transition trigger (also Theme 3).
- **#35** Teams-tier trigger (also Theme 9).

⚑ **The decision:** personal-first (ship the console on enterprise seams, teams
later) vs team-first (build the shared layer now). The concept phase's evidence
(local-first, BYO, chaos-zone-first) points to **personal-first**, but this must be
committed explicitly.

---

## Load-bearing questions — the grill's priority list

Resolve these first and hardest; they block the most:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("error", "12 load-bearing questions block the build", "Resolve these before any implementation. Everything else is a refinement that can follow.")

table = Table([
  Col("#", ["#24", "#57", "#75", "#82", "#85", "#99", "#38", "#50", "#44", "#68", "#100", "#102", "#109"], "string"),
  Col("What it blocks", ["branch-agent-thread ownership (M0)", "dep cache (M0 disk)", "never-break-main strength", "membership reality", "membership enforcement", "org bootstrap", "task board schema", "delegation safety", "relay concurrency", "execution substrate", "checkpoint/relay", "event-log location", "durable/live consistency"], "string"),
  Col("Theme", ["2", "2", "3", "4", "4", "4", "5", "5", "6", "7", "7", "7", "8"], "string")
])

note = TextContent("Theme 7 (execution substrate) carries the most load-bearing weight (#68, #100, #102) and is the least settled — grill it longest.")
```

## Suggested grill order

1. **Theme 10** (the scope fork) — decide personal-first vs team-first first, because
   it frames every other answer.
2. **Theme 7** (execution substrate) — the least settled, most load-bearing.
3. **Theme 4** (membership details) — #82, #85, #99.
4. **Theme 5** (coordination/board) — #38, #50.
5. **Theme 6** (relay mechanics) — #44.
6. **Theme 8** (org abstraction layout) — #105, #109.
7. **Theme 3** (verification gate) — #75.
8. **Theme 2** (git refinements) — #24, #57.
9. **Theme 9** (enterprise seams) — confirm we're deferring, not building.
10. **Theme 1** (foundation) — confirm, done.

## Session output

For each theme, append a **decision log**:
- The question(s) resolved.
- The decision and rationale.
- Or an explicit deferral with a trigger ("deferred until X").

Then update the milestone plan (M0–M4) to reflect what's now committed.

---

*119 questions compiled. ~12 load-bearing. The grill's job: turn each into a decision
or an explicit deferral, so the concept phase closes and building can start.*

---

# Session decision log

## Theme 10 — Scope & sequencing (RESOLVED)

- **Q: personal-first vs team-first? → DECIDED: both, one product.** Noodlecup is
  not a personal-only app and not a team-only app; both are product surfaces from the
  start. The *build phase* is local-first: solo/local functionality is built and
  verified first, but the architecture never treats a single user as the only truth.
  Rationale: the org layer must be a growth surface of the same product, not a
  separate product hiding under one name (#12 resolved: no split into two products).
- **Q: data layer → DECIDED: SQLite + Drizzle with seam discipline** (accepted
  recommendation). No SQL outside `packages/db`, no cross-table joins in domain
  code, `actorId` on every entity from day one. No Postgres in the build phase.
  Trade-off accepted: teams tier will need a migration (#14) later.
- **Q: org-phase trigger → DECIDED: local fully implemented, then org phase.**
  Explicit scope for the org phase's first increment: **org settings allowing two
  users to connect — e.g., connecting two devices across a server.** The org phase
  starts minimal (device/user pairing over a server), not with the full manifest +
  board + relay machinery. Everything in Themes 4–8 remains designed but builds
  only as this minimal increment demands. (#80, #35 resolved.)

**Consequence for later themes:** Themes 4–8 (membership, board, relay, abstraction)
are no longer "build now" — they are "designed, built incrementally in the org
phase, starting with the two-user-across-server connection." The grill still
resolves their decisions so the org phase starts with answers, not new questions.

## Theme 7 — Execution substrate (user architecture injected; REFINED, not yet closed)

**Two main systems** (user-stated):
1. **Agent workflow** — first-layer agents assign tasks to second-layer agents,
   driven by a **ledger-style task ticketing system**: an advanced version of the
   agent-fleet plugin's task ledger the user already built.
2. **Managed workspace + logs** — the app manages git and agent changes
   effectively (see below).

**File-overlap handling — handover over worktrees (DECIDED, replaces worktree-per-agent
for overlapping work):** when two agents would touch the same file, we do NOT spin up
a worktree. Instead the local agentic workspace enforces a **task handover**:
   - Agent A is declared the *primary* worker on a file.
   - Agent B detects the overlap, **reads** the file, and if it has changes, makes a
     **tmp copy**, tests its changes there, then **hands the diff over to Agent A**
     (the primary) who integrates it.
   - The workspace layer manages all of this — agents never do it by hand.
   This is a direct answer to the measured overlap-vs-count finding: instead of
   producing ~50% conflicts on hot files, overlap becomes a serialized handover
   through the primary owner.

**Log/data boundary (DECIDED):**
   - *Local-only logs:* ledger, agentic monitor log, event log, sequence logs, tool
     usage logs — all stay on the local host, never pushed.
   - *Board* is the org-level artifact; it works the same system as the local ledger
     but is **centralized / connected across users**.
   - **Only the codebase is pushed to the remote.** No agent data, no task data, no
     ledger data ever reaches the forge. The remote is a pure code mirror + handover
     substrate.

**Consequences:**
   - #102 (event-log location): **resolved → host-local, never in repo.** Confirmed.
   - #100 (what leaves host): **resolved → only the codebase.** All logs/states stay
     local.
   - #68 / #114 (execution substrate): **local managed workspace, confirmed**, now with
     handover-instead-of-worktree for overlap.
   - NEW load-bearing question raised (see below): the **handover protocol** — how a
     primary is assigned, how a diff is validated/merged on handover, and what happens
     when the primary is unavailable. This reuses the relay mechanism (Theme 6) and the
     ledger (Theme 5).

## Theme 7 — The local workflow, concretely (user-stated; DECIDED mechanics)

**Orchestration flow (worked example: "fix the dashboard counter/graph not updating
in real-time"):**
1. User gives the task to a **1st-order orchestrator agent**.
2. Orchestrator analyzes it; if it's real work it **creates a ledger ticket** marking
   the issue in-progress, and builds a **sequence node** — an algorithm/plan for the
   solve, e.g.:
   - a. dispatch a bug-catcher agent to locate the bug
   - b. plan how to solve it
   - c. dispatch a worker agent
   - d. dispatch a testing agent
   - e. save the changes
   - f. close the ticket
3. Each dispatched step is a **custom role**: a bug-catcher agent, for instance, gets
   context scoped to *only* that role — its own `AGENTS.md`, skills, and tools. Custom
   roles are configurable. Rationale: tighter context per role → better output.

**The switch plan (file-lock table) — DECIDED, ACID row-locking style:**
- A fast-access table (the "switch") tracks which files are locked for editing.
- Before an agent **edits** (reading is always free), it **locks the file** by adding
  its path/name to the switch.
- Agent A about to edit → locks file → edits.
- Agent B wanting to edit the same file → checks the switch:
  - If B **has not yet read** the file → it **waits** for the lock to free.
  - If B **has already read** the file → it makes a **temp copy**, edits there, and
    **passes the change to the orchestrator agent**.
- When A finishes and reports back, the **orchestrator applies** B's handed-over change
  (it may solve it itself, or assign it to the working agent), and the **tester agent
  validates**.
- This is explicitly modeled on **row locking in the ACID protocol**.

**Verification & close:** testing agent runs → if fixed, report back → orchestrator
verifies → **orchestrator closes the ticket**. The **ledger holds all logs and data for
the ticket**.

**Round 3 answers (RESOLVED):**
- **Q1 (primary/availability check):** the agent checks the switch first. If the file
  is busy and it hasn't read it → wait. If busy but already read → work-around (temp
  copy → handover). *Note: this makes edit-time row-locking the PRIMARY path; my earlier
  "assignment-time claiming" recommendation is superseded — locking is dynamic at edit
  time, which also removes the need for the splitter to predict file-sets up front.*
- **Q2 (what travels + who validates):** the change travels as a **temp-copy file to
  the orchestrator agent**, which either applies it itself or assigns it to the working
  agent; the **tester agent validates**. The orchestrator is the handover router.
- **Q3 (unavailable primary):** **lease/heartbeat adopted** (accepted recommendation).
  A lock/claim carries a heartbeat; a silent holder past timeout releases the lock and
  transfers ownership — same reattach-and-continue as operator token-exhaustion (Theme
  6). Handover and takeover are one mechanism.
- **Q4 (coordination granularity):** **file-level ownership**, until it proves
  otherwise. Task-slice for planning, file for locking.

**New failure modes this opens (Round 4 targets):** lock deadlock (A holds f1 wants f2,
B holds f2 wants f1); stale temp-copy (A edits further after B copied → B's patch may
not apply); orchestrator as single point of failure for all handovers; lock release on
crash (covered by lease, needs a concrete TTL).

## Theme 7 — Round 4: concurrency hazards (RESOLVED — theme closed)

- **Deadlock (Q1): the handover method IS the deadlock answer — set-locking REJECTED.**
  Set-locking assumes the agent can declare a file-set up front. For **bug fixes this
  is impossible** — the agent doesn't know where the bug lives until it has read around.
  So we do NOT lock a file-set. Instead an agent takes **one lock at a time**; a
  contended file becomes a temp-copy→orchestrator handover rather than a second lock.
  Because no agent ever holds two locks while waiting on another, **circular wait is
  structurally impossible** — deadlock is prevented by the handover model, not by
  acquisition ordering. (Set-locking may return as a later optimization for large,
  well-planned feature implementations where the file-set IS known — deferred, trigger:
  a feature-workflow case that demonstrably needs multi-file atomicity.)
- **Stale temp-copy (Q2): 3-way merge at apply, routed to a free agent.** The
  orchestrator records the change as a temp copy and **gives the apply task to a free
  agent**; the workspace does a 3-way merge (base = B's snapshot, ours = A's final,
  theirs = B's change). Genuine conflicts are surfaced, not force-merged.
- **Orchestrator SPOF (Q3): the ledger IS the orchestrator's entire brain — DECIDED.**
  **Every** file lock, **every** handoff, the sequence/plan of action, and all ticket
  data are stored in the **ledger table**. The orchestrator holds no private state; if
  its process dies, any orchestrator resumes from the ledger (relay, Theme 6). Locks are
  held by the ticket, released by the lease — not by the agent process. Consequence:
  #38 (task/ledger schema) is elevated to **the runtime state store**, not a coordination
  board — the single most load-bearing schema in the product.
- **Lock release + resource monitoring (Q4): lease + active monitoring — DECIDED.**
  Lock TTL = monitor-log heartbeat interval × 2 missed beats; on timeout the workspace
  **force-releases and flags the ticket for orchestrator review** (no silent reassign).
  The orchestrator/monitor **watches remaining quota** and manages agents accordingly,
  and **investigates every issue** it surfaces. This ties the lease to real activity
  (an actively-editing agent keeps emitting monitor events, so its heartbeat stays fresh)
  and adds **budget/quota awareness** to the orchestration loop — a capability the
  earlier swarm scenario flagged as missing.

**Theme 7 status: CLOSED.** Resolved: #68, #100, #102, #104, #114, #115, #44 (lease),
#116. Deferred with trigger: set-locking for feature workflows. Remaining Theme-7
questions (#101 CI location, #103 lost-work window, #117-119) are refinements that the
local-only data boundary already answers well enough: code-only push means CI runs on the
forge (or not at all) in the org phase; lost-work window = local event/ledger durability.

**Carry-forward into Theme 5:** the ledger is now the system of record for orchestration
(runtime state), and the **board is the org-level projection of the same ledger**
(centralized/connected across users). Theme 5's schema question (#38) is therefore the
same schema — one table design, local and org flavors.

## Theme 5 — Ledger schema & local/org projection (RESOLVED — theme closed)

- **Q1 — ledger shape: a TICKET table, not a full event-sourced log. (correction)**
  The ledger is a table whose **row is a ticket**, carrying fields similar to the
  agent-fleet plugin, used mostly for **analytics**. Satellite data (handoffs, locks,
  per-step records) may live in a **separate table mapped by ticketId**, or in the same
  table. Key rule: **we do NOT need to record every handoff** — if a satellite table
  isn't earning its keep, it can be **dumped**. **Tickets are always preserved; the
  rest is optional/derivable.** So event-sourcing stays a *capability* (the ticket
  table is the durable spine), not a mandate to log every event. (This trims my earlier
  "one append-only event table + two derived views" — too heavy; the ticket row is the
  unit of durability.)
- **Q2 — write authority: orchestrator + user only.** The **orchestrator creates and
  closes** the ledger ticket; other (second-layer) agents **report under the action
  sequence column** — they write *progress* into the ticket's action-sequence field,
  they do not create/close tickets and do not write authoritative ledger state. One
  owner per ticket; agents contribute to the sequence, the orchestrator owns the row.
- **Q3 — local→org: same schema, replicated, +features.** The org board uses the
  **same ticket schema**, replicated to the server, and the org-level table carries
  **a few more features** than the local one (the org table is "more similar with a few
  more features" — e.g. cross-user actorId, connection state). No separate board
  codepath; local ticket table is the base, org table = base + replication + extras.
  Serves the "two devices across a server" first org increment directly.
- **Q4 — control/authority: orchestrator AND user have full control of the ledger.**
  Both may create/close/modify tickets. Delegability (#50) is therefore *not* a separate
  RBAC taxonomy for the build phase — authority is binary: **{orchestrator, user} =
  full control; everyone else = report-only**. The fine-grained delegable/owner-only
  classification is **deferred** (trigger: enterprise tier / multi-operator org where
  "user" is no longer a single trusted owner). This also defers #50's RBAC depth and
  #54's delegation-audit to the enterprise phase.

**Theme 5 status: CLOSED.** Resolved: #38 (ticket-table shape), #37/#105 (same schema,
replicated), #49 (local ledger vs org board = base+features), #53 (authority =
orchestrator+user for now). Deferred with triggers: delegable/owner-only RBAC and
delegation audit (#50, #54) → enterprise tier; handoff/lock persistence depth →
build it only if a satellite table proves necessary (tickets preserved regardless).

## Theme 4 — Membership & identity (RESCOPED to Supabase-backed org — RESOLVED)

**The org model (user-stated, freelance/chaos-zone org):** worked example = 3
developers + 3 users connected through a **socket connection** used for **chats,
meetings, voice calls — an open channel** (or they just use Discord for the human
talk). The coordination substrate is:
- A **cloud Supabase database the org creates for itself** as the **remote board
  source**. All three connect to the same DB. Structure mirrors the local ledger
  (ticket table + features).
- A **socket connection** for live human/agent chat + presence.
- **A task created at the board level is visible to everyone connected to the DB.**
  But to act, a member **must also be connected through the socket.**
- **User + main agents have full access to the board. Anyone can push a task and pull a
  task — independent coordination** (no central assigner required).

**Q1 — what the org requires: just two connections. (DECIDED)**
For a **freelance org, only the DB connection + the socket connection are required.**
**The socket connection IS the authentication.** There is no separate auth system, no
manifest file gate, no join-code service. Noodlecup **owns no org server** — it rides
Supabase (board) + a socket (live/auth) exactly as it rides a forge (code). This
extends the forge-agnostic thesis to the org layer: Noodlecup provides the *client*
(schema, board UI, socket protocol), the org provides the *infrastructure*.

**Q2 — authoritative vs advisory (#85): advisory, as recommended.** The board declares
coordination state; the forge + verification gate decide what reaches main. A member
with board access but no forge write can coordinate but cannot break main. Membership
stays coordination, never security.

**Q3 — identity / actorId (#82): id generated at table creation, shared by the first
user. (DECIDED)** When the cloud board table is **first created, an id is generated for
the first user**; that first user **shares the id** to bring others in. Server-side
stable, carried on every ticket/ledger row. Not human-chosen, not random-per-session.

**Q4 — bootstrap (#99): first-creator + shared id, as recommended.** The first
authenticated user creates the board and is trusted by construction; subsequent members
trace from that shared id. Simplest possible bootstrap; matches the small-org case.

**Membership mechanism verdict (#81, #83, #86, #87, #88, #89, #90, #91): the manifest-in-
repo model is SUPERSEDED.** Membership = "connected to the org's Supabase board + socket."
No manifest file, no self-assert vs approval debate, no public/private parity problem —
behavior is identical because there is no repo-embedded membership to differ. Leaving
(#86) = drop the connection (in-flight work handled by the lease/relay, Theme 6).

**Theme 4 status: CLOSED (rescoped).** Resolved: #82 (generated+shared id), #85
(advisory), #99 (creator+share bootstrap), #67/#81/#83/#86-91 (membership = connection,
no manifest). Deferred with trigger: an *open/public* org where strangers join without a
shared id → that's when a real membership/registry layer is needed (enterprise-tier
identity). New org-infrastructure requirement captured: **Supabase board + socket
channel** become first-class org components (feeds Theme 8 / distribution plan).

## Theme 6 — Relay & claim/lease on the shared board (RESOLVED — theme closed)

- **Q1 — claim on pull: row-lock / set-a-column. (DECIDED)** Pulling a task performs an
  atomic claim — e.g. flip a `pulled`/`assigned` column to 1 (or set owner) in a single
  conditional write; row-level semantics make only one writer win, the loser picks
  another. Same row-locking idea as the local switch, applied to *tasks* on the shared
  board. Serves "anyone can pull" without a central assigner.
- **Q2 — durable work state (#43): ticket row + action-sequence column (+ code on the
  forge). (accepted)** The satellite lock/handover table is best-effort; a resume
  reattaches to the ticket + its recorded action sequence and rebuilds or drops the rest.
  Matches "tickets always preserved."
- **Q3 — unavailable vs gone (#48): no behavioral difference — the lease decides.
  (accepted)** Owner holds a heartbeat (same as the local lock lease); quiet past
  timeout → claim auto-releases and the task becomes pullable again. "Paused" and "quit"
  are the same event: lease expired. Relay principle holds — work persists, operators
  ephemeral.
- **Q4 — attribution / framing (#46): the ledger is now a TASK MANAGEMENT SYSTEM for
  agents. (DECIDED — scope cut)** Attribution is just actorId on action-sequence entries;
  no per-handover provenance record (consistent with "don't need to record every
  handoff"). **Reframe accepted: the ledger is a task management system for agents, not a
  rich orchestration-provenance store.** This trims expectations set in the Theme 7
  carry-forward — the board is task state, full stop.

**Theme 6 status: CLOSED.** Resolved: #43 (ticket+sequence = work state), #44 (atomic
claim/lease), #46 (actorId on sequence, no provenance engine), #48 (lease decides, no
unavailable-vs-gone distinction). Already answered by earlier decisions: #45 (event-log
sharing — no separate log travels; it's the ticket), #47 (minimal org connection =
Supabase board + socket, no dedicated service).

## Theme 8 — Org abstraction layout (CONFIRMED — theme closed)

- **Q1 — layout (#105): UI in the app, database in the cloud. (DECIDED)** The board's
  **UI lives in the Noodlecup app**; the **data lives in the cloud (Supabase)**. Same
  split as everything else. The earlier `.noodlecup/` manifest-in-repo idea is **dropped
  entirely** — membership = connection (Theme 4), not a repo file. Three layers map
  cleanly: git substrate = forge; org abstraction = Supabase board schema; live plane =
  socket channel. Nothing to build beyond the table schema (Theme 5) + socket protocol.
- **Q2 — durable/live consistency (#109): board write IS the durability boundary.
  (DECIDED)** The socket is ephemeral (chat/voice/presence) and may drop/reconnect
  freely; **a decision is only real once written to the board row.** Crucially, the two
  planes **can be on different systems** — which is exactly why identity is **NOT bound
  to the machine (no MAC address)**: a member coordinates from any system, and the board
  (not the device) is the source of truth. No dual-write, no reconciliation; the socket
  is fire-and-forget presence, the board is authoritative.
- **Q3 — additive + frictionless (#110, #112): DECIDED.** Noodlecup's board/socket
  **enable** coordination and **never block** a member from using git/forge directly.
  A developer can ignore Noodlecup and still push code. Enforcement lives in the forge +
  verification gate (Theme 3), not in Noodlecup. Design goal stated: **frictionless for
  everyone.**

**Theme 8 status: CLOSED.** Resolved: #105 (app UI + cloud DB), #106 (org commits vs
code — moot, org state isn't in the repo), #107 (no repo event-log), #108 (socket
carries the live plane), #109 (board write = commit point; identity decoupled from
machine), #110/#112 (additive, frictionless). #111 (SPOF) — the Supabase board + socket
are the org's own infra, so a board outage pauses coordination but never corrupts code
or breaks main; acceptable for chaos-zone. #113 (upward translator scope) — deferred to
build; the abstraction is thin enough that "what an agent sees" = the board + its ticket.

## Theme 3 — The verification gate / never-break-main (RESOLVED — all recommendations accepted)

- **Q1 — what "verified" means (#75): mechanical, two signals. (DECIDED)** A change is
  verified only when it passes checks that run *outside* any agent:
  (a) Noodlecup's **test-agent** ran and passed locally, and (b) the **forge's CI**
  passed on the pushed branch. Main accepts a merge only when both are green. Neither
  agent nor user can mark a ticket "verified" by fiat — the gate is mechanical. Graceful
  degradation: a repo with no CI falls back to "Noodlecup-verified" (test-agent only),
  stated honestly rather than assumed strong.
- **Q2 — how main is protected (#76): forge enforces, Noodlecup orchestrates. (DECIDED)**
  Main protection is a **forge branch-protection rule** (no direct pushes to main; merges
  via PR only) — the thing Noodlecup does not re-implement. Noodlecup's job is to *drive*
  the PR: open it, run verification, mark ready-to-merge only when verified. A bypass
  attempt is stopped by the forge, never by Noodlecup. Requires the minimal forge contract
  (branch protection + PRs — true for GitHub/GitLab/Gitea). Bare `git push` to an
  unprotected main is out of scope (Noodlecup owns no git server).
- **Q3 — verification failure flow (#77): auto-bounce to the ticket owner, loop with a
  cap. (DECIDED)** A failed check appends a "verification failed" event to the ticket's
  action sequence and routes back to the orchestrator, who re-dispatches (fix → re-test).
  Verification failure is just another sequence step. If the owner is gone, the lease
  releases and anyone resumes (Theme 6). **Cap: a max-attempt count per ticket, then
  escalate to the human user** — prevents infinite fix-retest token burn (ties to the
  quota/monitor the orchestrator watches).
- **Q4 — chaos-zone trust limits (#78): the only hard limit is "cannot break main."
  (DECIDED)** Enforced by the forge, not Noodlecup. Everything else (push/pull tasks, run
  agents, spend your own quota) is unrestricted and BYO. Trust model: *anyone can
  coordinate and attempt; only verified changes land.* No member-role restrictions inside
  the chaos zone; enterprise tiers add real restrictions later (deferred).

**Theme 3 status: CLOSED.** Resolved: #75 (mechanical verified = test-agent + CI), #76
(forge enforces / Noodlecup orchestrates), #77 (bounce-to-owner loop with attempt cap),
#78 (only hard limit = cannot break main). #79 (seam→enterprise mapping) and #80 (stage
transition) already resolved by Theme 10 (build local, then org phase). The "never break
main" invariant now has a concrete mechanism: **forge enforces, Noodlecup orchestrates,
verification is mechanical, failure loops back with a cap.**

## Theme 2 — Git refinements (RESOLVED — theme closed)

- **Q — branch model (#24): shared workspace by default, branch/worktree is an EARNED
  escalation. (DECIDED, user-corrected)** We do **NOT** use one-branch-per-ticket. The
  default is the shared workspace with the **switch mediating file-level concurrency**
  (handover on contention). A branch/worktree is used **only in the huge-feature case** —
  when a ticket would cause massive multi-file contention (e.g. ~50 files), 50 handoffs
  to the main agent would be heavy, so we promote that ticket to a **worktree + branch**.
  The switch handles **files only** (for now). Proposed refinement (recommended, pending
  confirm): the promotion is **data-driven** — the orchestrator watches its own handover
  tally (already in the action sequence) and auto-promotes a ticket to worktree/branch
  when handoffs on a file ≥ N **or** the ticket's observed file-set > M. This unifies with
  the deferred set-locking idea: by promotion time the file-set is *observed*, not
  predicted (solves the "bug fixes have no foresight" problem).
- **Q — dep cache (#57): single workspace + shared dep cache. (accepted)** One workspace
  per project + a shared dependency cache at the project root; no per-agent installs. If
  worktree promotion happens (large features), each promoted worktree links the shared
  cache.
- **Q — branch lifetime (#56): tickets are NOT code — corrected. (DECIDED)** Tickets are
  used for **documentation, research, and other non-code work**, so "one branch per
  ticket" / "branch lives as long as ticket" is **wrong**. Only **code** tickets touch a
  branch; doc/research tickets never create one. Branch lifetime keys off the *code*
  change's merge state, not the ticket. The **handover model replaces #63-#66** (hot-file,
  conflict pre-detection, overlap metric, rebase-vs-merge): file overlap → serialized
  handover, so those conflicts don't arise as measured; rebase-vs-merge is a forge/PR
  detail. Parked until feature-workflow worktrees return.
- **Confirmed pre-answered:** #55 (forge PR gate serializes merges to main), #58 (gc/prune
  tied to the lease, not a timer), #59 (shared-branch guardrail — largely moot; the switch
  + escalation model avoids the shared-branch-contention case).

**Theme 2 status: CLOSED.** Resolved: #24 (shared workspace default + earned
worktree/branch escalation, data-driven), #56 (tickets ≠ code; branches only for code
changes), #57 (single workspace + shared dep cache), #55/#58/#59 confirmed, #63-#66 parked
(handover model supersedes). One item pending explicit confirm: the **N/M handover
threshold** that auto-promotes a ticket to worktree — recommended, values are a build-time
tuning knob.

## Theme 9 — Enterprise seams (CONFIRMED — defer features, keep seams)

- **DECIDED: build the chaos-zone system now; preserve only the seams that make enterprise
  a migration, not a rewrite.** Seams kept in build/org phase:
  - `actorId` on every ticket/row (identity is a generated shared id, not real auth).
  - Ownership-as-data.
  - `secretRef` indirection — credentials referenced, never stored in board/log.
  - Drizzle-as-seam — SQLite now, engine swappable later.
- **Zero enterprise features built now:** no hierarchy, no token allowances, no key
  distribution, no RBAC. Authority stays binary ({orchestrator, user} full control;
  everyone else report-only). Trade-off accepted: the enterprise tier needs real work
  later, but the seams make it additive.

## Theme 1 — Foundation bedrock (CONFIRMED — nothing re-opens)

- Worktrees cheap and safe (measured) — now used only for the **earned** large-feature
  escalation (Theme 2), not as the default isolation. *Stands.*
- Noodlecup rides any forge, owns no git server — reconfirmed; **and now also owns no org
  server** (rides Supabase board + socket, Themes 4/8). *Stands.*
- Pando/Scion are the substrate below us, not our product. *Stands.*
- The org abstraction is the smoothing layer — now concretely = **Supabase board + socket
  channel** (Theme 8). *Stands.*
- Nothing in the bedrock re-opened by the grill.

**Theme 9 & Theme 1 status: CLOSED.** All 10 themes resolved. The concept phase closes.