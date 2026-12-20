# Org Stages — Chaos Zone (now) and Enterprise Org (later)

> Concept phase. The user's two-stage org model. **Chaos zone** = what we plan and
> build now: a flat bunch of developers on a project (e.g. open source), no
> hierarchy, with one hard invariant — **never break the main branch.**
> **Enterprise org** = a later stage with hierarchy, token allowance, API-key
> distribution, permission distribution, and structural/security complexity — NOT
> designed now, but we keep a general idea of it so today's seams don't block it.
> Cross-references distribution-plan.md (the gaps), enterprise-posture.md (seams),
> org-handoff-relay.md, org-coordination-channel.md, branching-merging-scaling.md.

## The two stages, stated plainly

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Two org stages, two levels of complexity", "Chaos zone is flat and hierarchy-free — that is what we build now. Enterprise adds hierarchy, allowances, and permission distribution — that is later, but we keep a general idea so today's work doesn't block it.")

table = Table([
  Col("Aspect", ["Membership", "Hierarchy", "Token / cost", "API keys", "Permissions", "Security", "Coordination"], "string"),
  Col("Chaos zone (NOW)", ["Open — anyone can join", "None — flat peers", "BYO — each dev own subscription", "Each dev own keys", "Implicit — peers trust each other", "Minimal — trust-based", "Board + live channel, peer negotiation"], "string"),
  Col("Enterprise (LATER)", ["Curated — managed membership", "Hierarchical — roles, teams", "Org allowance / pools", "Centrally distributed", "Explicit — RBAC, delegation scopes", "Full — audit, compliance, boundaries", "Policy-driven, governed"], "string")
])

note = TextContent("The chaos zone is deliberately simple: flat, trust-based, BYO. Enterprise is deliberately complex: hierarchical, governed, controlled. We design the chaos zone now and keep seams so enterprise can be added without a rewrite.")
```

## Stage 1 — the chaos zone (what we build now)

### What it is

A flat group of developers collaborating on a project — the open-source shape. No
hierarchy, no roles, no admin. Anyone can join. Each developer brings their own
subscription and API keys (BYO). They coordinate through the shared work state
(repo + board + live channel) as peers.

This is the stage every prior org scenario assumed: Ana, Ben, Cole, no hierarchy
("let's keep it simple for now"). The user is now naming that simplicity as a
*stage*, not an oversight.

### The defining properties

1. **Flat membership.** No owner, no admin, no roles. Peers.
2. **BYO everything.** Each dev's own Claude/Codex/Antigravity login, own keys, own
   token spend. No org pool, no allowance.
3. **Trust-based coordination.** Peers trust each other's decisions by default. The
   delegable-permission idea (org-coordination-channel.md) applies loosely — in a
   flat group, "qualified member" just means "a member."
4. **Self-organizing work.** The task board and peer negotiation split the work;
   nobody assigns it top-down.

### The one hard invariant: never break main

This is the chaos zone's **central design constraint**, and it deserves to be the
north star. In a flat, trust-based group with many agents writing code, the single
thing that must never happen is **the main branch becoming broken.** Everything
else in the chaos zone is negotiable; this is not.

Why this invariant is the right one for chaos:
- With no hierarchy, there's no gatekeeper to stop bad merges — so the *branch*
  itself must be protected by mechanism, not by authority.
- Many agents writing in parallel means many chances to introduce breakage. The
  invariant bounds the blast radius.
- It's checkable and enforceable, unlike "don't make bad decisions."

**What "never break main" concretely means:**
- Main is only ever updated by a change that has **passed verification** (builds,
  tests, or an equivalent check) — it is never updated by a direct, unverified push.
- Integration is **gated**: a branch merges into main only after it's validated,
  and if validation fails, it does not land.
- Main is **always in a working state** — a developer (or agent) can branch from it
  and trust it.

This maps directly onto the Pando/Scion lesson from research-pando-scion.md:
Anthropic abandoned the blocking merge queue and invested in **post-merge /
pre-deploy verification** because "a proper merge queue doesn't make much sense at
agent scale." The chaos zone adopts the same posture: **don't block on a queue;
verify, and only let verified changes reach main.**

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("success", "The chaos zone invariant: main is only updated by verified changes", "No hierarchy means no gatekeeper — so main is protected by mechanism. A branch reaches main only after it passes verification; a failing change never lands.")

diagram = Diagram("flowchart LR\n  B[Agent branch]\n  V{Verification\nbuild / test / check}\n  M[main]\n  X[Rejected — stays on branch]\n  B --> V\n  V -->|pass| M\n  V -->|fail| X")

note = TextContent("Main is never broken because it is never updated by an unverified change. The failure-routing moat kicks in when verification fails: the fix bounces to the branch/agent that owns it, and main stays green throughout.")
```

### How the invariant shapes the chaos-zone design

1. **Protected main by mechanism, not authority.** Main is a branch that only
   accepts verified updates. In a flat org, this is enforced by the *process*
   (verify-then-merge), not by an admin role.
2. **Verification is the gate.** What counts as "verified" is project-defined
   (tests pass, build succeeds, a check agent approves). The chaos zone needs a
   lightweight notion of "this change is verified" before it may touch main.
3. **Failure routing protects main.** When a change fails verification, it does not
   land on main; instead the failure-routing moat bounces it back to the owning
   agent/branch. Main stays green; the fix happens on the branch.
4. **Branches are the sandbox.** Agents work freely on branches (branching/merging
   measurements showed this is cheap and safe); main is the curated, verified trunk.
   The isolation is the safety mechanism.
5. **Integration is the only contended point.** branching-merging-scaling.md showed
   merge *mechanics* scale fine and conflicts are an overlap problem. With "never
   break main," integration becomes a deliberate, verified step — the one place
   coordination is serialized, by design.

### What the chaos zone does NOT need (yet)

- No hierarchy, roles, or admin.
- No token allowance or org cost pool (BYO).
- No centralized API-key distribution.
- No formal RBAC or permission scopes.
- No compliance/audit machinery.

This keeps the chaos zone shippable and aligned with the local-first, BYO posture.

## Stage 2 — the enterprise org (later, general idea only)

The user is explicit: **not designing this now**, but keeping a general idea so
today's work doesn't block it. Here is that general idea, kept deliberately
high-level.

### What enterprise adds over chaos

| Dimension | Chaos zone | Enterprise adds |
|---|---|---|
| **Hierarchy** | Flat peers | Roles, teams, reporting structure; who can assign/approve/merge |
| **Token allowance** | BYO per dev | Org-level token budgets, allowances per team/member, caps |
| **API key distribution** | Each dev own keys | Centrally managed keys, distributed under policy, rotated |
| **Permission distribution** | Implicit peer trust | Explicit RBAC; delegation scopes; who may decide what |
| **Security** | Trust-based, minimal | Audit trails, compliance, data residency, boundaries |
| **Coordination** | Peer negotiation | Policy-driven; governed workflows; approval chains |

### The general idea (what we keep in mind, not build)

- **Identity becomes authoritative.** In chaos, membership is open. In enterprise,
  membership is managed and verified (SSO, SCIM) — this is distribution-plan.md
  Gap 1, which enterprise formalizes.
- **Permissions become explicit.** The chaos zone's "any member can decide" becomes
  scoped RBAC — "qualified member" gains real meaning (roles, scopes).
- **Cost becomes governed.** BYO becomes org allowances and budgets, with
  attribution and caps (distribution-plan.md Gap 7).
- **Keys become centrally managed.** Each-dev-own-keys becomes a managed key
  service with distribution and rotation policy.
- **Security becomes structural.** Audit, compliance, and trust boundaries become
  first-class (enterprise-posture.md).

### The seams that keep enterprise possible (from enterprise-posture.md)

We don't build enterprise, but we design these seams now so it's an addition, not
a rewrite:

1. **`actorId` on every record** — chaos attributes to "a member"; enterprise
   attributes to a managed identity. Same field, richer meaning later.
2. **Ownership as data** — chaos has implicit peer ownership; enterprise makes it
   explicit RBAC. The data model is the same; the rules get stricter.
3. **Event log as audit** — chaos gets a lightweight audit for free; enterprise
   queries it for compliance. Same log, heavier queries.
4. **`secretRef` indirection** — chaos stores BYO keys behind a reference; enterprise
   swaps in a managed key service behind the same reference.
5. **Drizzle-as-seam** — chaos on SQLite; enterprise on a shared backend. The data
   access layer stays swappable.

**The rule:** design the chaos zone so each of these seams exists, even though the
chaos zone uses the simple version of each. That's how enterprise becomes a later
addition instead of a rewrite.

## How the two stages relate (the key insight)

The chaos zone is **not** a reduced enterprise — it's the *primitive* from which
enterprise is built. Enterprise is what you get when you take the chaos zone's
seams and make them authoritative:

- Flat membership → managed membership (seam: identity).
- Implicit trust → explicit RBAC (seam: ownership/permissions).
- BYO cost → governed allowances (seam: actorId + cost attribution).
- Own keys → managed keys (seam: secretRef).

So planning the chaos zone well *is* planning enterprise's foundation. The user's
instinct — build chaos now, keep a general idea of enterprise — is exactly right,
and the seams are what connect the two stages.

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart LR\n  C[Chaos zone\nflat, BYO, trust]\n  S[Seams\nactorId, ownership, audit, secretRef, Drizzle]\n  E[Enterprise\nhierarchy, allowances, RBAC, managed keys]\n  C -->|seams make it| E\n  E -->|authoritative version of| C")

note = TextContent("Enterprise is the authoritative version of the chaos zone's seams. Build chaos well, keep the seams, and enterprise is an addition — not a rewrite. That is why planning chaos now does not waste enterprise work.")
```

## Resolving the chaos-zone conflict (the user's stated goal)

The user said: "where there no hierarchy at all in them, we must resolve this
conflict, the goal never break the main branch."

The conflict in a flat org is: **many independent writers, no authority, and a
shared trunk that must stay green.** The resolution is not to add authority (that's
enterprise) — it's to add **mechanism**:

1. **Isolate writers on branches** (cheap and safe, measured) so no one can break
   main by writing.
2. **Gate main behind verification** so only validated changes land.
3. **Route failures back to owners** (the moat) so a bad change is fixed on its
   branch, never on main.
4. **Serialize integration deliberately** so the one contended point (merge to main)
   is controlled, not accidental.

This resolves the chaos-zone conflict *without hierarchy*: the branch model +
verification gate + failure routing do the work an admin would do in an enterprise.
**Mechanism replaces authority.** That's the core resolution, and it's what makes
the flat org safe.

## Open questions added

75. **Verification definition:** what counts as "verified" before a change may reach
    main — tests, build, a check agent, or project-defined? Who defines it in a flat
    org?
76. **Main protection mechanism:** how is main technically protected from unverified
    pushes — branch protection rules, a Noodlecup-enforced gate, or both?
77. **Verification failure flow:** when a change fails verification, does it bounce
    to the owning agent automatically (failure routing), and how is "owner"
    determined in a flat org?
78. **Chaos-zone trust limits:** with no hierarchy, what can a member *not* do — is
    there any action that requires more than peer trust (e.g. force-push, delete)?
79. **Seam-to-enterprise mapping:** confirm each chaos-zone seam (actorId,
    ownership, audit, secretRef, Drizzle) has a clean enterprise counterpart, so the
    stage transition is additive.
80. **Stage transition trigger:** what signals the move from chaos-zone design to
    enterprise design (first paying enterprise org? first hierarchy need)?