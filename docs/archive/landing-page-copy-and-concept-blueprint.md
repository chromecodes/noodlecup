# Noodlecup Landing Page — Minimal ARPG Pitch & Waitlist Blueprint

**Status:** Approved for execution (`apps/web/` only)
**Sources:** `pitch/01-arpg-freeloader-pitch.md` (primary voice & pitch points), `pitch/02-full-product-pitch.md` (honest local-first anchor).

---

## 1. Goal

Trim the landing page back to a **sharp, minimal, high-impact pitch page** built directly from the founder's **ARPG / Freeloader / MMORPG** pitch points, and add a **waitlist email input** with a clean, swap-ready client seam so connecting a real database endpoint later takes one function change.

---

## 2. Scope

- **Allowed files:**
  - `docs/landing-page-copy-and-concept-blueprint.md` (this file)
  - `apps/web/index.html`
  - `apps/web/src/style.css`
  - `apps/web/src/main.ts`
- **Out of scope:**
  - No backend/DB routes yet (waitlist saves locally via a replaceable `submitWaitlistEmail()` seam).
  - No changes to `apps/console/**`, `apps/server/**`, `apps/desktop/**`, or `packages/**`.
  - Zero external CDN fonts/scripts/analytics, zero hardcoded hex colors (pure OKLCH zinc CSS vars).

---

## 3. Page Architecture (Minimal)

1. **Header (`topbar`):** Exact `icon128.png` logo, `Noodlecup / ARPG Workspace`, and compact `Join waitlist` anchor pill (`#waitlist`).
2. **Hero (`#waitlist`):**
   - Eyebrow: `ARPG · Not Action — Agentic`
   - Headline: `The Freeloader Agent Workspace.`
   - Copy: *"Working is already hard, and I am broke."* — Build your own AI agent characters, run multiple subscriptions in parallel across all your computers and phones, link up with your friends' machines, and **loot your friends' tokens** while your party grinds for you.
   - **Waitlist form** (`<form id="waitlist-form">`): accessible email `<input>` + `Join waitlist` `<button>`, inline validation, honest local-save confirmation (*"Saved in your browser for now — waitlist DB connects later."*), zero fake queue numbers or fake server claims.
3. **7-Point Grid (6 crisp cards + 1 MMORPG banner):**
   1. **Build your own agent character** — Own provider or API key, own system prompt, own skills, free contexts.
   2. **Let them work for you** — Autonomous characters connected to your remote devices and environments.
   3. **Multiple subscriptions, parallel** — Manage multiple plans side by side on your local machine or private servers.
   4. **Connect everywhere, use anywhere** — All your agents, computers, and mobiles acting as one connected workspace.
   5. **Friend-linked chaotic workspace** — Link with your friend's machine and build together with both agent squads.
   6. **Loot your friend's tokens** — Pool spare quota across friends when one subscription runs dry.
   - **MMORPG Band:** *It's an MMORPG — an MMO Agentic Role-Play Workspace.* Brief honest line: local-first today (only code leaves your machine), multiplayer party layer rolling out next.
4. **Footer:** Logo, `"Working is already hard, and I am broke."`, copyright year stamped by `src/main.ts`.

---

## 4. Waitlist DB Seam (`apps/web/src/main.ts`)

- Exported pure helper `normalizeWaitlistEmail(raw: string): string | null` (trim, lowercase, basic email check).
- Single async seam `submitWaitlistEmail(email: string): Promise<{ mode: "local"; email: string }>` that stores the email under `localStorage["noodlecup:waitlist"]` (deduplicated array) and safely degrades if storage is blocked.
- When the backend endpoint is ready, swap the body of `submitWaitlistEmail()` to `fetch("/api/waitlist", { method: "POST", body: JSON.stringify({ email }) })` without changing HTML/CSS or validation logic.
- Restores the last submitted email note on load if already joined in this browser.

---

## 5. Verification

- `pnpm --filter @noodlecup/web typecheck` exits 0
- `pnpm --filter @noodlecup/web build` exits 0
- Zero hardcoded hex colors in `apps/web/src/style.css`
- Start `pnpm --filter @noodlecup/web preview` and verify `http://localhost:4173/` serves `200 OK` HTML, CSS, and JS
