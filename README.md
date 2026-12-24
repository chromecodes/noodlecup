# Noodlecup

**Local-first agentic orchestration console — not an IDE.**

Noodlecup connects multiple coding-agent harnesses (Pi, Antigravity `agy`, OpenCode) under one keyboard-first shell. Each harness runs as an isolated per-profile instance with its own credentials, login, and plan. Only code is pushed to your git forge — every thread, ledger, log, note, and key stays on your machine.

> **Orchestrate coding agents. Never break main.**

---

## What's in this repo

```
noodlecup/
├── apps/
│   ├── console/     # BB-style React + Vite chat console
│   ├── server/      # Fastify + WebSocket API, process lifecycle, auth runner
│   ├── desktop/     # Thin Electron shell with native WebContentsView browser
│   ├── extension/   # Optional MV3 Chrome/Edge bridge (loopback JSON-RPC)
│   └── web/         # Static Vite landing page (mounted at /site/)
├── packages/
│   ├── domain/      # Shared TS/Zod types, HarnessBridge contract, normalized events
│   ├── db/          # Drizzle SQLite (WAL) schema, migrations, repositories
│   ├── bridges/     # Shared ACP client + Pi / Antigravity / OpenCode / mock bridges
│   └── browser/     # Clean-room browser agent core (CDP, Playwright MCP)
├── AGENTS.md        # Compact agent rules + progressive-loading doc router (CLAUDE.md symlink)
├── docs/            # Active blueprints, living ADRs, agent-history/, and archive/ (shipped)
└── notes/           # Non-active reference library: concepts/, research/, pitch/ (keep separate)
```

---

## Quick start

### Prerequisites

- **Node ≥ 22** (verified on v26.14.0)
- **pnpm ≥ 12.25.1**
- Harness CLIs on PATH (optional, for live agent connections): `pi`, `agy`, `opencode`

### Install & develop

```sh
# Install dependencies
pnpm install

# Typecheck all workspaces
pnpm typecheck

# Run tests
pnpm test

# Build everything
pnpm build

# Dev: landing page only
pnpm --filter @noodlecup/web dev      # → http://localhost:5173

# Dev: console + server
pnpm --filter @noodlecup/console dev
pnpm --filter @noodlecup/server dev

# Preview production landing page
pnpm --filter @noodlecup/web preview  # → http://localhost:4173
```

### Build the browser extension

```sh
pnpm --filter @noodlecup/extension build
# Then load apps/extension/dist/ as an unpacked extension in Chrome/Edge
```

---

## What Noodlecup does

| Capability | Detail |
|---|---|
| **Multi-harness isolated profiles** | Pi, Antigravity, OpenCode side by side; each profile owns an isolated credential home and login |
| **SecretStore** | OS keychain (Linux/macOS/Windows) with AES-256-GCM encrypted-file fallback; zero plaintext secrets in SQLite or logs |
| **4-column keyboard-first shell** | Module Column / Nav / Workspace / Sub Actions; frameless Electron shell; tiling-WM friendly |
| **Native WebContentsView browser** | Persistent logins; Desktop / Mobile / Fullscreen viewports; DevTools; domain allow/deny |
| **Real PTY terminal** | xterm.js over POSIX PTY bridge; job control, ANSI output, resize, clickable links |
| **Rich markdown + TTS** | Mermaid, Recharts, KaTeX, callouts, diffs, CSV/MD export, collapsible sections, floating TTS player |
| **Notes, Vault, UI Guide** | SQLite Notes; Obsidian-style local Markdown Vault; living in-app UI Guide |
| **Local git safety** | Read-only branch/status/diff; plain checkout with dirty-tree `409` guard; Open-in-App launchers |
| **Event-sourced threads** | Append-only event log in SQLite — replay, fork, audit |

---

## Roadmap

| Stage | Status | Scope |
|---|---|---|
| Console v1 & Desktop | Shipped | Multi-harness profiles, event-sourced threads, Electron shell, WebContentsView, PTY terminal, Notes, Vault, UI Guide, TTS, optional MV3 extension |
| M0–M1 · Orchestration | Next | Ticket ledger, orchestrator agent, sequence plans, switch file locks, 3-way handovers, forge PR driving |
| M3 · Org Phase | Planned | BYO Supabase board + socket channel for multi-operator teams |
| M4 · Ecosystem | Deferred | Open org registry, RBAC, SSO, Postgres swap, remote sandboxes, teleport |

See [`docs/project-overview.md`](docs/project-overview.md) for the full project overview, and [`docs/what-is-it.md`](docs/what-is-it.md) for a plain-language explanation.

---

## Project structure & conventions

- **9-workspace pnpm monorepo** — `packages/{domain,db,bridges,browser}` and `apps/{server,console,desktop,extension,web}`
- **Zero SQL outside `packages/db`** — all data access through Drizzle + repositories
- **Zero hardcoded hex colors** — strict 3-tone OKLCH zinc (950/900/850 + soft white)
- **`actorId` on every durable entity** — attribution, audit, and future SSO/RBAC seam
- **`secretRef` indirection** — secrets referenced by ID, never stored raw
- **Honest metrics** — stats return `null` until bridges emit real usage
- **Dirty tree → 409** — plain git checkout only; no risk of clobbering uncommitted edits

---

## Contributing

This is an active project with a documented concept phase (all 119 grill-me questions resolved in [`notes/concepts/decision-brief.md`](notes/concepts/decision-brief.md)). Active blueprints live in [`docs/`](docs/), shipped blueprints in [`docs/archive/`](docs/archive/), reference notes in [`notes/`](notes/), agent rules in [`AGENTS.md`](AGENTS.md), and thread history in [`docs/agent-history/`](docs/agent-history/).

Before building a feature, check the relevant blueprint and decision doc first. The project follows a blueprint-before-code discipline.

---

## License

Private / internal. See [`package.json`](package.json) for package details.
