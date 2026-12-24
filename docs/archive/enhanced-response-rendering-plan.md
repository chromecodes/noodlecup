# Enhanced Response Rendering & Message Actions Plan

> **Status:** Plan locked in (decisions 1–4 approved + Copy, TTS Speaker, Chat Fork, Loop Analysis added) — **ready for blueprint execution**, no code started yet.
> **Prerequisite:** Wait for @thread:thr_hsysg2gvua (`useSmoothStream` in `Timeline.tsx`) to merge cleanly before modifying `Timeline.tsx`.
> **Design rules:** Strict 3-tone zinc theme (`950` workspace / `900` chrome / `850` borders), zero hardcoded hex colors, cohesive modular components (`src/components/markdown/`), lazy-loaded heavy renderers, honest metrics (never fabricate numbers).

---

## Locked-In Decisions
1. **Scope:** Full **Phases 1 + 2 + 3 + 4** (`mermaid` + `recharts` + `KaTeX` math, all lazy-loaded).
2. **Copy icons everywhere:** Assistant message, user message, code blocks, tables (CSV / MD), diagrams (SVG / source), charts (data / source).
3. **Text-to-Speech (`Speaker` icon):** Browser Web Speech Synthesis (`window.speechSynthesis`), markdown-stripped natural reading, Play / Stop toggle.
4. **Fork chat (`GitFork` icon):** Server-backed `POST /api/threads/:id/fork` branching a new thread from any assistant turn (`upToSeq`).
5. **Per-loop Analysis (`Activity` / `BarChart2` icon):** Pure client-side analyzer computing honest breakdown of steps, tools, errors, files touched, duration (when timestamps exist), and `~` estimated tokens for that exact loop.
6. **Agent formatting hint:** Optional opt-in setting injecting a brief snippet telling agents they may emit ```` ```mermaid ````, ```` ```chart ````, and `[!NOTE]` callouts when helpful.

---

## 1. Reusable Architecture (Use Anywhere)

Every piece is designed as a **standalone, prop-driven, reusable building block** — zero coupling to `Timeline.tsx`, `useWorkspace`, or `api.*`. Any view (Chat, Home, Dashboard, Usage, Git, Mobile PWA, or a future `@noodlecup/ui` package) can import and use any component directly:

- **Pure headless logic (`src/lib/`):** `parseCallout`, `chartSchema`, `speechText`, `loopAnalysis`, `smoothStream` — zero React, zero DOM, zero API imports; 100% unit-testable and portable anywhere.
- **Standalone presentational components (`src/components/markdown/`):** take plain data + optional callbacks (`onCopy?`, `onSpeak?`, `onFork?`, `onAnalyze?`) — **no direct `api.*` or store imports** inside any markdown/action/analysis component!
- **Single barrel export (`src/components/markdown/index.ts`):**
  ```ts
  export { MarkdownRenderer } from "./MarkdownRenderer.js";
  export { RichCodeBlock } from "./RichCodeBlock.js";
  export { CalloutBlock } from "./CalloutBlock.js";
  export { RichTable } from "./RichTable.js";
  export { MermaidBlock } from "./MermaidBlock.js";
  export { ChartBlock } from "./ChartBlock.js";
  export { MathBlock } from "./MathBlock.js";
  export { BlockErrorBoundary } from "./BlockErrorBoundary.js";
  ```
- **Theme-portable:** uses only CSS custom properties (`--canvas`, `--surface-recessed`, `--border-hairline`, `--foreground`, `--primary`, `--success`, `--warning`, `--destructive`) — zero hardcoded hex colors, works in dark/light mode and any host app.
- **Easy future extraction:** zero circular deps so `markdown/` + pure `lib/` helpers can lift straight into a shared workspace package (e.g. `packages/rich-ui`) with zero rewrites.

```text
apps/console/src/
├── components/
│   ├── markdown/
│   │   ├── MarkdownRenderer.tsx   # Entry component wiring plugins + custom renderers
│   │   ├── RichCodeBlock.tsx      # Header bar (lang, wrap, copy) + diff line tints
│   │   ├── CalloutBlock.tsx       # NOTE / TIP / IMPORTANT / WARNING / CAUTION + copy
│   │   ├── RichTable.tsx          # Scroll wrapper + sticky header + Copy CSV / MD
│   │   ├── MermaidBlock.tsx       # Lazy Mermaid SVG + Preview/Source + Copy + Zoom
│   │   ├── ChartBlock.tsx         # Lazy Recharts (bar/line/area/pie) + Data/Source + Copy
│   │   ├── MathBlock.tsx          # Lazy KaTeX inline/block styling + copy LaTeX
│   │   ├── BlockErrorBoundary.tsx # Isolates parse/render failures per block
│   │   ├── parseCallout.ts        # Pure alert-syntax parser (+ unit tests)
│   │   └── chartSchema.ts         # Pure Zod schema for ```chart JSON (+ unit tests)
│   ├── MessageActionBar.tsx       # Hover bar: Copy · Speak (TTS) · Fork · Analyze Loop
│   └── LoopAnalysisDialog.tsx     # Detailed breakdown dialog for one specific loop
├── lib/
│   ├── speechText.ts              # Pure markdown-to-plain-speech stripper (+ tests)
│   └── loopAnalysis.ts            # Pure per-loop metrics/files/errors analyzer (+ tests)
└── state/
    └── useSpeechSynthesis.ts      # Web Speech Synthesis hook (play/stop/activeKey)
```

### Backend Addition (for Chat Fork)
- `packages/domain/src/schemas.ts`: `ForkThreadSchema` (`{ upToSeq: number (int >= 1), title?: string }`).
- `packages/db/src/repositories.ts`: `ThreadsRepository.fork(sourceThreadId, upToSeq, title?)` — single atomic SQLite transaction creating a new thread copying `projectId`, `profileId`, `model`, `effort`, `branchName`, `permissionMode` and cloning every `thread_events` row with `seq <= upToSeq` (resetting `harnessSessionId = null` so the forked thread starts with a clean independent native session, seeding handoff if needed!).
- `apps/server/src/app.ts`: `POST /api/threads/:id/fork` → `201 ThreadRecord` (404 if source missing, 400 on invalid `upToSeq`).
- `apps/console/src/api.ts`: `forkThread(threadId, upToSeq, title?)`.

### Streaming Safety Rule
- Prose, headings, lists, inline code, links, and code blocks render **live** during smooth letter-by-letter streaming.
- Heavy visual blocks (**`mermaid`**, **`chart`**, block **`math`**) **defer parsing** while `streaming === true` and the closing fence isn't complete yet — showing a calm shimmering placeholder (`Drawing diagram…` / `Preparing chart…`).
- Every visual block is wrapped in `<BlockErrorBoundary>` so one malformed snippet never breaks the chat timeline.

---

## 2. Phase 1 — Structure, Typography, Callouts, Code, Tables & Copy Icons (0 New Deps)
1. **Upgraded `.md-body` (`apps/console/src/index.css`):** `h1–h4` hierarchy, `hr` dividers, inline `code` & `<kbd>` pills, GFM task-list checkboxes, external links (`target="_blank" rel="noopener noreferrer"`), balanced list spacing.
2. **`<RichCodeBlock>`:** language badge, **Wrap** toggle, **Copy** icon button (flips to `Check` + `Copied`), diff tinting (`+`, `-`, `@@`) via OKLCH `color-mix`.
3. **`<CalloutBlock>`:** `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]` with Lucide icons + **Copy** icon on hover.
4. **`<RichTable>`:** horizontal scroll wrapper, zinc-850 borders, sticky header row, hover highlight, **Copy CSV** & **Copy Markdown** icon buttons.
5. **User Message Copy:** subtle hover `Copy` icon beside user bubbles.

---

## 3. Phase 2 — Mermaid Diagrams (` ```mermaid `, Lazy-Loaded)
- Dynamic `import("mermaid")` only when a message contains a `mermaid` block.
- Theme-synced (`theme: "base"`) to active dark/light zinc palette; re-renders on theme switch.
- Header: `"Diagram"` · **`Preview` | `Source`** toggle · **Expand** modal · **Copy SVG** & **Copy Source** icons.
- Graceful fallback to highlighted source on syntax error.

---

## 4. Phase 3 — Data Charts (` ```chart `, Lazy-Loaded)
- Dynamic `import("recharts")` only when a message contains a `chart` block.
- Strict Zod validation (`chartSchema.ts`): `type: "bar" | "line" | "area" | "pie"`, `title?`, `xKey?`, `series[]`, `data[]`.
- View tabs: **`Chart` | `Data` | `Source`** + **Copy CSV / JSON** icon.
- Invalid or partial JSON falls back cleanly to raw code block with muted `"Invalid chart spec"` hint.

---

## 5. Phase 4 — KaTeX Math, TTS Speaker, Chat Fork & Loop Analysis

### 5.1 Math (`remark-math` + `rehype-katex`, Lazy-Loaded)
- Crisp inline `$x^2$` and display `$$...$$` formulas with zinc-matched foreground color and hover **Copy LaTeX** button.

### 5.2 Message Action Bar (`<MessageActionBar>`)
Quiet icon-only row directly below each completed assistant message (visible on hover, always visible while TTS is speaking this message):
1. **Copy** (`Copy` → `Check`) — copies raw markdown text.
2. **Read aloud / Stop** (`Volume2` / `Square`) — browser Web Speech Synthesis via `useSpeechSynthesis`:
   - `speechText.ts` strips fenced code blocks (replaces with `"code block omitted"`), markdown symbols, URLs, and alert tags so speech sounds natural.
   - Only one message speaks at a time (starting another stops the previous).
   - Clean disabled state with tooltip if browser lacks `window.speechSynthesis`.
3. **Fork from here** (`GitFork`) — calls `POST /api/threads/:id/fork` with this message's `upToSeq`, appends the new thread to sidebar, and switches directly into it (preserving the branch up to that exact turn without modifying the original thread!).
4. **Analyze loop** (`BarChart3` / `Activity`) — opens `<LoopAnalysisDialog>` for the process loop + assistant turn directly associated with this message (also reachable from a subtle hover icon on `<ProcessLoopBlock>`).

### 5.3 Per-Loop Analysis (`<LoopAnalysisDialog>` + `lib/loopAnalysis.ts`)
Zero fabricated metrics — computed purely from that loop's persisted `thread_events`:
- **Summary Strip:**
  - Total steps · Tool calls · Errors · Elapsed duration (shown only if timestamps exist, else `—`) · Estimated tokens (`~` prefix, `~4 chars/token`)
- **Step Breakdown Bar:** clean horizontal OKLCH bar showing proportion of `Reads`, `Lists`, `Searches`, `Commands`, `Edits`, `Thoughts`, `Approvals`.
- **Token Composition (`~` estimated):** `Thinking` vs `Tool inputs` vs `Tool outputs` vs `Assistant reply`.
- **Files Touched:** deduplicated list of basenames/paths from read & edit steps (tagged `read` / `edited` / `failed`).
- **Errors List:** every failed step with its exact tool name/target and truncated error output.
- **Quick Action:** **`Copy Analysis (MD)`** button + optional **`Ask AI to critique this loop`** button (inserts a compact analysis prompt into the composer so the user can review bottlenecks with any model).

### 5.4 Optional Agent Formatting Hint
- Opt-in toggle (default off) in composer/settings appending a concise formatting guideline telling the agent it may use ```` ```mermaid ````, ```` ```chart ````, and `[!NOTE]` callouts when structured visuals clarify the answer.

---

## 6. Phased Execution Plan (Zero File Overlap)

| Phase | Owner / Scope | Files | Verification |
|---|---|---|---|
| **1 — Zero-Dep Markdown + Copy + TTS** | Console UI only | `index.css`, `markdown/{MarkdownRenderer,RichCodeBlock,CalloutBlock,RichTable,BlockErrorBoundary,parseCallout}.*`, `lib/speechText.ts(+test)`, `state/useSpeechSynthesis.ts`, `MessageActionBar.tsx`, `Timeline.tsx` | `parseCallout.test.ts`, `speechText.test.ts`, console `typecheck` + `build`, zero hex |
| **2 — Chat Fork (Full Stack)** | Domain + DB + Server + Console | `packages/domain/src/schemas.ts`, `packages/db/src/repositories.ts(+test)`, `apps/server/src/app.ts(+test)`, `apps/console/src/api.ts`, `useWorkspace.ts` | DB fork atomicity test + server `POST /fork` test + console wire |
| **3 — Per-Loop Analysis** | Console UI + pure analyzer | `lib/loopAnalysis.ts(+test)`, `components/LoopAnalysisDialog.tsx`, `components/ProcessLoopBlock.tsx`, `MessageActionBar.tsx` | `loopAnalysis.test.ts`, zero hex, honest null duration check |
| **4 — Visual Packs (Lazy)** | `mermaid` + `recharts` + `KaTeX` | `markdown/{MermaidBlock,ChartBlock,chartSchema,MathBlock}.*`, `MarkdownRenderer.tsx`, `package.json` | `chartSchema.test.ts`, verify separate lazy chunks in Vite build |
| **5 — Optional Prompt Hint** | Setting toggle + server prepend | `apps/console/src/lib/prefs.ts`, `ComposerDialogs.tsx` / Settings | Unit test verifying opt-in only (off by default) |

---

## 7. Ready to Execute
Reply **"start phase 1"** (or **"start all phases"**) once @thread:thr_hsysg2gvua merges, and I will split independent workstreams cleanly across providers (**max 1 concurrent agent per provider**, following our fallback chain `GLM 5.3 Flash → MiniMax M3.1 Flash → Inkling 2 Small`).
