# Phase T2 — Frontend UI Feedback Loop & Code Review Blueprint

**Status:** Implemented & verified — P1 complete (`browser_preview_verify`, `browser_a11y_audit`, Element Picker IPC + `#10366`/`#29664`/`#23139` guards, inline Diff Annotator, Multi-Model Review Gate)
**Sources:** `notes/research/tool_and_mcp.md`, `notes/research/pre-electron-browser-architecture.md`, T3 Code issues `#10366` / `#29664` / `#23139`.

---

## 1. Goal

Turn Noodlecup's already-shipped native `WebContentsView` + CDP forensics + `GitDiffTab` into **one-click feedback loops** so developers stop describing UI bugs and diff comments in prose:

1. **Element Picker → Inline Composer Chip** (cropped PNG + outer HTML + **React `file:line` source pointer** + computed CSS + recent console/network errors + URL/viewport).
2. **`preview_verify` 1-call MCP tool** (reload + Desktop Dark/Light + Mobile `390×844` + error summary).
3. **Region Annotations / Comment Pins** on preview pages.
4. **Inline Diff Line Annotator** in `GitDiffTab.tsx` (Orca style — comment on any diff line → send directly to the owning thread composer).
5. **Multi-Model Review Gate** (`ReviewDock` style — dispatch active working-tree diff to a second profile/model for structured findings).

---

## 2. Avoiding T3 Code's 3 Verified Bugs (Hard Design Requirements)

| T3 Bug | Root Cause | Noodlecup Requirement |
|---|---|---|
| **`#10366`** | 5s screenshot timeout drops the whole chip | **Partial-safe capture:** ALWAYS emit the DOM + CSS + React source + console/network chip *even if* screenshot capture fails or times out (mark `screenshot: null` honestly + retry button). |
| **`#29664`** | Clicking "Attach" dismisses underlying page dialogs | **Isolated overlay layer:** picker/annotation UI renders in an isolated non-destructive layer with `stopPropagation` + `preventDefault` on overlay controls; restore page pointer events cleanly on close/Escape. |
| **`#23139`** | Hidden/minimized tabs stall frame capture | **Visibility guard:** inspect window/view visibility before screenshot capture; when occluded/hidden, skip frame capture cleanly and return DOM/CSS/error bundle instead of hanging. |

---

## 3. Exact Deliverables

### 3.1 Element Picker & React Source Grabber (`apps/desktop/`, `packages/browser/`, `apps/console/`)
- Pure helper `apps/console/src/lib/uiContextChip.ts` (+ unit tests): formats a picked element bundle into (a) compact inline composer chip metadata and (b) token-lean structured prompt text (selector, trimmed outer HTML ≤ 2 KB, `reactSource: { component, file, line, column } | null`, key computed styles — `display`, `position`, `flex*`, `grid*`, `width`/`height`, `padding`/`margin`, `overflow`, `z-index`, `color`/`background`, `font*`, last ≤ 5 console/network errors, URL, viewport).
- Picker script injected safely into `WebContentsView` (zero persistent mutations to target app; removed immediately on click/Escape):
  - Hover highlight box showing tag + dimensions + component name when available.
  - Best-effort **React fiber lookup** (`__reactFiber$` / `__reactInternalInstance$` → `_debugSource` / `_debugOwner` name — graceful `null` on production/non-React apps, zero errors!).
  - On click: captures element bounding rect, triggers cropped screenshot via `BrowserHost` (with visibility guard + safe timeout), persists image through Track A's `POST /api/threads/:id/attachments`, and inserts an inline **UI Element chip** right into the active `Composer`.
- **Region Annotations:** drag-select a rectangle inside preview, attach a short comment, emit the same chip bundle with `kind: "region"`.

### 3.2 `preview_verify` 1-Call MCP Bundle (`packages/browser/src/`)
- Add tool **`browser_preview_verify`** to `packages/browser/src/mcp-server.ts` (registered automatically via T1's Gateway!):
  - Inputs: `{ url?, reload?: boolean, viewports?: ("desktop"|"mobile")[], themes?: ("dark"|"light")[], waitMs? }`.
  - Runs in **one round-trip**: optional reload → captures requested viewport/theme screenshots (`390×844` mobile / `1440×900` desktop, using `emulateMedia` for color scheme) → collects console errors, network errors (≥400), and horizontal overflow check (`scrollWidth > innerWidth`) → returns compact structured report + saved screenshot paths!
- Update `packages/browser/skills/noodlecup-browser/SKILL.md` with 1 crisp trigger line: *"After editing frontend UI, call `browser_preview_verify` before finishing."*

### 3.3 Inline Diff Line Annotator (`apps/console/src/components/panel/GitDiffTab.tsx`)
- Pure helper `apps/console/src/lib/diffAnnotations.ts` (+ unit tests): stores draft line comments (`{ path, line, side: "old"|"new", text }`) and formats them into one clean review prompt block.
- Hovering any hunk line in `GitDiffTab` shows a subtle `+` comment trigger; clicking opens an inline comment box (zero modal spam!).
- Quiet **"Send N comments to chat"** bar inserts all batched diff annotations cleanly into the active thread composer and clears drafts on send.

### 3.4 Multi-Model Review Gate (`apps/console/` + optional `delegate_task` link)
- Add a **"Review Diff"** button in `GitDiffTab` allowing the user to pick a *different* profile/model (via `ui/select.tsx` — zero native `<select>`) to run a read-only structured review of the current working-tree diff (reusing `delegate_task` or opening a Parallel Chat tab seeded with the diff).
- Strictly read-only reviewer prompt: findings with severity, file, line, and fix hint — never auto-applies edits!

### 3.5 Accessibility & Responsive Quick Audit Tool (`packages/browser/src/`)
- Add **`browser_a11y_audit`** (lightweight in-page DOM checks, zero heavy external deps): missing alt text, unlabeled buttons/inputs, duplicate IDs, missing `<title>`/`lang`, horizontal overflow at current viewport, tiny tap targets (`< 24px`).

---

## 4. Verification Criteria

- [ ] Element Picker chip renders cleanly even when screenshot capture is mocked to fail/timeout (`#10366` test) and when tab is hidden (`#23139` test).
- [ ] Overlay event isolation test verifies clicking Attach does not leak click to underlying page (`#29664` test).
- [ ] `uiContextChip.test.ts` and `diffAnnotations.test.ts` pass 100%; HTML truncation and React `file:line` optionality verified.
- [ ] `browser_preview_verify` returns structured overflow + console + network + screenshot report in 1 MCP call (tested with fake driver / local test HTML page).
- [ ] `browser_a11y_audit` catches unlabeled button, missing alt, and horizontal overflow on fixture HTML.
- [ ] Strict 3-tone OKLCH zinc, zero hex, zero native `<select>`, `pnpm -r build && pnpm -r typecheck && pnpm test` green.
