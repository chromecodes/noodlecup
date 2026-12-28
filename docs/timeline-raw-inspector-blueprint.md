# Timeline Raw / UI Processing Toggle — Blueprint

Status: **Implemented**  
Scope: `apps/console`

## Goal
Give the user a 1-click testing toggle inside the thread timeline to turn thread UI processing (`foldTimeline` + Markdown/loop/card rendering) **off and on**, inspecting the exact raw `ThreadEventRecord[]` payloads returned by the server/WebSocket alongside the rendered view.

## Design
- **Pure helpers (`apps/console/src/lib/rawEventsInspector.ts` + `.test.ts`):**
  - `formatRawPayload(payloadJson)`: safely pretty-prints JSON (`indent: 2`), falling back to raw text when malformed (never throws).
  - `countRawEventTypes(records)`: dynamic event-type counts derived strictly from real records (Rule 8 — zero hardcoded type lists).
  - `filterRawEvents(records, typeFilter)`: filters by `"all"` or an exact event `type`.
  - `serializeRawEventsJson(records)`: pretty-prints the visible raw records array with parsed `payload` objects for easy copy/inspection.
  - `readRawModePref()` / `writeRawModePref()`: safe `localStorage` persistence under `noodlecup:timeline-raw-mode` (default `false`).
- **State hooks (`useWorkspace.ts`, `useThreadSession.ts`):**
  - Expose `rawRecords: records` (zero extra fetches, zero extra memory duplication).
- **Timeline UI (`Timeline.tsx`):**
  - Compact top-right floating toggle pill when `rawEvents` is supplied:
    - Off (`Processed`, default): normal rendered timeline.
    - On (`Raw`): turns off UI processing and renders exact raw `ThreadEventRecord` cards (`seq`, `type`, `actorId`, timestamp, byte length, pretty JSON payload, per-event `CopyButton`), dynamic event-type filter pills, and a `Copy JSON` button.
  - Keeps scroll-driven lazy loading working in both modes.
  - Forwarded from `App.tsx` (main thread) and `ParallelChatTab.tsx` (panel/subagent threads).
- **Compliance:** Zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero overlap with parallel Git Graph+ worktree.

## Addendum §2 — Pi-Style Linear Transcript View (Replacing Full Raw JSON Wall)

Instead of dumping every raw `ThreadEventRecord` JSON envelope by default, toggling UI processing off now renders a clean **Pi-style linear transcript**:
- **Coalesced streaming deltas** (`assistant_delta` runs merged into one readable block; consecutive `thinking` runs merged cleanly) via pure `coalescePiTranscript(records)` in `apps/console/src/lib/rawEventsInspector.ts`.
- **Clean unboxed chronological blocks:** user prompt (`you`), muted `thinking`, concise tool calls (`formatPiToolArgs` — command/path/compact args), tool results (truncated >20 lines with inline expand toggle), assistant prose, errors, honest `usage` lines (`formatPiUsageLine` — real fields only), and compact lifecycle lines.
- **Per-entry `{}` JSON peek:** click on any row to expand that single event's raw JSON payload on demand (zero wall of JSON clutter).
- Keeps `all` / dynamic event-type filter pills, `Copy JSON`, scroll-driven lazy loading, and `noodlecup:timeline-raw-mode` persistence.
