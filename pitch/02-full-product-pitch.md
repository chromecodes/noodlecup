# Noodlecup — Product Pitch (Concept & Architecture Edition)

> **The Local-First Agentic Orchestration Console — Built on Enterprise Seams, Ready for Multiplayer.**
>
> *Sources: `concepts/decision-brief.md`, `concepts/enterprise-posture.md`, `concepts/org-abstraction-layer.md`, `concepts/distribution-plan.md`, `concepts/multi-agent-orchestration.md`, `docs/agent-history/handover-and-architecture.md`, `docs/global-ui-landing-and-notes-ux-blueprint.md`.*

---

## The Hook

AI coding tools today come in two broken shapes:
1. **Commodity worktree launchers** that spin up multiple agents in parallel and leave you to manually babysit logins, conflicts, broken builds, and blown subscriptions.
2. **Closed cloud platforms** that force your prompts, logs, keys, and workflows onto someone else's server — locking you into one provider, one subscription, and one vendor's bill.

**Noodlecup takes a different path.** It is a **self-hosted, local-first agentic orchestration console** — *not an IDE, not an editor*. It connects multiple coding-agent harnesses as isolated, independently authenticated profiles under one calm, keyboard-first shell, protects `main` mechanically, keeps all operational data on your machine, and scales from a **solo developer (N = 1)** to a **multi-operator team** using a database and socket channel the org owns itself.

---

## What Noodlecup Solves

- **Multi-harness & multi-subscription sprawl:** Run **Pi**, **Antigravity (`agy`)**, and **OpenCode** side by side — each profile is an **independent instance** with its own credential home, login/API key, plan, and default model. Multiple accounts on the same harness coexist naturally, multiplying usable quota instead of forcing constant re-logins.
- **Uncontrolled agent concurrency:** As agents scale on one repo, collisions and broken `main` branches kill velocity. Noodlecup designs concurrency around **file-level row locks (the switch plan)**, **3-way merge handovers**, **heartbeat leases**, and **dual-signal verification** — never silently overwriting work or letting unverified code land.
- **Lost session state & blind debugging:** Every thread is an **append-only event log from birth** in SQLite. Replay, fork from any sequence point, inspect complete tool activity loops, and audit every action — laying the exact foundation needed for cross-host freeze, move, and resume.
- **Cloud lock-in & data exposure:** **Only code is pushed to your forge.** Ticket ledgers, monitor logs, event logs, sequence logs, tool-usage traces, notes, and credentials stay local (or inside your own org database). Noodlecup owns **no git server** and **no org server**.

---

## Product Architecture — One Design, Solo to Org

### 1. The Core Philosophy: *Never Break Main*
- **Your forge enforces; Noodlecup orchestrates.** `main` is protected by forge branch protection and PR-only merges. Noodlecup drives the PR lifecycle (`open → verify → ready-to-merge`).
- **Mechanical verification (two signals):** a change is only "verified" when Noodlecup's local test agent passes **and** forge CI passes — degrading honestly to "Noodlecup-verified" when a repo has no CI. Neither an agent nor a human can fake it by fiat.
- **Failure-routing loops:** failed tests, CI checks, or reviews append back to the ticket and bounce directly to the owning worker — with a retry cap before escalating to a human.

### 2. The Orchestration Model *(Concept Design — M0–M1)*
- **1st-order orchestrator + ledger tickets:** A user gives a task to an orchestrator agent, which writes a **ticket row** (a task management system for agents, not just a log), builds a **sequence plan** (`bug-catcher → plan → worker → tester → save → close`), and dispatches specialized roles. The orchestrator holds **no private state** — it can resume cleanly from the ticket.
- **Switch plan (file-level row locks):** Reading is free; editing locks a file by path. No agent holds two locks at once, eliminating circular-wait deadlocks.
- **3-way merge handover:** When a file is contended, the edit travels as a temp copy to the orchestrator, which applies it via a **3-way merge** (against the reader's snapshot); the tester validates, and genuine conflicts surface to a human — never force-merged.
- **Heartbeat leases & takeover:** Locks and claims carry heartbeats (`monitor interval × 2` missed beats → force-release + flag for review, **never silent reassign**). Handover and human takeover are one unified mechanism.
- **Earned worktree promotion:** Shared workspace is the default — not one branch per ticket. A ticket escalates to its own branch + worktree only when observed handovers or file-sets cross a threshold. Doc and research tickets never create a branch.

### 3. Enterprise Seams, Zero Solo Friction
Noodlecup ships the solo experience first, while keeping four cheap architectural seams wired from day one so scaling never forces a rewrite:

| Seam | Today (Solo / Local) | Future (Teams / Enterprise) |
|---|---|---|
| **`actorId` attribution** | Local user / agent-on-behalf | SSO subject (SAML/OIDC) & cross-org audit |
| **Ownership as data** | Thread / branch / profile / worktree records | RBAC, delegation & review routing |
| **Event log as audit** | Append-only SQLite thread event table | Immutable compliance & cross-operator queries |
| **`secretRef` indirection** | OS keychain → AES-256-GCM encrypted file | Org-level credential vault |
| **Drizzle data seam** | SQLite (`node:sqlite`, zero SQL outside `packages/db`) | Swap to Postgres without rewriting domain code |

### 4. The Multi-User Org Layer — *Local Is N = 1* *(M3 Roadmap)*
- **Layer 1 — Git Forge (Substrate):** Repos, branches, PRs, CI, branch protection. Direct git/forge workflows stay completely unblocked.
- **Layer 2 — BYO Supabase Board (Durable Plane):** The exact same ticket schema replicated to a Supabase database the org creates itself. **Board write is the durability boundary** — decisions only count once written.
- **Layer 3 — Ephemeral Socket Channel (Live Plane):** Real-time chat, voice, and presence. Reconnects freely with zero dual-write reconciliation. Membership is simply being connected with the shared board ID (open/public registries and real identity trust roots are cleanly deferred to Enterprise M4).

---

## What Is Shipped Today (Verified in Repo)

Noodlecup isn't a slide deck — it's a running **9-workspace pnpm monorepo** (`packages/{domain,db,bridges,browser}`, `apps/{server,console,desktop,extension,web}`) with **62 test files and 708 passing tests** (at the pre-Dispatch-A/B baseline):

- **Multi-harness isolated profiles:** Pi (RPC), Antigravity `agy` (ACP), and OpenCode (ACP) with separate credential homes, `SecretStore` (keychain → AES-256-GCM fallback), live discovery, quota readouts, and a 4-tier model selector.
- **Frameless 4-column keyboard-first Electron desktop shell:** No OS menu bar, no native frame, pixel-aligned `40px` draggable top bars across:
  1. **Module Column** (`48px` fixed)
  2. **Module Nav Column** (`Ctrl/Cmd+B`, `180–420px` per module)
  3. **Module Workspace Column** (flex)
  4. **Module Sub Actions Column** (`Ctrl/Cmd+J`, `280–760px` per module, universal `+` module switcher)
  - Built for tiling window managers (`Ctrl+Shift+M` minimize, `F11` maximize, `Ctrl+Shift+Q` close — working even inside embedded browser views).
- **Native `WebContentsView` browser + viewports:** Real Chromium views on the same engine with persistent login partitions (LRU cap 6), Desktop / Mobile (`390×844`) / Fullscreen (`Escape`) viewports, DevTools, domain allow/deny policy, and occlusion handling.
- **Browser agent core & optional MV3 extension:** Clean-room `@noodlecup/browser` with loopback ephemeral CDP, event-driven `Page.startScreencast`, offscreen scraping pool, saved recipes, MCP inspection tools (console logs, network errors, computed styles, permission-gated Playwright), plus an opt-in Chrome/Edge MV3 bridge with single-use CSPRNG pairing tokens and zero cookie RPCs.
- **Real interactive PTY terminal:** Full-bleed `xterm.js` over a single-process POSIX PTY bridge (`pty-bridge.py`) with resize bounds, ANSI output, job control, clickable links, and per-socket teardown.
- **Rich response rendering & voice:** Mermaid wireframes (zoom/fullscreen/direction swap), Recharts charts, KaTeX math, GitHub callouts, code & diff blocks with Wrap/Copy, CSV/MD table export, collapsible H2/H3 sections, loop analysis, and a floating Classic/Compact TTS player.
- **Knowledge & workspace modules:** SQLite-backed **Notes**, allowlisted local Markdown **Vault** (realpath/symlink protected, wiki-links/backlinks, Preview/Split/Edit, safe archive/restore/delete), living **UI Guide**, and consolidated **Settings** (including App vs. Workbench font management).
- **Local git safety & honest telemetry:** Plain-only branch checkout (`409` on dirty tree), bounded working-tree diffs, Open-in-App launchers, and **strictly honest stats** (`null` until bridges emit real usage; estimates prefixed `~`).
- **3-tone OKLCH zinc design system:** `950 / 900 / 850` + soft white ink, dark/light themes, Base UI `Select`, zero hardcoded hex, zero native `<select>`.

---

## Competitive Positioning

| Dimension | Typical Worktree Launchers | Closed Cloud Agent SaaS | **Noodlecup** |
|---|---|---|---|
| **Multi-harness / multi-account** | Often 1 tool or 1 login | Vendor-locked | Isolated per-profile homes across Pi, Antigravity, OpenCode |
| **Concurrency safety** | Manual branch babysitting | Proprietary sandbox only | Switch file locks + 3-way merge handovers + earned worktrees *(M0–M1)* |
| **Session durability** | Ephemeral chat tabs | Stored on vendor cloud | Local append-only event log + replay/fork *(portable later)* |
| **Data & key ownership** | Mixed | Vendor-hosted | Only code leaves the machine; `SecretStore` + BYO Supabase orgs |
| **Built-in execution tools** | External browser/terminal | Remote-only | Native `WebContentsView`, Playwright/CDP MCP, real PTY, Notes & Vault |
| **Team scaling path** | Single-player only | Paid enterprise upsell | Local = N = 1 on the exact same seams as multi-user orgs |

---

## Roadmap & Milestones

| Stage | Status | Deliverable |
|---|---|---|
| **v1 Console & Electron Shell** | **Shipped** | Multi-harness profiles, event-sourced threads, 4-column frameless desktop shell, native `WebContentsView` + viewports, browser MCP + MV3 extension, PTY terminal, Notes, Vault, UI Guide, TTS, rich markdown, `apps/web` landing page. |
| **v3 Mobile Connect** | **Held (unmerged branch)** | Device pairing/auth, Web Push/VAPID, single-port static serving + discovery, PWA shell (kept separate on `mobile` / `e4d1c47`). |
| **M0–M1 · Orchestration Core** | **Next** | Ticket-table ledger (`actorId`/ownership seams), 1st-order orchestrator agent, sequence plans, custom roles, switch file-level locks, 3-way merge handover, quota/heartbeat monitor, forge PR driving, earned worktree promotion. |
| **M2 · Local Stable** | **Gate to Org Phase** | Solo product hardened end-to-end — triggers the multi-user org phase. |
| **M3 · Org Phase (N > 1)** | **Planned** | BYO Supabase board + ephemeral socket channel (chat, voice, presence), generated shared-ID membership, atomic claim-on-pull, lease-based relay & takeover. |
| **M4 · Ecosystem & Enterprise** | **Deferred (demand-triggered)** | Public org membership registry, delegable RBAC & audit policies, SSO, org credential vaults, Postgres engine swap, remote sandboxes, cross-host session teleport. |

---

## Closing

Noodlecup isn't trying to replace your editor, host your git repos, or rent you a new AI cloud. It is the **calm, local-first orchestration layer** that lets one developer — or a whole org — run every agent, every account, and every machine together with real safety invariants, real native tools, and **zero vendor lock-in**.
