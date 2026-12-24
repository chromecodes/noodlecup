# Research

Critical research findings backing the technical direction of Noodlecup, with
positive and negative evidence for each major decision.

## 1. Category landscape (as of Dec 2026)

The market split into two shapes:

- **Agent workspaces / orchestrators**: launch and supervise many agents
  (bb, Conductor, Orchestrator, Paseo, Cloudroom, oh-my-claudecode).
- **Agentic IDEs**: editor-first with agents embedded (Cursor, Zed, Devin
  Desktop, JetBrains+Junie).

"We run multiple agents in git worktrees" is now commodity — it is a feature of
at least eleven products, four free and open source. The defensible positions:

| Moat | Owner |
|---|---|
| Session portability (freeze/move/resume) | Cloudroom |
| CI-integrated failure routing (checks bounce to owning worker) | Orchestrator |
| Self-customizing substrate | bb |
| Teams-first orchestration on Claude Code | oh-my-claudecode |
| Mobile supervision | Paseo |

**Implication for Noodlecup:** do not build another worktree launcher. Pick a
narrow moat (planned candidate: event-sourced sessions with teleport-grade
portability plus failure-routing loops) and treat ACP + skills + MCP as
mandatory plumbing.

## 2. Converged patterns every serious product shares

These are table stakes; a new entrant either matches them or is invisible:

1. **Git worktree per task** as the universal isolation primitive, with setup
   scripts because fresh worktrees lack node_modules/.env.
2. **Bring-your-own subscription** — agents ride the user's existing Claude
   Pro/Max or ChatGPT login; the platform never resells model access. Beware
   silent billing switches (Conductor's ANTHROPIC_API_KEY footnote).
3. **ACP (Agent Client Protocol)** for interop — supported by Devin Desktop,
   Zed, Cloudroom; six of eleven harnesses in the arXiv corpus ship it.
4. **Skills over MCP** — SKILL.md-style folders beat MCP in adoption
   (9/11 vs 8/11); MCP formalized a Skills extension (SEP-2640, Final).
5. **Mobile companions** for supervising long runs (Orchestrator, Paseo, bb,
   Cloudroom all ship phone apps).
6. **Cloud threads** with one sandbox + one branch per agent for remote
   execution.

## 3. Stack decision evidence

### 3.1 Language & runtime: TypeScript core (revised — was "Rust daemon")

**Positive:** every serious orchestrator in the category is TypeScript (Paseo,
Orchestrator, oh-my-claudecode, bb). Hiring, ecosystem, and plugin authoring
all favor TS.

**Negative (for full-Rust):** the measured Rust rewrite wins (RAM -92.5%,
CPU/request -84%, p95 -86%) apply to request-serving, I/O-heavy services.
Orchestration logic is not the bottleneck; PTY/file-watcher/session-recording
hot paths are.

**Decision:** TypeScript monorepo core. Rust (or a C++ N-API module) only for
measured hot paths as native modules — Cloudroom's actual split, which the
benchmarks support. Benchmark before rewriting anything.

### 3.2 Desktop shell: Electron (revised — was "Tauri")

**Positive for Tauri:** 10-15x smaller binary; system webview; good Rust
integration; Windows WebView2 is solid; some teams run it fine with polyfills
and E2E tests.

**Negative for Tauri (decisive):** teams migrated from Tauri back to Electron
over webview rendering differences; complex web apps hit bugs on macOS with
years-old webviews; Linux rendering/crash issues; the Tauri 1.x to 2.0
migration blocked open-source projects for months.

**Decision:** Electron as default (proven for bb and Cloudroom GUIs). Revisit
Tauri only if the UI stays simple or binary size becomes a selling point.

### 3.3 State model: selective event sourcing (revised — was "event-sourced everything")

**Positive:** auditability and replay are exactly what session teleport needs;
Cloudroom had to build this from scratch on top of mutable storage.

**Negative:** Azure's own guidance — eventual consistency between log and
projections is inherent; the pattern constrains future design; costly to
migrate in or out; CRUD is sufficient for settings, projects, profiles.

**Decision:** append-only event log for the thread/session stream only (enables
teleport, fork, replay, audit). Traditional CRUD (SQLite + Drizzle) for
everything else.

### 3.4 Provider integration: typed subprocess bridges (revised — was "WASM adapters")

**Positive for WASM:** fuel metering, memory limits, no I/O by default;
Goldman Sachs runs its API gateway plugin ecosystem on WASM at scale; real
crash isolation.

**Negative for WASM (decisive here):** provider adapters need subprocess/PTY
control that WASI does not cover; component-model tooling is immature;
pre-compilation is required for production; a Rust/WASM authoring requirement
shrinks the plugin contributor pool versus TypeScript.

**Decision:** typed subprocess bridges per provider (the industry norm per the
arXiv study), speaking each provider's native CLI protocol. Revisit WASM only
if untrusted third-party plugins become a requirement.

### 3.5 Package structure: start small (confirmed, softened)

**Positive:** package-sprawl critique is well documented (React 32, Parcel 81,
Babel 138 packages); "masking the monolith" behind fake package boundaries is
a recognized anti-pattern.

**Negative:** the critique argues for fewer packages, not zero structure;
Turborepo itself has documented 100%-CPU hangs on ~43-package monorepos
(vercel/turborepo#8801, unsigned macOS binaries persisted until 2.9.15-canary).

**Decision:** 5-8 packages at start, split on real duplication only. Pin
Turbo versions and test builds on macOS CI early.

### 3.6 Runtime optionality: Bun (downgraded — was "Bun or Node")

**Positive:** near-100% Node API compatibility claimed, tested daily against
Node's own suite; native addons via N-API mostly work.

**Negative:** Bun's own docs list gaps (module system, process.binding
partial); an agentic harness lives or dies on exactly the native deps that are
risky there (better-sqlite3, node-pty).

**Decision:** Node LTS as the supported runtime. Bun as an optional
benchmark target, not a shipped configuration, unless day-one native-module
testing passes cleanly.

### 3.7 Database: SQLite + WAL (confirmed, with constraint)

SQLite WAL gives concurrent readers and writers, which supports a split
server/daemon design — as long as both processes stay on one host. WAL does
not work over network filesystems. Fine for local-first; a shared remote DB
would need a different engine (Postgres via Drizzle later, if ever).

### 3.8 Extensibility: skills + MCP first (confirmed by ecosystem convergence)

Build the plugin SDK around two standards — SKILL.md-style skills folders and
MCP — with a native SDK only for deep integration (custom UI surfaces, tools,
services). A bespoke SDK alone (bb's approach) buys depth but not interop.

## 4. Risks identified

1. **Market instability:** Conductor's Meta acquisition drama (announced
   wind-down Nov 4 2026, withdrawn Nov 13) shows the category is consolidating
   under big platforms. A new entrant needs a moat, not parity.
2. **Positioning:** bb's HN reception ("gimmick", "this isn't an IDE") shows
   branding must match substance. Noodlecup is scoped as an orchestration console.
3. **Pricing churn:** Cloudroom changed pricing once post-launch and its own
   site shows inconsistent harness counts. If we ever price a hosted tier,
   publish numbers carefully.
4. **Protocol drift:** ACP, MCP, and the Skills extension are all moving
   targets. Isolate protocol adapters behind interfaces.

## 5. Sources

- arXiv 2609.00006 — Harness Engineering (11-harness source-code study)
- Azure Architecture Center — Event Sourcing Pattern
- jasonmcaffee.com/articles/rust-rewrite — measured Node-to-Rust results
- news.ycombinator.com/item?id=44118251 — Tauri to Electron migration thread
- news.ycombinator.com/item?id=49272048 — bb HN thread
- vercel/turborepo issues #8801, #7515 — large-monorepo build issues
- sqlite.org/wal.html — WAL concurrency and limitations
- modelcontextprotocol.io/extensions/skills/overview — Skills over MCP (SEP-2640)
- paradev.com/compare/best-agentic-ide — category roundup
- opensourcealternatives.to/alternative-to/conductor — alternatives landscape
- ty1er.com/cloudroom-review — Cloudroom v202 review
- aiignitions.com/conductor-review — Conductor design details
- devin.ai/blog/windsurf-is-now-devin-desktop — ACP adoption by Cognition
- GitHub: getpaseo/paseo, OrchestratorInc/agent-orchestrator,
  Yeachan-Heo/oh-my-claudecode, ms2sato/agent-console, get-bb/bb,
  davidondrej/cloudroom