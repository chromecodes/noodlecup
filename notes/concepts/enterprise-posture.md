# Enterprise Posture — Designing for Scale from the Start

> Concept theory / brainstorm. A strategic decision point. The user's call:
> Noodlecup must be designed to work as an enterprise-level project, or it caps
> its own growth. This doc works through what "enterprise-level" actually means
> for Noodlecup, what it forces in the design, and how to reconcile it with the
> local-first posture in research/plan.md. Cross-references scenario-matrix.md
> (R5/R6, the personal-vs-team fork), scaling-10-developers.md, and the parked
> open questions.

## The strategic claim, stated fairly

The argument for enterprise-from-the-start:

- The market is consolidating under big platforms (research.md risk #1: Conductor's
  Meta drama). A tool that only serves solo devs gets absorbed or ignored.
- The teams/enterprise layer is where the **real differentiation and budget** live
  (scenario-matrix.md: the Team platform is R5/R6/R9/R10/R12/R13/R15 — the hard,
  valuable regimes).
- Retrofitting enterprise onto a local-first tool is the classic trap: shared
  state, permissions, audit, and SSO are *load-bearing*, not bolt-ons. Building
  them later means rewriting the storage and trust model.
- If Noodlecup is "just another worktree launcher for individuals," it's commodity
  (research.md: "multiple agents in worktrees" is a feature of 11+ products).

The argument against (the tension we must not ignore):

- Enterprise features (SSO, RBAC, audit, shared backend, compliance) are a large
  surface. Building them before anyone uses the tool risks building the wrong
  thing.
- The local-first, BYO-subscription design is what makes Noodlecup *approachable*
  and fast to ship. Enterprise posture could slow the core product to a crawl.
- Solo devs are the beachhead. Every successful dev tool (GitHub, Slack, Figma)
  landed bottom-up, then sold up.

**The reconciliation:** enterprise-grade does not mean "build enterprise features
first." It means **design the architecture so enterprise is possible without a
rewrite** — make the right seams now, defer the expensive features, but never
paint into a corner that forces a rebuild later.

## What "enterprise-level" actually means for Noodlecup

Enterprise is not one thing. It's a set of capabilities that a large org needs.
Let me enumerate them and rate each for Noodlecup:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Enterprise is a set of capabilities, not a feature list", "Each has a different cost and a different seam. The goal is to design the seams now, ship the cheap ones, defer the expensive ones.")

table = Table([
  Col("Capability", ["Identity / SSO", "Permissions / RBAC", "Shared state / backend", "Audit trail", "Secrets management", "Multi-tenancy", "Compliance / data residency", "Scaling / HA", "Self-host vs SaaS"], "string"),
  Col("What it means", ["SAML/OIDC, SCIM", "Who can run/see/merge what", "Shared DB across hosts", "Who did what, when", "Org-level credential vault", "Many teams, isolation", "Where data lives, retention", "Many users, no downtime", "Deployment model"], "string"),
  Col("Cost now", ["Seam: abstract auth", "Seam: ownership model", "HARD: SQLite is single-host", "Seam: event log is the audit", "Seam: secretRef already exists", "Defer", "Defer", "Defer", "Defer"], "string")
])

note = TextContent("The seams to design NOW are identity, permissions/ownership, the event-log-as-audit, and the secretRef abstraction. The HARD one is shared state — SQLite single-host is the one real corner. Everything else can be deferred if the seams exist.")
```

## The four seams to design now (cheap, prevent rewrites)

These are architecture decisions, not features. Getting them right now is what
"enterprise-grade design" actually means at concept phase.

### Seam 1 — Identity is abstracted, not assumed

Don't hardcode "one user per host." Model every action as attributable to an
**identity** (a user, a service, an agent-on-behalf-of-a-user). Today that
identity is the local OS user; tomorrow it's an SSO subject. The event log and
every record carries an `actorId`.

- **Why now:** adding "who did this" retroactively to an event log is painful;
  adding it from birth is free.
- **Enterprise payoff:** SSO, audit, and permissions all hang off `actorId`.

### Seam 2 — Ownership is a first-class model, not "it's my machine"

Currently ownership is implicit (it's your host, your threads). Enterprise needs
explicit ownership: who owns a thread, a branch, a profile, a worktree — and who
can act on it. The branch↔agent↔thread ownership tracking (open q #24) is exactly
this seam.

- **Why now:** the remote-dev problem (remote-dev-branch-flow.md) already needs
  cross-dev ownership. Designing ownership as data (not "my machine") serves both
  the solo and team cases.
- **Enterprise payoff:** RBAC, review assignment, failure routing all need it.

### Seam 3 — The event log IS the audit trail

This is the happy coincidence: Noodlecup's event-sourced thread log is already an
append-only, immutable record of everything an agent did. Enterprise audit is the
*same thing*, queried differently. If every event carries `actorId`, `timestamp`,
and `profileId` (which seam 1 gives us), the audit trail falls out for free.

- **Why now:** the event log is the moat anyway; making it audit-grade is aligning
  two goals, not adding work.
- **Enterprise payoff:** "who ran what agent, when, with which credential" is a
  query, not a rebuild.

### Seam 4 — Secrets are referenced, never embedded

The `secretRef` indirection in agent-configuration.md (secrets in a vault, DB
stores only a reference) is already the right shape. Enterprise secrets management
(a org vault, per-team credentials) is a different *backend* behind the same
`secretRef` seam.

- **Why now:** the indirection exists; just don't leak raw secrets into the event
  log or DB anywhere.
- **Enterprise payoff:** swap the local keychain for an org vault without touching
  the model.

## The one real corner: shared state

Everything above is a seam. This is the actual hard problem, and it's where
"enterprise-grade" either pays off or forces a rewrite.

**SQLite WAL is single-host.** The moment Noodlecup needs two devs, two teams, or
a central server sharing state, SQLite is the wrong tool. research.md already
flagged this ("a shared remote DB would need a different engine, Postgres via
Drizzle later, if ever").

The enterprise-grade move is **not** to build a Postgres backend now. It's to
**keep the data access behind Drizzle so the engine is swappable**, and to avoid
anywhere that assumes single-host:

- No raw SQL outside the Drizzle layer.
- No assumptions that the DB is a local file.
- The event log's append model must work against a server-backed store (it does —
  append-only is engine-agnostic).

If those hold, moving SQLite → Postgres later is a migration, not a rewrite. That's
the enterprise-grade posture: **the seam exists, the feature is deferred.**

## What this changes about the personal-vs-team fork

scenario-matrix.md framed it as "personal-first or team-first?" The enterprise
posture reframes it:

> **Ship the personal console, but build it on enterprise seams.** The solo dev is
> the beachhead and the testing ground; the architecture doesn't paint us into a
> corner that makes the team/enterprise layer a rewrite.

Concretely, this means the M0–M2 milestones stay personal-focused (one dev, many
agents), but with four rules:

1. Every record carries an `actorId` (seam 1).
2. Ownership is modeled as data (seam 2).
3. The event log is audit-grade from birth (seam 3).
4. All data access goes through Drizzle; no single-host assumptions (the corner).

Then the teams tier (R5/R6) is an *addition* — a shared backend, SSO, RBAC — built
on seams that already exist, not a rebuild.

## Risks of the enterprise posture (stated honestly)

1. **Over-engineering the solo experience.** If every solo-dev action drags in
   enterprise machinery (identities, ownership records), the core product gets
   slow and annoying. The seams must be *invisible* to the solo user.
2. **Building seams nobody uses.** If Noodlecup never goes enterprise, the seam
   work was overhead. Mitigation: the seams are cheap (a column, an indirection),
   not features.
3. **Distraction from the moat.** The moat is event-sourced sessions + failure
   routing. Enterprise posture must not pull focus from shipping that. The seams
   support the moat; they don't replace it.
4. **Compliance theater.** Chasing SOC2/HIPAA checkboxes before product-market
   fit is a way to die. Defer all compliance work until there's a customer who
   needs it.

## The tentative position

```openui-lang
root = Stack([
  position,
  note
])

position = Callout("success", "Enterprise-grade = enterprise seams, not enterprise features", "Design identity, ownership, audit-as-event-log, and secretRef seams now. Keep data behind Drizzle so the engine is swappable. Defer SSO, RBAC, multi-tenancy, and compliance until a customer forces them. Ship the personal console on seams that make the team tier an addition, not a rewrite.")

note = TextContent("This honors both sides: the solo dev gets a fast, simple tool (the beachhead), and the architecture doesn't cap growth. The only real corner to avoid is single-host state assumptions — everything else is a cheap seam.")
```

## Open questions added

31. **actorId schema:** what exactly identifies an actor (user, agent-on-behalf,
    service)? One field or a small structure?
32. **Ownership model:** what entity types have owners (thread, branch, profile,
    worktree, feature)? Is ownership a column or a relation?
33. **Drizzle-as-seam discipline:** what rules keep data access swappable (no raw
    SQL, no local-file assumptions)? How is this enforced?
34. **Event log audit fields:** confirm every event carries actorId/timestamp/
    profileId so audit is a query, not a rebuild.
35. **When does the teams tier actually start:** what's the trigger (first paying
    team? first enterprise prospect)? Seam work now, features on trigger.
36. **Solo UX protection:** how do we keep the seams invisible so the solo dev
    never feels enterprise machinery?

---

*This recontextualizes the personal-vs-team fork (scenario-matrix.md) and the
teams-tier questions in scaling-10-developers.md (#12–#16). Parked with #21–#30
for the grill-me session.*