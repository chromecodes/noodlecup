# The Forge Assumption — Which Remote, and What Noodlecup Owns vs Delegates

> Concept phase. Clarifies distribution-plan.md open q #60: is the remote GitHub, or
> another platform (GitLab, Gitea, self-hosted), and does it matter? The answer
> shapes what Noodlecup builds versus delegates. Cross-references
> public-repo-membership.md, pando-scion-territory-map.md,
> org-stages-chaos-and-enterprise.md, git-bottleneck-analysis.md.

## The question

"We are using GitHub as remote source, or any other platform?" — two parts:
1. **Is Noodlecup tied to GitHub specifically?**
2. **Does the choice of forge (GitHub vs GitLab vs self-hosted) change the design?**

## The answer: Noodlecup is forge-agnostic by design

Noodlecup should **not** be tied to GitHub. It rides on top of *whatever git remote
the project uses*, treating the forge as a **pluggable substrate**, not a dependency.
The reasons:

1. **Git is the protocol, not the platform.** GitHub, GitLab, Gitea, Codeberg, and
   self-hosted git all speak the same git protocol. Noodlecup's work state (branches,
   commits, the manifest, the worktrees) is pure git — it works against any of them.
2. **The chaos zone is open-source-shaped**, and open source lives on many forges
   (GitHub dominates but Gitea/Codeberg/self-hosted are real). Tying to GitHub would
   narrow the addressable project.
3. **enterprise-posture.md and pando-scion-territory-map.md already concluded Noodlecup
   does not own a git server.** It rides on a forge. Which forge is the *user's*
   choice, not Noodlecup's.

So the default posture: **Noodlecup supports any git remote; GitHub is the common
case, not the requirement.**

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("info", "Noodlecup rides any git remote — forge-agnostic", "GitHub is the common case but not a dependency. The work state is pure git, so any forge that speaks the git protocol works.")

diagram = Diagram("flowchart TD\n  N[Noodlecup]\n  A[Git protocol - universal]\n  G[GitHub]\n  L[GitLab]\n  T[Gitea / self-hosted]\n  C[Codeberg / other]\n  N --> A\n  A --> G\n  A --> L\n  A --> T\n  A --> C")

note = TextContent("Noodlecup talks to the git protocol, not to a specific forge's API. The forge is a swappable substrate underneath the work state.")
```

## What Noodlecup owns vs. delegates to the forge

This is the important boundary. Noodlecup delegates everything the forge is good at
and owns only the orchestration layer:

| Concern | Owner | Notes |
|---|---|---|
| Code storage / history | **Forge** | git objects, refs — the forge's job |
| Code write access (push) | **Forge** | collaborators, branch protection |
| Public/private visibility | **Forge** | repo settings |
| CI runners (optional) | **Forge** | or external |
| Worktrees / branches for agents | **Noodlecup** | local isolation |
| Org manifest / membership | **Noodlecup** | in the repo, forge-agnostic |
| Task board / coordination | **Noodlecup** | the org layer |
| Event log / audit | **Noodlecup** | session state |
| "Never break main" gate | **Noodlecup + forge** | Noodlecup verifies; forge enforces push |
| Agent orchestration / relay | **Noodlecup** | the product |

**The rule:** Noodlecup never reimplements what a forge does (storage, access
control, visibility). It adds the orchestration layer on top. This keeps Noodlecup
small and forge-agnostic.

## Does the forge choice change anything? (mostly no, with caveats)

For the **core design**, the forge choice is irrelevant — git is git. But a few
things vary by forge, and Noodlecup should treat them as *adapter details*, not
core logic:

```openui-lang
root = Stack([
  table,
  note
])

table = Table([
  Col("Thing that varies by forge", ["Repo visibility / access API", "Branch protection rules", "PR / review API", "CI integration", "Rate limits", "Webhooks / events"], "string"),
  Col("Does it change core design?", ["No — adapter detail", "No — Noodlecup verifies anyway", "No — Noodlecup has own board", "No — optional", "No — but affects throughput", "No — optional enhancement"], "string"),
  Col("Noodlecup stance", ["Read via git/forge API if needed", "Defensive: verify before main regardless", "Own task board, not forge PRs", "Own verification, forge CI optional", "Tune concurrency per forge", "Use for live channel if available"], "string")
])

note = TextContent("Forge-specific features are optional adapters, not core. Noodlecup's core (work state, manifest, board, verification) is forge-agnostic. A forge integration is a thin adapter per platform.")
```

The one place a forge *could* matter: if Noodlecup wanted to use forge-specific
features (GitHub's PR review, GitLab's pipelines, webhooks for the live channel),
those become **optional adapters** that enhance the experience on a given forge but
are never required. The core works without them.

## Why not build Noodlecup's own forge? (the Pando/Scion point again)

This connects back to pando-scion-territory-map.md: **Noodlecup does not own a git
server.** Building or running a forge would mean entering the Pando/Scion territory
(source-control backend) that we explicitly decided is not our product. Riding an
existing forge keeps Noodlecup in the orchestration layer where it belongs.

If a user has a Scion-scale monorepo, they've already solved source control; Noodlecup
is just one more client. If a user is on GitHub, GitHub's scaling is GitHub's problem.
Noodlecup never has to answer "can our git server handle this."

## The minimal forge contract

For Noodlecup to work against any forge, it needs only a **minimal contract** — the
things every git host provides:

1. **A git remote URL** the user's Noodlecup can clone/fetch/push to (via standard
   git auth).
2. **Read access** to the repo (for the work state, manifest, board).
3. **Write access** for members who push (gated by the forge's own auth).

That's it. Everything else (visibility, protection, PRs, CI) is optional forge
feature that Noodlecup can use *if present* but never depends on.

## GitHub specifically (the common case)

Since GitHub is the most likely forge for the chaos zone's open-source projects, it's
worth noting what Noodlecup would use there — but as an *adapter*, not a dependency:

- **Repo + git protocol:** the substrate (universal).
- **Branch protection:** could enforce "never break main" at the forge level, but
  Noodlecup's own verification gate is the primary mechanism (works everywhere).
- **PRs/reviews:** optional — Noodlecup has its own task board, so forge PRs are a
  convenience, not a requirement.
- **Webhooks/API:** optional — could feed the live coordination channel, but the
  channel works without them.

So even on GitHub, Noodlecup's core doesn't *need* GitHub-specific features. They're
enhancements.

## The decision, stated

```openui-lang
root = Stack([
  decision,
  note
])

decision = Callout("success", "Decision: forge-agnostic, GitHub as common case", "Noodlecup rides any git remote (GitHub, GitLab, Gitea, self-hosted) via the universal git protocol. It delegates storage, access control, and visibility to the forge, and owns only the orchestration layer (worktrees, manifest, board, event log, verification, relay). Forge-specific features are optional adapters, never core dependencies. Noodlecup never runs its own forge.")

note = TextContent("This keeps Noodlecup small, open-source-friendly, and out of the Pando/Scion source-control-backend territory. The user chooses the forge; Noodlecup adapts to it.")
```

## Open questions added

92. **Forge adapter scope:** which forge-specific features (if any) does Noodlecup
    integrate first — GitHub PRs? webhooks? branch protection? Or stay pure-git?
93. **Auth handling:** how does Noodlecup handle git auth across forges (SSH keys,
    tokens, forge-specific auth) without tying to one platform?
94. **Minimum forge contract:** confirm the minimal contract (remote URL + read +
    member write) is sufficient for the whole chaos-zone feature set.
95. **Self-hosted support:** does the chaos zone explicitly support self-hosted git
    (Gitea etc.), or is GitHub/GitLab the practical floor?