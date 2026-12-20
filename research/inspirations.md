# Inspirations

What inspired the design direction of Noodlecup, and what each inspiration taught us.

## Primary inspirations

### bb (get-bb/bb) — https://github.com/get-bb/bb

An agentic IDE (MIT, TypeScript monorepo, ~6.8K stars) where threads run in
environments (project checkouts or git worktrees), an agent can spawn other
agents, and every surface — desktop app, web, CLI, HTTP API — is a first-class
way to drive the same core.

**What we take from it:**
- The thread/environment/provider mental model is clean and composable.
- The plugin SDK depth: every feature is a plugin, and core features route
  through the same APIs as plugins (dogfooding rule).
- Server owns product policy; host daemon owns host-local primitives. That
  split works.
- Worktree-per-thread with setup/teardown hooks (`.bb-env-setup.sh`) for
  dependency installation.

**What we do differently:**
- bb's positioning as an "IDE" invites comparisons it doesn't win (no LSP,
  editor features). Noodlecup is an orchestration console, named and scoped as
  such.
- bb grew to ~45 packages and ~55 plugins organically. We start small and
  split only on real duplication.
- Event-sourced session log from day one (bb's teleport-equivalent had to be
  built later).

### Cloudroom (davidondrej/cloudroom) — https://github.com/davidondrej/cloudroom

Runs any coding agent harness in isolated cloud sandboxes. Its headline
feature is Teleport: freeze a running session, move its history, resume it on
another machine with the same chat, model, and effort. Apache-2.0. Rust core
service + TypeScript GUI built on bb.

**What we take from it:**
- The division of responsibility: the harness keeps its own agent loop, tools,
  and login; our platform owns the sandbox, the process, the queue, recorded
  history, and recovery. We never sit between the agent and the model
  provider.
- Session portability as the moat. This is the one feature Cloudroom's reviews
  single out as a genuine differentiator.
- Bring-your-own subscription as the default billing model — no markup on
  model usage.
- Self-hostable core (single install script) as an option, hosted service as
  an option.

**What we do differently:**
- We design the append-only event log into the storage layer from the start
  instead of bolting recovery on after the fact.
- TypeScript core first; Rust only for measured hot paths (PTY bridging, file
  watching, session recording) as native modules — per benchmark evidence
  (see research.md).

## Market comparables studied

| Product | Traction | Lesson for us |
|---|---|---|
| Paseo (getpaseo/paseo) | 28.4K stars, TypeScript, desktop + mobile | Mobile-first supervision is a real demand; largest open orchestrator |
| oh-my-claudecode | 41.4K stars, TypeScript | Teams-first orchestration on top of Claude Code has the biggest audience |
| agent-orchestrator (OrchestratorInc) | 15.8K stars, Apache-2.0, TS + mobile | CI-integrated failure routing: failed checks and review comments bounce back to the worker owning the branch |
| Conductor (Melty Labs) | macOS only, proprietary | Worktrees named after cities, per-workspace port ranges ($CONDUCTOR_PORT); setup scripts are mandatory because fresh worktrees lack node_modules/.env; Meta acquisition drama (Nov 2026) shows market instability |
| Devin Desktop (Cognition) | Proprietary, full IDE + Kanban agent manager | ACP at launch for third-party agents; "command center" framing over editor framing |
| Zed | Rust editor, ACP threads | Worktree-per-thread as opt-in, not forced |
| Agent Console (ms2sato) | Small, MIT, web console | MCP-based orchestration where any agent becomes the orchestrator; annotated diff review workers |
| Cursor | Proprietary | 8 local worktrees + cloud VMs; least agent-agnostic of the group |

## Research anchors

- arXiv 2609.00006 — "Harness Engineering: Anatomy, Architecture, and
  Evolution of Coding Agents" (source-code study of 11 production harnesses,
  ~4M LOC). Key findings we design against:
  - No harness imports LangChain/LangGraph/AutoGen. The field runs on
    hand-rolled async loops and deterministic retrieval (ripgrep, tree-sitter,
    glob).
  - SKILL.md-style skills lead MCP in adoption (9/11 vs 8/11).
  - ACP shipped in six systems and acquired a third role: harness hosting.
- Azure Architecture Center on event sourcing — apply selectively (session
  logs), never wholesale.
- jasonmcaffee.com Rust rewrite measurements — RAM -92.5%, CPU/request -84%,
  p95 -86% on request-serving services; median throughput 2.9x. Motivates
  Rust for measured hot paths only.
- HN thread 44118251 — Tauri-to-Electron migration over webview rendering
  differences. Motivates Electron as default desktop shell.

## Naming

Project name: **Noodlecup** — primary domain `noodlecup.app`, secondary
`noodlecup.dev`. Both verified no-registrant via Google Registry RDAP as of
2026-12-18. (`noodlecup.com` is registered, so `.app` is the primary.)

Naming history: started as "Weaver" (rejected: weaver.dev unavailable
everywhere), then "Noodles" (rejected: premium/holdback on .app and .dev,
confirmed unavailable at the registrar), through a batch of dummy and
coined candidates, landing on **Noodlecup** in the agreed register: **cute,
cozy, a little dumb**. The category is saturated with aggressive names
("fleet", "swarm", "orchestra"), so a soft noodly cup running your agents is
memorable and on-brand for the anti-hype positioning. Mascot potential: a
steaming cup of brain-noodles herding agent strands.

Action item: register `noodlecup.app` (and grab `noodlecup.dev` as a
defensive catch) before the planning session. RDAP shows no registrant, but
final buyability/price is confirmed at the registrar (Cloudflare/GoDaddy).

Backups verified free on both .app and .dev, if noodlecup ever falls through:
Wobblewob, Flumox, Cozblob, Gloopbot, Noodlepod.