# Noodlecup — Grill-Me Decision Brief

> Output of the grill-me session over `concepts/grill-session-qa.md`. All 10 themes
> resolved; all 119 open questions turned into a decision or an explicit deferral.
> This is the committed design the concept phase hands to the build. Paste-ready for a
> spec or M0 plan.

## The product in one paragraph

Noodlecup is an agentic orchestration console (not an IDE). A user gives a task to a
**1st-order orchestrator agent**, which creates a **ledger ticket**, builds a **sequence
plan** (dispatch bug-catcher → plan → worker → tester → save → close), and drives
second-layer agents through it. Agents run in a **Noodlecup-managed local workspace**
where a **switch plan** (file-level row locks) and a **handover protocol** mediate
concurrency. **Only code is pushed to a forge; all agent/task/ledger data stays local.**
For multi-user orgs, the same ticket system is **replicated to a cloud Supabase database
the org creates itself**, with a **socket channel** for chat/voice/presence — Noodlecup
owns no org server, just as it owns no git server. The invariant throughout: **never
break main**, enforced by the forge and orchestrated by Noodlecup.

---

## Committed decisions by theme

### Scope & sequencing (Theme 10)
- **One product, both surfaces.** Not personal-only, not team-only. Build phase is
  local-first; solo functionality built and verified first, but the architecture never
  assumes a single user.
- **Data layer:** SQLite + Drizzle with seam discipline (no SQL outside `packages/db`, no
  cross-table joins in domain code, `actorId` on every entity). No Postgres in build phase.
- **Phase trigger:** local fully implemented → then org phase. Org phase first increment =
  **two users/devices connecting across a server** (now realized as Supabase + socket).

### Execution substrate (Theme 7)
- **Agents execute in a Noodlecup-managed local workspace** (option B). Noodlecup
  automates clone/branch/deps; the operator never types git.
- **The switch plan = file-level row locks** (ACID row-locking style). Reading is free;
  editing locks the file by path. Contended file → **temp-copy → orchestrator → tester**
  handover. This is the deadlock answer: no agent holds two locks, so no circular wait.
- **Handover:** the change travels as a temp copy to the orchestrator, which applies it
  (itself or via a free agent) using a **3-way merge** (base = the reader's snapshot);
  the tester validates; genuine conflicts surface, never force-merged.
- **Lease/heartbeat:** locks and claims carry a heartbeat (monitor interval × 2 missed
  beats). Timeout → force-release + flag for review, **never silent reassign**. Handover
  and operator takeover are one mechanism.
- **The orchestrator holds no private state** — it can resume from the ticket. It also
  **watches remaining quota** and investigates every issue it surfaces.
- **Logs stay local:** ledger, monitor log, event log, sequence logs, tool-usage logs.
  **Only the codebase is pushed to the remote.**

### Ledger / coordination (Theme 5, 6)
- **The ledger is a ticket table** (row = ticket, agent-fleet style, mostly analytics).
  Satellite tables (handoffs/locks) map by ticketId and are **droppable** — we don't need
  to record every handoff. **Tickets are always preserved.**
- **Reframe:** the ledger is a **task management system for agents**, not a provenance
  store. Attribution = `actorId` on action-sequence entries.
- **Write authority:** orchestrator + user have full control; other agents report into the
  action-sequence column only.
- **Claim on pull = atomic conditional write** (row-lock / set a column) — one writer wins.
- **Unavailable vs gone = the same event** (lease expired → release → pullable again).
- **Local → org:** same ticket schema, replicated to Supabase, org table = base + features.

### Membership & identity (Theme 4)
- **Membership = connected to the org's Supabase board + socket.** No manifest file, no
  join-code service, no Noodlecup-hosted server. The socket connection **is** the auth.
- **Freelance org needs only two things:** the DB connection + the socket connection.
- **Identity:** id generated when the board table is first created, shared by the first
  user to bring others in. **Not bound to the machine** (no MAC address) — members
  coordinate from different systems.
- **Bootstrap:** first creator + shared id. **Authoritative = no** (membership is
  coordination; the forge + verification gate decide what reaches main).
- *Deferred:* a real membership/registry for **open/public** orgs where strangers join
  without a shared id → enterprise-tier identity.

### Org abstraction (Theme 8)
- **UI in the app, data in the cloud (Supabase).** Three layers: git substrate = forge;
  org abstraction = Supabase board schema; live plane = socket channel.
- **Board write is the durability boundary.** The socket is ephemeral (can drop/reconnect
  freely); a decision is only real once written to the board row. No dual-write, no
  reconciliation.
- **Additive and frictionless.** Noodlecup enables coordination and never blocks direct
  git/forge use. Enforcement lives in the forge + verification gate.

### Verification gate / never-break-main (Theme 3)
- **"Verified" = mechanical, two signals:** Noodlecup's test-agent passed locally **and**
  the forge's CI passed on the branch. Neither agent nor user can mark verified by fiat.
  Graceful degradation to "Noodlecup-verified" when a repo has no CI.
- **Forge enforces, Noodlecup orchestrates.** Main protection = forge branch-protection +
  PR-only. Noodlecup drives the PR (open → verify → ready-to-merge). A bypass is stopped
  by the forge.
- **Failure flow:** append "verification failed" to the ticket, bounce to the owner,
  re-dispatch fix→test, **with a max-attempt cap then escalate to the human.**
- **Chaos-zone trust limit:** the only hard limit is "cannot break main" (forge-enforced).
  Everything else is BYO and unrestricted.

### Git refinements (Theme 2)
- **Default = shared workspace, switch-mediated handover. NOT one-branch-per-ticket.**
- **Branch/worktree is an earned escalation** for huge multi-file features — the
  orchestrator promotes a ticket to worktree+branch when its observed handover count or
  file-set crosses a threshold (data-driven, values are a build-time knob). By promotion
  time the file-set is observed, not predicted.
- **Tickets are not code:** doc/research tickets never create a branch; branch lifetime
  keys off the code change's merge state.
- **Dep cache:** one workspace + shared cache at project root; no per-agent installs.
- Merges to main serialized by the forge PR gate; gc/prune tied to the lease; #63–#66
  (hot-file, conflict pre-detection, overlap, rebase-vs-merge) parked — the handover model
  supersedes them.

### Enterprise seams (Theme 9)
- **Build zero enterprise features now.** Keep only the seams: `actorId` everywhere,
  ownership-as-data, `secretRef` indirection, Drizzle-as-seam. Authority stays binary.
  Enterprise = the authoritative version of the chaos seams, added later.

### Foundation bedrock (Theme 1)
- Worktrees cheap/safe (now only for earned escalation). Noodlecup owns no git server and
  no org server. Pando/Scion are the substrate below us. The org abstraction is the
  smoothing layer, concretely = Supabase board + socket. Nothing re-opened.

---

## Trade-offs accepted

1. **Bug fixes have no up-front file-set** → set-locking rejected; handover model prevents
   deadlock instead. (Feature workflows may revisit set-locking / worktree promotion.)
2. **Two agents editing one file still conflicts** → serialized + owned handover with
   3-way merge; genuine conflicts surface to a human. This is the honest cost of the
   measured ~50%-hot-file-conflict case.
3. **Local-only logs** → a host that dies mid-task loses unpushed work beyond the ticket's
   recorded action sequence; accepted, tickets preserved.
4. **Membership is coordination, not security** → a determined actor can ignore the board,
   but the forge/verification gate still blocks main.
5. **SQLite now** → teams tier will need a Postgres migration later; seam discipline keeps
   it a swap.
6. **Binary authority now** → RBAC/delegation deferred to enterprise.
7. **Generated shared-id identity** → no distributed trust root; fine for chaos-zone,
   enterprise brings real identity.

## Explicit deferrals (with triggers)

| Deferred | Trigger to build |
|---|---|
| Set-locking / multi-file atomicity | A feature-workflow case that needs it |
| Worktree auto-promotion thresholds (N/M) | Build-time tuning, once handover data exists |
| Open/public org membership registry | Strangers joining without a shared id |
| Delegable/owner-only RBAC + delegation audit | Enterprise tier (multi-operator orgs) |
| Handoff/lock satellite-table persistence depth | Only if a satellite table proves necessary |
| Postgres migration | Teams tier |
| Real identity / trust root | Enterprise tier |

---

## Updated milestone picture (M0–M4)

- **M0 — Skeleton (local, single user).** Ticket-table ledger (SQLite + Drizzle, seams:
  actorId/secretRef/ownership). One orchestrator agent + the switch plan (file locks) +
  the handover protocol. Managed local workspace (clone/branch/deps automated). Logs local.
- **M1 — Orchestration.** Sequence plans + custom roles (per-role AGENTS.md/skills/tools).
  Test-agent verification. Forge PR driving (open/verify/ready). Quota/monitor awareness.
  Earned worktree promotion for large features.
- **M2 — Local stable.** Solo product complete and stable; the trigger for the org phase.
- **M3 — Org phase (first increment).** Supabase board (replicated ticket schema +
  features) + socket channel (chat/voice/presence, is-the-auth). Two users/devices connect;
  generated shared-id; claim-on-pull; lease-based relay/takeover. Membership = connection.
- **M4 — Ecosystem.** Open/public org membership, enterprise seams realized (hierarchy,
  allowances, RBAC, managed keys), Postgres migration as needed.

*Concept phase closed. 119 questions resolved. Building can start at M0.*