# Noodlecup — Freeloader Agent Workspace

**ARPG — WORKSPACE. Not an action game. It's agentic.**

You don't click buttons. You build agents, give them skills, set them loose, and let them work for you. While you do something else. Or nothing at all.

---

## Freeloader Agent workspace.

Working is already hard and i am broke. Noodlecup is the workspace where your agents do the grinding so you don't have to. Think of it like an ARPG party you run from your console — except the loot is shipped code, not digital swords.

---

## Build your own agent character with their own skill.

Every agent you spin up is a character. Give it skills. Point it at a harness — Pi, Antigravity (`agy`), OpenCode — and let it run in its own isolated profile with its own credentials and login. No sharing, no switching, no cross-talk. Each agent keeps its own keys in your OS keychain (or an AES-256-GCM encrypted file fallback). Zero plaintext secrets ever touch SQLite or logs.

---

## Let them work themself. For you.

Agents run under real isolation. They write code, run terminals, browse with native WebContentsView, and push only code to your git forge. Threads are append-only event logs in SQLite — replay, fork, audit. Your agents work. You review. Main stays green.

Connect to a remote device and use the environment. Your agents aren't locked to one machine. They can reach out, touch remote environments, and bring results back. Your computers, your rules.

---

## Build with your friend and his agents.

Noodlecup isn't a solo grind. Invite a friend. Bring their agents. Run side by side in the same 4-column keyboard-first shell — Module Column, Module Nav, Module Workspace, Sub Actions. Chat, share threads, watch each other's agents work. It's co-op for coding.

## Loot your friends tokens.

Okay, not really. But you *can* share a workspace, pool your harnesses, and manage multiple subscriptions in one place. Noodlecup doesn't resell model access — it doesn't sit between you and your providers. Every profile brings its own login and keys. You manage your subscriptions; Noodlecup just lets you run them together, isolated, without the subscription shuffle.

## Its a best way to manage multiple subscriptions.

One shell. Pi, Antigravity, OpenCode — all at once. Each profile isolated, each with its own credentials, each with its own plan. No per-seat tax. No Noodlecup cloud. No telemetry. Your agents, your keys, your forge.

---

## Use all your agents and all your computers together.

Run every agent you own across every computer you have. Same workspace. Same event-sourced threads. When you're ready for a team, the same ticket schema replicates to a Supabase database your org creates itself, with an ephemeral socket channel for chat, voice, and presence. Noodlecup owns no git server and no org server.

---

## What's inside the workspace

| Feature | What it does |
|---|---|
| Agent characters | Build agents with skills, point at Pi / Antigravity / OpenCode |
| Isolated profiles | Each agent owns its credential home and login |
| SecretStore | OS keychain → AES-256-GCM encrypted-file fallback; zero plaintext in DB |
| 4-column frameless shell | Module Column / Nav / Workspace / Sub Actions; keyboard-first |
| Native browser | WebContentsView with persistent logins, Desktop/Mobile/Fullscreen viewports |
| Real PTY terminal | xterm.js over POSIX PTY; job control, ANSI output, clickable links |
| Event-sourced threads | Append-only SQLite logs — replay, fork, audit |
| Local git safety | Plain checkout only; dirty tree → `409` |
| Optional MV3 extension | Loopback JSON-RPC bridge; pairing token; pause kill-switch |

---

## Roadmap (honest about what's real)

| Stage | Status | Scope |
|---|---|---|
| Console v1 & Desktop | Shipped | Multi-harness profiles, event-sourced threads, Electron shell, WebContentsView, PTY terminal, Notes, Vault, UI Guide |
| M0–M1 · Orchestration | Next | Ticket ledger, orchestrator agent, switch locks, 3-way handovers, PR driving |
| M3 · Org Phase | Planned | BYO Supabase board + socket channel for multi-operator teams |
| M4 · Ecosystem | Deferred | Open org registry, RBAC, SSO, Postgres swap, remote sandboxes |

---

**Built to stay out of your way.**

One shell for every coding harness. Your files, your keys, your forge. Your agents work for you. Never break main.

**Footer:** Noodlecup — Freeloader Agent workspace. Local-first · Forge-agnostic · Yours. © 2026.
