# How the Org Connects Users — Membership & Identity Mechanism

> Concept phase. Decides distribution-plan.md Gap 1: how users connect to an org.
> Scoped to the **chaos zone** (flat, open-membership, BYO — per
> org-stages-chaos-and-enterprise.md), with a note on how the mechanism generalizes
> to enterprise later. This is the front door: until we decide how a user joins and
> is identified, nothing else (permissions, audit, delegation, relay) can be built.
> Cross-references distribution-plan.md, org-handoff-relay.md,
> org-coordination-channel.md, enterprise-posture.md, org-stages-chaos-and-enterprise.md.

## The question, precisely

"How does the org connect the users?" breaks into three sub-questions we must
answer:

1. **Discovery/join** — how does a developer find an org and become a member?
2. **Identity** — how is a member identified, consistently across their machines
   and sessions?
3. **Authorization** — how does the system know a connecting user is *allowed* to
   join and act?

These are related but distinct. Let me take them in order, because the join
mechanism determines what identity and authorization can be.

## The design constraint from the chaos zone

The chaos zone is **flat and open** — anyone can join, no admin, no hierarchy. That
constrains the answer heavily:

- There is **no admin to approve members**, so joining cannot require human approval.
- There is **no central identity server** (that's enterprise), so identity must be
  established without a managed directory.
- Membership is **BYO** — a member brings their own tools/keys, so connection is
  about joining the *work*, not being issued credentials by an authority.

So the connection mechanism must be **self-serve, permissionless-to-join (but
gated by something), and identity established without a central server.**

## The candidate mechanisms

There are a few ways a flat org could connect users. Let me lay them out, because
the choice has real consequences.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Four candidate connection mechanisms", "Each defines join, identity, and authorization differently. They range from 'just the git remote' to 'a Noodlecup membership service.'")

table = Table([
  Col("Mechanism", ["A. Git-remote-as-org", "B. Invite token / join code", "C. Shared manifest file", "D. Noodlecup membership service"], "string"),
  Col("How you join", ["Get the repo URL, clone it", "Someone shares a join code/link", "Read an org manifest in the repo", "Register with a Noodlecup org service"], "string"),
  Col("Identity", ["Your git identity (name/email)", "Token maps to a member id", "A signed entry in the manifest", "A service-issued member id"], "string"),
  Col("Authorization", ["Access to the remote = membership", "Possession of the code", "Presence + signature in manifest", "Service membership record"], "string"),
  Col("Needs new infra?", ["No — git only", "Minimal — a code issuer", "No — repo file", "Yes — a service"], "string"),
  Col("Fits chaos zone?", ["Yes, simplest", "Yes", "Yes", "Overkill for chaos"], "string")
])

note = TextContent("For the chaos zone, the answer is most likely A or C (git-native, no new infra), possibly with a B-style join code for a bit of gatekeeping. D is the enterprise path, deferred.")
```

### Mechanism A — Git-remote-as-org (the simplest)

**The org *is* the git remote.** To join, you get the repo URL and clone it. Your
identity is your git identity (name/email). Authorization is "you can access the
remote."

- **Pros:** zero new infrastructure. Works today. Matches "git is the foundation."
  The org connection is literally the shared remote + the work state in it.
- **Cons:** git identity is weak (name/email is self-asserted, not verified). No
  membership list — anyone with remote access is a member, and there's no way to
  list "who's in." Joining is implicit (you have access, you're in).
- **Verdict:** the minimal viable chaos-zone connection. Good for a starting point,
  but identity is too weak for attribution and audit.

### Mechanism B — Invite token / join code

**Someone shares a join code or link.** Presenting it makes you a member. The code
maps to a member id.

- **Pros:** a little gatekeeping (you need the code to join), without a full
  membership service. Simple to issue (a string).
- **Cons:** who issues the code in a flat org with no admin? Could be "any member
  can invite," but then it's not really gatekeeping. Still needs somewhere to
  record membership.
- **Verdict:** a lightweight gate on top of A or C. Useful if we want *some* control
  over who joins, without enterprise machinery.

### Mechanism C — Shared manifest file (git-native membership)

**Membership is a file in the repo.** An `org manifest` (e.g. a JSON/TOML file, or
a directory of member entries) lives in the work state. To join, you add an entry
for yourself (or someone adds you). Identity is your entry; authorization is
presence in the manifest.

- **Pros:** git-native (no new infra), membership is *listable* and *versioned*
  (you can see who's in, and the history of joins), and it fits the relay model —
  the manifest is part of the durable work state Cole fetches.
- **Cons:** self-asserted entries are weakly authorized (anyone can add themselves
  unless signed). Needs a signing/verification convention to be trustworthy.
- **Verdict:** the strongest git-native option. Membership becomes a durable,
  auditable artifact rather than an implicit property of remote access.

### Mechanism D — Noodlecup membership service

**A Noodlecup-hosted org service** manages membership: you register, the service
issues a member id, and connections are authorized against it.

- **Pros:** real identity, real membership list, real authorization. This is the
  enterprise path (SSO, managed membership).
- **Cons:** requires a service to run — contradicts the chaos zone's "no new infra,
  local-first" posture. Overkill for a flat open-source group.
- **Verdict:** deferred to enterprise. The chaos zone should not need it, but the
  seam should allow moving to it later.

## The recommended chaos-zone mechanism

For the chaos zone, the answer is **C (shared manifest), optionally with B (join
code) for light gatekeeping, all riding on A (the git remote as substrate).**

Concretely:

1. **Substrate:** the git remote is the org's foundation (mechanism A). The work
   state, board, and event log live in/around it.
2. **Membership:** a **manifest file in the repo** lists members (mechanism C). It
   is part of the durable work state, so it's fetched by anyone who joins and is
   versioned (join history is auditable).
3. **Join:** a new member either adds themselves to the manifest (open) or is added
   via a **join code** shared by an existing member (light gatekeeping, mechanism B).
   The chaos zone default can be open (self-add), with the code as an option.
4. **Identity:** each member has a **stable member id** in the manifest, distinct
   from their git name/email. The member id is what `actorId` references.
5. **Authorization:** to act on the work state, you must be a member (present in the
   manifest). This is checked against the manifest, not against remote access alone.

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("success", "Chaos-zone connection: git substrate + manifest membership", "The git remote is the foundation. Membership is a versioned manifest file in the repo. Members have stable ids; acting on the work state requires being in the manifest.")

diagram = Diagram("flowchart TD\n  R[Git remote\nsubstrate]\n  M[Org manifest\nmember ids]\n  J[New dev joins]\n  A[Adds self or uses join code]\n  W[Work state + board]\n  R --> M\n  J --> A --> M\n  M --> W")

note = TextContent("Membership is a durable, listable, versioned artifact in the work state — not an implicit property of remote access. This gives identity and attribution without a membership service.")
```

## Identity: what a member id is (and isn't)

The manifest gives us a **member id**, but we must be clear about what it is:

- **It is a stable label** for "this operator," used for `actorId`, attribution, and
  ownership. It survives a member switching machines.
- **It is NOT a verified identity** (yet). In the chaos zone, it's self-asserted or
  member-issued — good enough for attribution and coordination, not for security.
- **It can be bound to a key** for stronger attribution: a member's id can carry a
  public key, so their commits/board-edits are *signed* and verifiable. This is the
  bridge to real identity later (and to enterprise SSO).

The `actorId` seam (enterprise-posture.md) is where this lands: every event, board
edit, and commit records the member id (and optionally a signature). In chaos, that's
attribution; in enterprise, the same field becomes a managed, verified identity.

## How this connects to the relay and coordination

Once connection is decided, the earlier scenarios fall into place:

- **Relay (org-handoff-relay.md):** Cole "comes online" by fetching the remote,
  reading the manifest to see the members, and adding himself (or being added). The
  manifest is how he discovers the org and establishes his identity.
- **Coordination channel (org-coordination-channel.md):** the live channel's
  membership is the manifest — who's "connected" is who's actively operating, but
  who *can* connect is who's in the manifest.
- **Delegation (org-coordination-channel.md):** "qualified org member" = present in
  the manifest. Delegation scope stays simple in chaos (any member), with the seam
  for enterprise scopes later.
- **Audit:** the manifest + event log together give "who is in the org" and "who did
  what," which is the org-level observability gap (distribution-plan.md Gap 3).

## What this does NOT solve (kept honest)

- **Strong security.** Self-asserted membership is fine for coordination, not for
  protecting against a malicious member. Real security (verified identity, signed
  membership, revocation) is enterprise territory. The chaos zone accepts trust-based
  membership.
- **Revocation lifecycle.** If a member leaves or is removed, the manifest can be
  edited, but there's no enforced revocation in a flat org. Kept simple; enterprise
  formalizes it.
- **Cross-org / federation.** One org per manifest. Multiple orgs are out of scope
  for now.
- **The membership service.** We deliberately don't build mechanism D. The seam
  (member id as `actorId`, manifest as the membership source) allows moving to a
  service later without reworking identity.

## The decision, stated

```openui-lang
root = Stack([
  decision,
  note
])

decision = Callout("success", "Decision: git substrate + manifest membership + stable member ids", "The org connects users via the git remote as substrate, a versioned manifest file as the membership record, and stable member ids as identity. Joining is self-serve (or join-code gated). Acting on the work state requires manifest membership. No membership service in the chaos zone; the seam allows enterprise to add one later.")

note = TextContent("This is the minimum that gives identity, membership, and authorization without new infrastructure — and it keeps the seam to a real membership service for the enterprise stage.")
```

## Open questions added

81. **Manifest format and location:** where does the org manifest live (repo root?
    a `.noodlecup/` dir?), and what's its format (JSON/TOML/YAML)?
82. **Member id generation:** how is a member id created and kept stable across a
    member's machines — random id, derived from a key, or human-chosen?
83. **Join gating default:** is the chaos-zone default open self-add, or join-code
    gated? Can a project choose?
84. **Signing:** do member actions carry a signature bound to the member id (public
    key), and is that required, optional, or deferred in the chaos zone?
85. **Membership vs remote access:** is manifest membership *required* to act, or is
    remote access sufficient (i.e. is the manifest authoritative or advisory)?
86. **Leaving:** how does a member leave (remove self from manifest?), and what
    happens to their in-flight claimed tasks?