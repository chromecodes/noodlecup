# Where Does the Org Abstraction Sit in the Git Workflow?

> Concept phase. Follow-up to code-existence-by-step.md. The org abstraction —
> manifest, membership, task board, coordination channel, identity — is not *part of*
> git. So where does it sit relative to the git workflow? This doc maps the layers
> and shows how the org abstraction relates to, uses, and extends git without being
> git. Cross-references code-existence-by-step.md, org-connection.md,
> org-collaboration-dashboard.md, org-coordination-channel.md,
> org-stages-chaos-and-enterprise.md, forge-assumption.md.

## The question, precisely

Git gives us: repos, objects, branches, commits, the remote. The org abstraction
gives us: membership, tasks, coordination, identity, delegation. These are different
concerns. The question is how they're arranged — is the org abstraction *inside*
git, *on top of* git, or *beside* it? And how do the two interact at each step?

## The answer: the org abstraction is a layer above git, stored in git

The org abstraction is **not part of git** — git knows nothing about "members" or
"tasks." But it is **stored in and transported by git**. The cleanest way to see it
is three layers:

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "Three layers: git substrate, org abstraction, Noodlecup runtime", "Git is the substrate. The org abstraction is a layer above it, stored in git as data. Noodlecup is the runtime that interprets and acts on both.")

diagram = Diagram("flowchart TD\n  NR[Noodlecup runtime\ninterprets + acts]\n  OA[Org abstraction\nmanifest, board, coordination, identity]\n  GIT[Git substrate\nrepos, branches, commits, remote]\n  NR -->|reads/writes| OA\n  OA -->|stored as / transported by| GIT\n  NR -->|reads/writes| GIT")

note = TextContent("The org abstraction rides on git: it is expressed as git data (files, commits) and moved by git (clone/fetch/push), but it is a distinct layer of meaning that git itself does not understand. Noodlecup is the runtime that gives the org layer its semantics.")
```

### Layer 1 — the git substrate (what git is)

Repos, objects, branches, commits, the remote. This is durable, shared, versioned,
and forge-agnostic. It provides *storage and transport*, nothing more. Git does not
know what a "member" or a "task" is — it stores bytes and refs.

### Layer 2 — the org abstraction (what we add, stored in git)

Membership, tasks, coordination, identity, delegation. This layer is **expressed as
git data**:
- The **manifest** (membership) is a file in the repo.
- The **task board** is a file (or set of files) in the repo.
- **Membership changes, task claims, board updates** are commits.
- The whole org state **travels by git** (clone/fetch/push).

But it is a layer of *meaning* on top of git's bytes. Git stores the manifest file;
*Noodlecup* interprets it as "these are the members."

### Layer 3 — the Noodlecup runtime (the interpreter)

The software that reads the org abstraction, enforces its rules (never-break-main,
claim/lease, delegation), and drives agents. Git and the org-abstraction data are
both inert without Noodlecup to act on them.

## How the org abstraction is represented in git

Concretely, the org abstraction lives in the repo as **structured files**, and its
changes are **commits**:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "The org abstraction is git-stored data with Noodlecup semantics", "Each org concept is a file or commit in the repo. Git provides durability and transport; Noodlecup provides meaning.")

table = Table([
  Col("Org concept", ["Membership / identity", "Task board", "Work state (code)", "Coordination channel", "Audit / event log"], "string"),
  Col("Represented in git as", ["A manifest file + commits that add/edit members", "A board file (or dir) + commits that claim/update tasks", "Source files + commits on branches", "NOT in git — a live channel (separate)", "Event log — committed or referenced (open q)"], "string"),
  Col("Git's role", ["Store + version + transport", "Store + version + transport", "Store + version + transport", "None — live, ephemeral", "Store (if committed) or reference"], "string"),
  Col("Noodlecup's role", ["Interpret as members, enforce membership", "Interpret as tasks, enforce claim/lease", "Drive agents, verify, merge", "Relay live signals", "Interpret as history, enable resume"], "string")
])

note = TextContent("Most of the org abstraction is git-stored (manifest, board, code) because it needs durability and transport. The coordination channel is the exception — it is live and ephemeral, not git-stored. This split matters.")
```

The key distinction: **durable org state is git-stored; ephemeral coordination is
not.** The manifest and board need to survive and travel, so they're git data. The
live coordination channel (org-coordination-channel.md) is signaling — it's ephemeral
and doesn't need git's durability, so it sits outside git (a websocket/live channel).

## Where the org abstraction sits at each workflow step

Mapping it onto the seven steps from open-source-workflow.md:

| Step | Git workflow | Org abstraction activity |
|---|---|---|
| 0. Project exists | Repo created, main seeded | Manifest file created (first member) |
| 1. Cole joins | Cole clones; manifest entry is a commit | Manifest edited → membership changes |
| 2. Attach | Fetch repo | Noodlecup reads manifest + board |
| 3. Claim task | Branch created; claim is a commit | Board updated → task ownership |
| 4. Agent builds | Commits on branch (working tree → local) | Event log records agent actions |
| 5. Verify | Branch pushed; CI runs | Board status → "verifying"; verification result |
| 6. Merge | main ref updated on remote | Board status → "done"; task closed |
| 7. Others attach | Fetch updated main | Noodlecup reads new board + manifest |

**The pattern:** every org-abstraction event corresponds to a git operation (usually
a commit or a fetch/push), but the *meaning* is added by Noodlecup. Git moves the
bytes; Noodlecup reads the org layer in those bytes.

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart LR\n  OE[Org event\nCole claims task]\n  G[Git operation\ncommit board file]\n  N[Noodlecup\ninterprets: task owned by Cole]\n  OE -->|realized as| G\n  G -->|read by| N")

note = TextContent("An org event is realized as a git operation, and Noodlecup reads the git operation to recover the org meaning. Git is the medium; the org abstraction is the message; Noodlecup is the reader.")
```

## The relationship, stated as a principle

> **Git is the substrate and the transport. The org abstraction is a semantic layer
> stored in git as data. Noodlecup is the runtime that interprets the org layer and
> drives the git layer. Neither git nor the org abstraction is active without
> Noodlecup; the org abstraction is inert without git's durability; git's commits are
> meaningless as org state without Noodlecup to read them.**

This is why the design is **forge-agnostic** (forge-assumption.md): the org
abstraction is stored in git, and git works on any forge. Noodlecup carries the org
semantics; the forge just stores and transports the bytes.

## Why not put the org abstraction somewhere else?

Worth considering the alternatives, to see why git-storage is right:

| Alternative | Problem |
|---|---|
| Org state in a separate DB (not git) | Loses git's durability/transport/versioning; needs a sync mechanism; diverges from "git is the foundation" |
| Org state in the forge's API (issues, PRs) | Ties to a specific forge; not forge-agnostic; loses the "work state in the repo" simplicity |
| Org state host-local only | Doesn't travel; breaks the relay; each operator has a different view |
| **Org state in git (chosen)** | Durable, versioned, transported by git, forge-agnostic, travels with the code |

Git-storage wins because it gives the org abstraction **durability, versioning, and
transport for free**, using the substrate we already committed to. The cost: org
state is committed alongside code (so the repo carries both), and org changes are
commits (so they appear in history). Both are acceptable — and the history of org
changes is arguably a *feature* (auditable membership/board evolution).

## The boundary: what git does NOT carry

To keep the layering clean, note what stays *out* of the git-stored org abstraction:

- **The live coordination channel** — ephemeral signaling, not git-stored (it's a
  websocket/live channel). Decisions made there are only real once committed to the
  board (git-stored).
- **Agent process state** — the running harness process, in-memory context. Not git.
  (Its *event log* may be git-stored for resume, but the live process is not.)
- **Host-local secrets/credentials** — the keychain/secretRef. Never in git.
- **Worktree working trees** — the volatile checkout. Git stores the objects; the
  working tree is a disposable materialization.

So the org abstraction that's git-stored is specifically the **durable, shared,
versioned** part: manifest, board, code, and (optionally) the event log. The
**ephemeral, host-local, or live** parts stay out of git.

## The two-plane view

A useful mental model is two planes:

```openui-lang
root = Stack([
  plane,
  note
])

plane = Card([
  CardHeader("Two planes of the system"),
  Table([
    Col("Plane", ["Durable plane (git-stored)", "Live plane (ephemeral)"], "string"),
    Col("Contents", ["Manifest, board, code, commits, event log", "Coordination channel, running agents, presence"], "string"),
    Col("Transport", ["git (clone/fetch/push)", "websocket / live channel"], "string"),
    Col("Durability", ["Persists, versioned, travels", "Present only while connected"], "string"),
    Col("Role", ["Source of truth", "Real-time coordination"], "string")
  ])
])

note = TextContent("The durable plane (git) is the source of truth and travels with the repo. The live plane coordinates in the moment but is not the record. The org abstraction spans both: its durable part is git-stored, its live part is the coordination channel. Noodlecup keeps them consistent — a live decision is only real once committed to the durable plane.")
```

The org abstraction **spans both planes**: its durable part (manifest, board) is
git-stored; its live part (coordination) is the channel. The rule from
org-coordination-channel.md holds: **a live-plane decision is only real once
committed to the durable (git) plane.**

## Open questions added

105. **Org-state file layout:** where exactly do the manifest and board live in the
     repo (root? a `.noodlecup/` dir?), and how are they formatted so Noodlecup can
     parse them and humans can read them?
106. **Commit hygiene:** org-abstraction commits (manifest/board edits) mix with code
     commits in history — is that acceptable, or should they be separated/marked?
107. **Event-log storage:** is the agent event log committed to the repo (git-stored,
     travels) or kept in a shared store (outside git)? (Relates to code-existence q #102.)
108. **Live-plane substrate:** what carries the ephemeral coordination channel — a
     Noodlecup service, forge webhooks, or peer-to-peer? (It's explicitly not git.)
109. **Durable/live consistency:** how does Noodlecup guarantee a live decision is
     committed to the git plane before an operator detaches (so nothing is lost)?