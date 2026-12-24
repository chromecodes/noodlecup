# Where Is the Pando/Scion Territory, and Exactly What Did They Solve?

> Concept theory. Follow-up to git-bottleneck-analysis.md. Two questions: (1) where
> on the scaling curve does the Pando/Scion territory begin — i.e. when do *we*
> face their class of problem? (2) exactly what did Pando and Scion solve, stated
> precisely, so we don't over- or under-credit them. Cross-references
> research-pando-scion.md (their claims) and git-bottleneck-analysis.md (our
> measurements).

## First, a correction to how we've been framing it

It's tempting to think "Pando/Scion territory" is one place on a line, and that we
either are or aren't in it. That's wrong, and the mistake matters. **Pando and
Scion each solve a different problem, and those problems arrive at different
points on the scaling curve.** So there isn't one territory — there are two, and
they're reached by different axes.

The clean way to see it: git has **two scaling dimensions** (the same two Pando
names):

1. **Write scaling** — many writers pushing to many branches.
2. **Read scaling** — many readers fetching the same history.

Pando is fundamentally about **write + read scaling of the git server**. Scion is
about **eliminating the local-repo model entirely** because clients are online.
They are not the same solution, and we reach the need for each at a different time.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Two territories, not one", "Pando scales the git SERVER (writes + reads). Scion removes the local-repo model. They are reached by different scaling axes and at different org sizes.")

table = Table([
  Col("System", ["Pando (OpenAI)", "Scion (Anthropic)"], "string"),
  Col("Core problem solved", ["Git server can't keep up with concurrent pushes + read fan-out", "Every client needing a full local repo is overhead when clients are online agents"], "string"),
  Col("Scaling axis", ["Write scaling + read scaling", "Eliminating the local-copy model; API-first access"], "string"),
  Col("Kept git?", ["Yes — git protocol + client", "No — new VCS + client"], "string"),
  Col("Reached when", ["Monorepo push/fetch volume exceeds one server", "Clients are agents/jobs, repo is huge, checkouts are millions/day"], "string")
])

note = TextContent("We are nowhere near either today. But it is worth knowing exactly which axis brings each into view, so we design the seams in the right places.")
```

## Exactly what Pando solved

Pando is a **new backend for git repositories** that keeps the git protocol and
client. It solved two specific server-side scaling problems:

### Problem it solved #1: concurrent write scaling
A git server that orders *all* ref updates together (the conventional 3PC or
shared-WAL designs) makes pushes to *unrelated branches* wait on each other — they
contend on one coordination point. At OpenAI's volume (many engineers + Codex
agents pushing many branches), this contention crushed reliability (below 90%).

**Pando's fix:** coordinate each branch's updates *independently*. Unrelated
branches proceed in parallel; there is no single ordering point for the whole
repo. The trade-off: a reader looking at several branches may see them at slightly
different points in time (causal consistency, not a global snapshot).

**Result:** median push latency cut ~5x (~80% reduction); merge reliability
improved.

### Problem it solved #2: read fan-out
When many clients fetch the same history, a naive server generates a *unique
packfile per client* (to avoid sending objects they already have). That's expensive
CPU + disk I/O, and it doesn't scale to high reader volume.

**Pando's fix:** *reuse packfiles* across clients. The server serves the same
bytes to many clients with little computation. Result: 57 TB served in one hour,
>99% from local disk cache, ~1 PB/day on a handful of CPU cores.

### What Pando did NOT solve
- **Semantic merge conflicts.** Pando makes pushes faster and more reliable; it does
  not decide *what* the merged code should be. Two agents writing incompatible
  logic still produce a conflict Pando can't resolve.
- **The local-repo model.** Pando keeps git's client, so clients still fetch and
  hold history. It scales the server, not the client's local-copy overhead.
- **Small-scale use.** None of this matters below OpenAI's volume. For a repo of
  developers, Pando is irrelevant.

**In one line:** Pando solved *git server throughput* — concurrent writes to many
branches and massive read fan-out — without leaving git.

## Exactly what Scion solved

Scion is a **different bet**: it concluded that git's decentralization (every clone
is a full, self-contained repo) was actively *hurting* them, because nearly all
clients are agents and jobs that are **online by definition**. So it replaced git.

### Problem it solved #1: the local-copy overhead
Git assumes offline clients needing a complete copy. Anthropic's main-branch history
was ~100 GB, working copy 25 GB, and they did ~25M checkouts/day (CI, agent
sandboxes, research jobs) — naively 600 PB/day of git traffic. The full-local-copy
model was pure overhead for online clients.

**Scion's fix:** clients are always online and fetch what they need. The working
copy is *optional and sparse* — sparse checkouts (only the dirs you ask for) and
virtualized checkouts (materialize files on demand). CI jobs can query source
control via API *without a local repo at all*.

### Problem it solved #2: server-side, lock-free, cheap commits
In git you commit locally then push. At Anthropic's merge rate (30k/day), that
model didn't scale. Scion makes every commit/rebase/merge happen **server-side**,
as a **changeset** in a write-ahead log, with cost scaling with the *change size*,
not the repo size. No packfiles, no locking, no refs to move (refs are discouraged
because global state is a scaling problem).

### Problem it solved #3: repo maintenance
Git needs maintenance (gc, mirrors, seeds). Scion has **no packfiles and no full
materialized copy anywhere** — servers are large caches over Spanner, content-
addressed data never changes once stored, so any server can cache without
coordination. No repo maintenance.

### What Scion did NOT solve
- **General-purpose use.** Anthropic is explicit: Scion is "by no means a suitable
  replacement for git for general use." It only makes sense for enormous monorepos
  with tens of thousands of engineers or agent swarms.
- **Being adoptable.** It diverges from git, so a company would have to migrate its
  *entire* development lifecycle (review, search, CI). Anthropic says a public
  version "wouldn't actually be very useful."
- **Semantic conflicts.** Like Pando, Scion handles the mechanics of commits and
  merges; it does not decide the correct merged outcome.

**In one line:** Scion solved *the local-repo model and server-side commit scaling*
by replacing git with an API-first, online-client VCS — at the cost of git
compatibility and general applicability.

## Now: where does this territory sit for US?

Map it against the org-scaling trajectory from git-bottleneck-analysis.md:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("success", "We are far from both territories", "Pando's territory is git-SERVER throughput at monorepo scale. Scion's is eliminating local repos for online agent clients at 25M-checkouts/day scale. A tool for teams of developers hits neither.")

table = Table([
  Col("Scaling stage", ["Our org today (devs + agents, per-branch)", "Many agents, still per-branch", "Shared-branch integration point", "Very large monorepo, huge push/fetch volume", "Online-agent clients, millions of checkouts/day"], "string"),
  Col("Git status", ["Fine — git invisible", "Fine — git holds", "Bottleneck, but a TOPOLOGY choice (fix = isolate branches)", "Pando territory — server throughput", "Scion territory — local-repo model"], "string"),
  Col("What we do", ["Nothing", "Dep cache, worktree mgmt", "Serialize integration, not writing", "Only if we ever serve monorepo scale", "Only if we ever run Scion-scale workloads"], "string")
])

note = TextContent("The Pando/Scion territory is several stages ahead of us. Our first real wall (shared-branch contention) is a design choice we control, not a git limit. We reach Pando territory only at monorepo server-throughput scale, and Scion territory only at online-agent-client scale. Neither is on the roadmap for a team-orchestration tool.")
```

### The precise location of each territory

**Pando territory begins when:** the *git server itself* can't keep up — push
volume and read fan-out exceed what one (or a replicated) git server handles,
typically a huge monorepo with very many concurrent pushers. This is a
**server-throughput** problem. We would only enter it if Noodlecup ever had to
serve source control for an OpenAI-scale monorepo. A team-orchestration tool that
sits *on top of* existing git remotes (GitHub, GitLab, self-hosted) does not own
that server, so **we never enter Pando territory** — the forge we ride on does, or
doesn't.

**Scion territory begins when:** clients are online agents/jobs and the repo is so
large that the local-copy model is pure overhead — millions of checkouts/day,
100 GB histories. This is a **client-model** problem. We would only enter it if
Noodlecup's own agents needed to operate on a Scion-scale repo without local
copies. For normal projects, worktrees (local copies) are exactly right and cheap
(measured).

### The key realization

**Noodlecup does not own a git server.** We ride on top of whatever remote the
project uses (GitHub, GitLab, a self-hosted forge). Pando and Scion are
*source-control backends* — they live *below* us, at the forge layer. So:

- If a Noodlecup user rides GitHub, **GitHub's** problem is whether *it* adopts
  Pando-like scaling. Not ours.
- If a user has a Scion-scale monorepo, they've already solved source control with
  Scion; Noodlecup would just be one more client. Not our problem to solve.

**Our job is the orchestration layer above source control**, not the source control
itself. The Pando/Scion territory is real, important, and explicitly *not ours to
build* — it's the substrate we sit on. What we take from them is *design lessons*
(derived data ≈ our projections; per-branch independence ≈ our per-agent branches;
route-on-results ≈ our failure routing), not code or architecture to replicate.

## What we DO take from them (the lessons, not the systems)

| Their solution | The lesson for Noodlecup |
|---|---|
| Pando: per-branch independent coordination | Keep agents on independent branches; don't serialize writes |
| Pando: reusable packs / relaxed consistency | Don't fight git's model; work with it |
| Scion: derived data from an append-only log | Validates our event log + projections/snapshots |
| Scion: commits scale with change size, not repo | Keep our operations incremental, not whole-repo |
| Scion: refs are global state = scaling problem | Minimize shared/global refs; prefer per-agent branches |
| Both: semantic conflicts unsolved | We detect + route conflicts; we don't try to auto-merge semantics |
| Both: built by agents | Evidence for Noodlecup's own agentic build thesis |

## The honest boundary statement

```openui-lang
root = Stack([
  boundary
])

boundary = Callout("warning", "The boundary, stated plainly", "Pando/Scion solve source-control BACKEND problems (server throughput, local-repo overhead) at monorepo/agent-swarm scale. Noodlecup is the ORCHESTRATION layer above source control and does not own a git server. We enter their territory only if we ever build or ride a source-control backend at that scale — which is not the product. We take their design lessons, not their systems.")

```

## Open questions added

60. **Forge assumption:** does Noodlecup always ride an external git remote (GitHub/
    GitLab/self-hosted), and do we ever own/serve a repository ourselves? (This
    determines whether Pando territory is ever ours.)
61. **Client-model check:** do Noodlecup's agents ever need to operate without local
    copies (Scion-style), or are worktrees always sufficient for our project sizes?
62. **Lesson capture:** which Pando/Scion design lessons do we commit to now (e.g.
    derived-data ≈ projections, per-branch independence), so they inform M0+ without
    us building their systems?