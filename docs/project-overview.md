# Noodlecup — Project Overview

**Version:** 0.1.0
**Status:** v1 console shipped; Mobile v2 E2EE companion shipped (Mobile Connect transport strategy on hold); orchestration engine (M0–M1) planned for next
**Repo:** `noodlecup` (pnpm monorepo, 16 workspaces)
**Primary domain:** `noodlecup.app` (secondary: `noodlecup.dev`)

---

## What Noodlecup Is

Noodlecup is a **local-first, agentic orchestration console** — not an IDE. It connects multiple
coding-agent harnesses (Pi, Antigravity `agy`, OpenCode) under one keyboard-first shell, runs each
as an isolated per-profile instance, and drives them through tasks while keeping all agent, thread,
and ledger data on the operator's machine. Only code is pushed to your git forge.

For multi-operator teams, the same ticket schema replicates to a Supabase database the org creates
itself, paired with an ephemeral socket channel for chat, voice, and presence. Noodlecup owns no git
server and no org server.

The core positioning: **Orchestrate coding agents. Never break main.**

---

## Why Noodlecup Exists

The agent-tool market (as of Dec 2026) splits into two shapes: **agent workspaces/orchestrators**
(bb, Conductor, Orchestrator, Paseo, Cloudroom, oh-my-claudecode) and **agentic IDEs** (Cursor, Zed,
Devin Desktop, JetBrains+Junie). Running multiple agents in git worktrees is now commodity — it's a
feature of at least eleven products. Noodlecup intentionally does **not** build another worktree
launcher or editor-embedded agent.

Instead, Noodlecup picks a narrow moat:

1. **Event-sourced sessions from birth** — every thread is an append-only event log in SQLite,
   enabling replay, fork, audit, and a clean path toward cross-host portability.
2. **Failure-routing loops** — when verification fails, the failure bounces back to the owning worker
   instance/branch; main stays green throughout.
3. **Local-first with enterprise seams** — `actorId` everywhere, ownership-as-data, `secretRef`
   indirection, Drizzle-as-seam. Solo developers pay zero enterprise ceremony; the architecture never
   paints into a corner that forces a rewrite later.

---

## Architecture

### High-level layout

```
apps/console          <- BB-style React + Vite chat console
apps/server           <- Fastify + WebSocket API, process lifecycle, auth login runner
apps/desktop          <- Thin Electron shell (WebContentsView browser)
apps/extension        <- Optional MV3 Chrome/Edge bridge (loopback JSON-RPC)
apps/web              <- Static landing page (mounted at /site/ by the server)
apps/cli              <- Loopback CLI (layout / pane / agent)
apps/mobile           <- Noodlecup — main mobile app (app.noodlecup.mobile), bundling ../console/dist
apps/noodlecup-mobile <- Noodlecup Lite (noodlecup-lite) — E2EE relay companion (app.noodlecup.companion)
apps/relay            <- Zero-knowledge WebSocket relay (Cloudflare Workers + Node adapters)
packages/domain       <- Shared TS/Zod types, HarnessBridge contract, normalized events
packages/db           <- Drizzle SQLite (WAL) schema, migrations, repositories
packages/bridges      <- Shared ACP client + Pi / Antigravity / OpenCode / mock bridges
packages/browser      <- Clean-room browser agent core (CDP, Playwright MCP)
packages/plugin-sdk   <- Plugin contract package (icon themes, marketplace)
packages/mobile-core  <- Shared companion-app core
packages/relay-protocol <- Pure E2EE relay wire protocol (Zod-strict frames)
```

### Runtime

- **Node ≥ 22** (verified on v26.14.0), TypeScript strict
- **pnpm workspaces** (v12.25.1), no Turborepo yet
- **Fastify** HTTP + **ws** WebSocket streaming with `afterSeq` replay
- **SQLite WAL** via `node:sqlite` (stdlib, no native build) + Drizzle schema as source of truth
- **React + Vite** console, Tailwind v4
- **Electron** desktop shell with native `WebContentsView`
- **Vitest** for testing

### Hard invariants

| Invariant | What it means |
|---|---|
| Zero SQL outside `packages/db` | All data access goes through Drizzle + repositories in `packages/db` |
| Zero hardcoded hex colors | Strict 3-tone OKLCH zinc (950/900/850 + soft white) |
| Zero fabricated usage metrics | Stats return `null` until bridges emit real usage |
| Zero AGPL code copied | Clean-room browser core and MV3 bridge |
| `actorId` on every durable entity | Enables attribution, audit, and future SSO/RBAC |
| `secretRef` indirection | Secrets live in OS keychain or AES-256-GCM encrypted file; DB stores only a reference |
| Dirty tree → 409 | Plain git checkout only; no risk of clobbering uncommitted edits |

---

## Packages & Workspaces

| Package | Purpose |
|---|---|
| `packages/domain` | Shared types, Zod schemas, `HarnessBridge` interface, config defaults |
| `packages/db` | Drizzle SQLite WAL schema, migrations, repositories (zero SQL elsewhere) |
| `packages/bridges` | Shared ACP JSON-RPC client + Pi RPC / Antigravity / OpenCode / mock bridges |
| `packages/browser` | Clean-room browser agent core (CDP, Playwright MCP, screencast) |
| `apps/server` | Fastify HTTP + WS API, process lifecycle, login runner, SecretStore |
| `apps/console` | React + Vite BB-style chat UI, Providers & Accounts manager |
| `apps/desktop` | Thin Electron shell, native WebContentsView browser host |
| `apps/extension` | Optional MV3 Chrome/Edge bridge (loopback, pairing token, kill-switch) |
| `apps/web` | Static Vite landing page, mounted at `/site/` |
| `apps/cli` | Loopback CLI (`layout` / `pane` / `agent`) talking to the running server over HTTP only |
| `apps/mobile` | **Noodlecup** — main mobile app (`app.noodlecup.mobile`), Capacitor Android shell bundling the pre-built `apps/console/dist` (direct LAN/Tailscale transport) |
| `apps/noodlecup-mobile` | **Noodlecup Lite** (`noodlecup-lite`) — E2EE relay companion app (`app.noodlecup.companion`) with a dedicated 4-tab UI over the zero-knowledge relay |
| `apps/relay` | Zero-knowledge WebSocket relay: room membership + opaque frame forwarding only; Cloudflare Workers (SQLite DO, hibernation) + Node `ws` adapters |
| `packages/plugin-sdk` | Plugin contract package consumed by the icon-theme registry and plugin marketplace |
| `packages/mobile-core` | Shared core for the companion mobile app |
| `packages/relay-protocol` | Pure E2EE relay wire protocol: Zod-strict v1 frames, `DEFAULT_RELAY_URL`, suite constants |

---

## Core Data Model (SQLite WAL + Drizzle)

| Table | Description |
|---|---|
| `projects` | Project root paths, actor ownership, created/updated timestamps |
| `profiles` | Independent harness instances (Pi / Antigravity / OpenCode). Stores `secretRef` only — never raw credentials |
| `threads` | Chat threads tied to a project + profile + model + effort + permission mode |
| `thread_events` | Append-only event stream (user_message, assistant_delta, tool_call, tool_result, permission_request, etc.) — enables replay, fork, audit |
| `tickets` (M0–M1) | Ledger rows for orchestration tasks |
| `ticket_steps` (M0–M1) | Append-only steps per ticket |
| `file_locks` (M0–M1) | Crash-durable file-level row locks, deleted on release |
| `handovers` (M0–M1) | Crash-durable pending handovers, prunable after resolution |

### Secret storage (`SecretStore`)

- **Primary:** OS keychain (`secret-tool` Linux, `security` macOS, DPAPI Windows)
- **Fallback:** Local AES-256-GCM encrypted vault file (`~/.noodlecup/secrets.enc`, mode `0600`) with per-host key file
- SQLite stores only `secretRef` — zero plaintext keys or secrets ever land in the database or logs

---

## Harness Integration

Noodlecup treats a **harness** as a type and a **profile** as an independent instance. Two profiles of the same harness run side by side with isolated credential homes — nothing is shared, nothing is "switched."

| Harness | Transport | Multi-login isolation | Quota discovery |
|---|---|---|---|
| **Pi** | `pi --mode rpc` (stdio JSON-RPC) | `--agent-dir` + `--session-dir` per profile | `pi --list-models`; quota: `null` |
| **Antigravity (`agy`)** | `agy acp --stdio --process-per-session` (ACP JSON-RPC) | `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` + `HOME=<credentialDir>/home` | `agy usage --json` |
| **OpenCode** | `opencode acp` (ACP JSON-RPC) | Isolated `XDG_*_HOME` + `--standalone` | `opencode models`; `opencode stats` |
| **Mock** | In-process | Test-only | `null` |

Both Antigravity and OpenCode speak ACP over stdio, so `packages/bridges/src/acp/` implements the ACP JSON-RPC framing once and is shared across both bridges. Pi gets a dedicated RPC adapter.

---

## v1.0 Console Features (Shipped)

| Feature | Description |
|---|---|
| Multi-harness isolated profiles | Pi, Antigravity, OpenCode side by side; SecretStore keychain + AES-256-GCM fallback; live discovery & quota view |
| 4-column frameless keyboard-first shell | Module Column, Module Nav (`Ctrl/Cmd+B`), Module Workspace, Module Sub Actions (`Ctrl/Cmd+J`); Arch/Omarchy window keys |
| Universal Sub Actions column | Contextual info + `+` switcher to open any module side-by-side; per-thread tabs (Info, Git Diff, Terminal, Browser, Parallel Chat) |
| Native WebContentsView browser | Persistent login partitions; Desktop / Mobile `390×844` / Fullscreen viewports; DevTools; domain allow/deny |
| Browser agent tools | Console logs, network errors, computed styles, offscreen scraping pool, event-driven screencast, Playwright MCP |
| Real interactive PTY terminal | xterm.js over POSIX PTY bridge; job control, ANSI output, resize, clickable links |
| Rich markdown + TTS | Mermaid wireframes (zoom/fullscreen), Recharts charts, KaTeX math, callouts, diffs, CSV/MD export, collapsible sections, floating Classic/Compact TTS |
| Notes, Vault, UI Guide | SQLite Notes; Obsidian-style local Markdown Vault (wiki-links/backlinks, archive/restore/delete); living in-app UI Guide |
| Local git flow & Open-in-App | Read-only branch/status/diff; plain checkout with dirty-tree `409` guard; editor/file-manager launchers |
| Optional MV3 extension | Loopback JSON-RPC bridge; pairing token; pause kill-switch; no credential export |
| 3-tone zinc design system | OKLCH CSS vars; Base UI Select; App vs. Workbench font scopes |

---

## Roadmap

| Stage | Status | Scope |
|---|---|---|
| **Console v1 & Desktop** | Shipped | Multi-harness profiles, event-sourced threads, 4-column Electron shell, WebContentsView, Playwright/CDP MCP, PTY terminal, Notes, Vault, UI Guide, TTS, rich markdown, optional MV3 extension |
| **Mobile v2 · E2EE Companion** | Shipped (held for reflection) | Zero-knowledge relay (`packages/relay-protocol` + `apps/relay`), host relay bridge + QR pairing (`MIGRATION_021_SQL`), companion app (`apps/noodlecup-mobile`) with Android Keystore identity, wireframes v2–v4, full Thread-module parity |
| **M0–M1 · Orchestration** | Next | Ticket-table ledger (`actorId` + ownership seams), 1st-order orchestrator agent, sequence plans, custom roles, switch file-level locks, 3-way merge handovers, quota/heartbeat monitor, forge PR driving, earned worktree promotion |
| **M3 · Org Phase** | Planned | Two+ users via BYO Supabase board (replicated ticket schema) + ephemeral socket channel (chat/voice/presence); shared-ID membership; atomic claim-on-pull; lease-based relay & takeover |
| **M4 · Ecosystem** | Deferred | Open/public org registry, delegable RBAC & audit, org credential vaults, SSO, Postgres engine swap, remote sandboxes, cross-host session teleport |

---

## Project State

- **Current milestone:** v1.0 console shipped; Mobile v2 E2EE companion shipped through `4a9cabe` (Mobile Connect transport strategy on hold — research review pending); implementation threads have shipped the console UI, bridges, server, desktop shell, browser agent, PTY terminal, Notes/Vault/UI Guide, and MV3 extension.
- **Next milestone:** M0–M1 orchestration engine (ticket ledger, switch locks, handover protocol, orchestrator loop).
- **Git:** 363 commits on `main` @ `4a9cabe`; two HELD unmerged branches (`mobile` for v3 Mobile Connect, and its feature branch).
- **Migrations:** append-only through `MIGRATION_021_SQL` (`relay_config`, `relay_devices`, `relay_pairing_tokens`); next unused number `022`.
- **Mobile v2 status:** E2EE relay Phases 0–4 + companion app shipped through full Thread-module parity (`32523d9..4a9cabe`); the **Mobile Connect transport strategy is on hold** for reflection — see [`notes/research/mobile-connect-relay-vs-tunnel-research.md`](../notes/research/mobile-connect-relay-vs-tunnel-research.md).
- **License hygiene:** Clean-room code; zero AGPL code copied from external tools.

---

## Design Philosophy

- **Mechanism replaces authority.** In the chaos zone (flat, hierarchy-free orgs), main is protected by branch protection + verification gate, not by an admin role.
- **Local-first, forge-agnostic.** Agents run locally; only code pushes to your forge. Works with any git remote (GitHub common).
- **BYO subscriptions.** Each profile brings its own login and keys; Noodlecup never resells model access.
- **Enterprise seams, solo speed.** `actorId`, ownership-as-data, `secretRef`, Drizzle-as-seam exist from day one but are invisible to the solo user.
- **Honest metrics and copy.** No fake claims; stats are `null` until real usage; roadmap honestly distinguishes Shipped from Planned/Deferred.
