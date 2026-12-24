# Scenario Matrix — The Full Possibility Space

> Concept phase artifact. No code yet. The goal here is exhaustive enumeration:
> every dimension of how Noodlecup can be used, every combination worth
> calculating, and where each combination lands. This collects and extends the
> individual scenario docs (scaling-11-agents, scaling-10-developers) into one
> systematic map so the planning session reasons from completeness, not samples.

## How to read this

A "case" is a point in the space defined by the dimensions below. We don't test
every point — we identify the **axes that change the answer**, bucket combinations
into regimes, and note which regimes are (a) supported today, (b) supported with
work, or (c) break the current design. The individual scenario docs are the
worked examples; this matrix is the map they live on.

## The dimensions

Every scenario is a coordinate across these eight axes.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("info", "Eight axes define every scenario", "Who runs it, how many, what harnesses, what topology, where state lives, how long it runs, what it costs, and how far it moves.")

table = Table([
  Col("#", ["1", "2", "3", "4", "5", "6", "7", "8"], "string"),
  Col("Axis", ["Users", "Agent count", "Harness mix", "Orchestration topology", "State / substrate", "Lifecycle", "Budget / quota", "Portability"], "string"),
  Col("Values", ["1 dev / team / org", "1 → 100+ instances", "single / multi / cross-harness", "none / conductor / peer / nested-swarm", "local / shared-remote / shared-server", "short / long / resumable / teleport", "uncapped / capped / per-account", "stay / move-host / fork"], "string")
])

note = TextContent("Most scenarios are interesting because 2-3 axes move together. The matrix below buckets the combinations that actually change the design answer.")
```

### Axis definitions

1. **Users** — how many humans drive Noodlecup on the project.
   - `1` solo developer
   - `team` a handful (2–10) sharing a project
   - `org` many, needing permissions/audit
2. **Agent count** — how many Noodlecup instances are live at once.
   - `1` single agent
   - `few` 2–5 (plan/build/review)
   - `many` 6–20 (the 11-agent case)
   - `swarm` 20–100+ (the nested case)
3. **Harness mix** — how many different harnesses are involved.
   - `single` one harness (all Pi, or all Antigravity)
   - `multi` several harnesses, same role
   - `cross` orchestrator harness ≠ worker harness (Claude → Antigravity)
4. **Orchestration topology** — how work is directed.
   - `none` independent agents, no coordination
   - `conductor` one orchestrator routes hand-offs
   - `peer` agents message each other directly
   - `nested` harness-internal swarms under Noodlecup instances
5. **State / substrate** — where the shared truth lives.
   - `local` host-local SQLite + worktrees (current design)
   - `shared-remote` git remote is the coordination point
   - `shared-server` central DB/daemon (teams tier)
6. **Lifecycle** — how long a session lives and whether it moves.
   - `short` run-and-done
   - `long` days/weeks, accumulates events
   - `resumable` survives restart
   - `teleport` moves between hosts
7. **Budget / quota** — cost control posture.
   - `uncapped` no limits
   - `capped` per-run / per-instance ceilings
   - `per-account` tied to each login's plan/quota
8. **Portability** — does the session or profile move.
   - `stay` fixed to one host
   - `move` session teleports to another host
   - `fork` session branches into a variant

## The regime buckets (combinations that change the answer)

Not all 3^8 combinations matter. These are the regimes where the design answer
actually differs. Each maps to the scenario doc(s) that work it through.

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Nine regimes cover the space", "Beyond these, combinations are variations in degree, not changes in kind. Each regime has a verdict under the current design.")

table = Table([
  Col("Regime", ["R1 Solo single-agent", "R2 Solo few agents", "R3 Solo conductor + workers", "R4 Solo nested swarm", "R5 Team, local consoles", "R6 Team, shared server", "R7 Long-lived / resumable", "R8 Teleport", "R9 Uncapped swarm"], "string"),
  Col("Axes", ["1 user, 1 agent, local", "1 user, 2-5 agents, local", "1 user, conductor + N workers", "1 user, instances + harness swarms", "N users, each own console", "N users, central backend", "any, days+ of events", "any, session moves host", "many agents, no caps"], "string"),
  Col("Verdict", ["Trivially supported", "Supported — core use case", "Supported — the moat scenario", "Breaks — visibility gap", "Supported with friction", "Not supported — needs Postgres tier", "Needs snapshots/projections", "Needs secret-portability model", "Footgun — needs caps"], "string")
])

note = TextContent("R1-R3 are the happy path the current design serves. R4-R9 are the ceilings each scenario doc exposed. The planning session is really deciding how much of R4-R9 to design for now vs later.")
```

## Calculating the possibility space

The full cross-product is large, but most cells are degenerate. Here's the
reduction:

| Axis | Values | Notes |
|---|---|---|
| Users | 3 | solo / team / org |
| Agent count | 4 | 1 / few / many / swarm |
| Harness mix | 3 | single / multi / cross |
| Topology | 4 | none / conductor / peer / nested |
| State | 3 | local / shared-remote / shared-server |
| Lifecycle | 4 | short / long / resumable / teleport |
| Budget | 3 | uncapped / capped / per-account |
| Portability | 3 | stay / move / fork |

Raw cross-product: 3×4×3×4×3×4×3×3 = **349,921** nominal combinations. But most
are impossible or meaningless (e.g. `teleport` + `stay` portability; `org` users
with `local` state and no shared server; `nested` topology with `1` agent). After
removing contradictions and collapsing degree-only variations, the **distinct
design-relevant regimes are the nine above**, with a few more worth a line each:

### Additional regimes worth listing (lower priority)

- **R10 Peer topology** — agents message each other directly, no conductor.
  Current design routes through the console; peer-to-peer is a different model.
  Not yet explored in any doc.
- **R11 Fork / branch-of-a-session** — a session forks into a variant (try two
  approaches). Event-sourced log makes this native, but no doc works it through.
- **R12 Multi-repo project** — one "project" spans several repos. Worktree-per-
  repo, cross-repo hand-offs. Untouched so far.
- **R13 Remote/sandbox execution** — agents run in cloud sandboxes, not local
  worktrees (the M4 milestone). Changes the substrate axis entirely.
- **R14 Offline / degraded** — a dev works offline; agents queue or fail. Git's
  offline heritage vs Noodlecup's online assumption.
- **R15 Adversarial / untrusted agents** — an agent (or orchestrator) is
  compromised. Security boundary from risks doc, now a full regime.

## The two products the matrix reveals

Cross-referencing the regime verdicts, the space splits cleanly along the
**State** and **Users** axes:

```openui-lang
root = Stack([
  diagram,
  note
])

diagram = Diagram("flowchart TD\n  A[local state]\n  B[shared-remote]\n  C[shared-server]\n  A --> D[Personal console]\n  B --> D\n  B --> E[Team platform]\n  C --> E\n  D --> F[R1 R2 R3 R7 R8 R11]\n  E --> G[R5 R6 R9 R10 R12 R13 R15]")

note = TextContent("Local/shared-remote state with solo-or-small-team users is the Personal console (well-specified). Shared-server state or org-scale users is the Team platform (the hard, undifferentiated-so-far layer). The matrix confirms two products hiding in one name.")
```

## Coverage check — what each doc covers, what's missing

| Doc | Regimes it works | Gaps it leaves |
|---|---|---|
| agent-configuration.md | R1, R2 (credential setup) | Team credential sharing (R6) |
| multi-agent-orchestration.md | R3 (conductor + workers) | Peer (R10), fork (R11), multi-repo (R12) |
| risks-and-open-questions.md | R4 (nested swarm), R7 (snapshots) | Security regime (R15) only sketched |
| scaling-11-agents.md | R4, R9 (swarm, uncapped) | Caps design, scheduling waves |
| scaling-10-developers.md | R5, R6 (team) | Cross-host routing, shared state sync |
| research-pando-scion.md | Substrate context for R5, R6 | Direct design implications partial |

**Regimes with no dedicated doc yet:** R10 (peer), R11 (fork), R12 (multi-repo),
R13 (remote sandbox), R14 (offline), R15 (adversarial). These are the next
candidates to work through, or to explicitly defer.

## What this matrix is for

The planning session should not try to solve all 349k combinations. It should:

1. **Confirm the nine regimes** are the right buckets (add/remove/split).
2. **Rank R4–R9 + R10–R15** by how much each must be designed for in M0–M4.
3. **Commit to the personal-vs-team fork** (the State × Users split), since it
   determines whether R6/R9/R10/R12/R15 are in scope now.
4. **Pick the load-bearing walls** — from the verdicts, the ones that block the
   most regimes are: snapshots/projections (R7), sub-agent stance (R4), caps
   (R9), and the shared-state model (R6).

```openui-lang
root = Stack([
  intro,
  list
])

intro = Callout("success", "The map is complete enough to plan from", "349,921 nominal combinations reduce to 9 primary regimes + 6 secondary. Every scenario doc maps onto it, and the gaps are named.")

list = Table([
  Col("Decision the matrix forces", ["Confirm the 9 regimes", "Rank R4-R15 by M0-M4 need", "Personal vs team fork", "Load-bearing walls: snapshots, sub-agent stance, caps, shared state"], "string"),
  Col("Owner", ["Planning session", "Planning session", "Planning session — biggest fork", "Design spikes"], "string")
])
```

## Open questions added by the matrix

17. **Regime validation:** are R1–R9 (+R10–R15) the right buckets, or are there
    regimes we haven't imagined? (This doc is the place to argue that.)
18. **Scope per milestone:** which regimes must M0–M4 support, and which are
    explicitly deferred?
19. **The personal/team fork:** which product does Noodlecup ship first, and does
    the other get a clean path later?
20. **Degenerate combinations:** confirm which of the 349k cells are genuinely
    impossible (so we don't waste design effort on them).