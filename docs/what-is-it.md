# What Is Noodlecup?

Noodlecup is a **local-first agentic orchestration console**. In plain language: it's an app you run on your own computer that lets you manage multiple AI coding agents at once, keep them organized, and make sure they never break your main code branch.

It's **not** an IDE (like VS Code or Cursor). It's not a code editor. It's a **command center** for AI agents.

---

## The core idea, in one sentence

You give Noodlecup a task, it assigns that task to one or more AI coding agents running in isolated instances, watches them work, and only lets code reach your main branch after it's been verified — all while everything stays on your machine.

---

## The three things to remember

**1. It's local-first.** Your threads, notes, logs, keys, and agent history all live on your computer. Only your actual code is pushed to your git forge (GitHub, GitLab, etc.). Noodlecup doesn't have a cloud, doesn't phone home, and doesn't store your data.

**2. It's not an IDE.** You don't write code in Noodlecup. You use it to orchestrate the AI agents that write code. You still use your own editor (VS Code, Zed, etc.) when you want to.

**3. It never breaks main.** Every change an agent makes must pass verification (tests, build, CI) before it can merge into your main branch. If something fails, it goes back to the agent that owns it — main stays green.

---

## How it works (the simple version)

1. **You connect your agents.** Noodlecup works with Pi, Antigravity (`agy`), and OpenCode. Each one runs as a separate "profile" — its own login, its own credentials, its own plan. You can run two Antigravity accounts on different plans side by side, for example.

2. **You give it a task.** Noodlecup creates a ticket for the task and builds a plan: which agent does what, in what order.

3. **Agents work in isolation.** Each agent works in its own workspace so they can't step on each other. If two agents need to touch the same file, Noodlecup locks it and hands changes off one at a time.

4. **Everything is logged.** Every action every agent takes is recorded in an append-only log. You can replay what happened, fork from any point, and audit every step.

5. **Code only reaches main when verified.** An agent's change must pass tests and checks before it can merge. Main is protected by mechanism, not by a person saying "it looks fine."

---

## If you're working alone

Noodlecup is built for solo developers first. You get all of the above with zero enterprise ceremony. Your keys live in your OS keychain (or an encrypted local file as a fallback). No one else is involved.

---

## If you're working with a team

When you're ready, the same system works for multiple people. Each person connects to a shared Supabase database your team creates itself. You see each other's work in real time through a live socket channel (chat, voice, presence). Noodlecup doesn't run any servers for you — your team owns the database and the connection.

---

## What's inside (shipped today)

- **Multi-harness profiles** — Pi, Antigravity, OpenCode, each isolated
- **4-column keyboard-first desktop shell** — built for tiling window managers
- **Native browser** — real Chromium views with persistent logins
- **Real terminal** — xterm.js PTY with job control
- **Rich responses + voice** — markdown rendering, charts, math, text-to-speech
- **Notes & Vault** — local notes and an Obsidian-style markdown vault
- **Local git tools** — branch inspection, safe checkout, open-in-editor
- **Optional browser extension** — MV3 Chrome/Edge bridge for controlling your own tabs

---

## What's coming next

- **Orchestration engine** — a 1st-order orchestrator agent that plans and dispatches work across multiple agents
- **Team mode** — multiple people connecting via a shared Supabase board
- **Enterprise features** (much later) — SSO, RBAC, Postgres, remote sandboxes — only if there's real demand

---

## The short version

Noodlecup is the place where your AI coding agents live and work. You point it at your project, connect your agent accounts, and let it orchestrate the work — safely, locally, and without ever breaking your main branch.
