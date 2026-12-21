# Smooth Letter-by-Letter Streaming Blueprint

## Goal
Replace sudden 250ms chunk pops on assistant messages with **buttery smooth letter-by-letter printing** (`requestAnimationFrame`-paced adaptive reveal), while keeping historical/replayed messages instant and honoring `prefers-reduced-motion`.

## Non-Goals
- Do NOT edit backend/server/bridge/domain/db files (no changes needed to the 250ms persistence coalescing).
- Do NOT edit `Sidebar.tsx`, `ModelSelector.tsx`, `ProvidersView.tsx`, `Composer.tsx`, `NewThreadView.tsx`, `ComposerStatusBar.tsx`, or `theme.css`.
- Never re-animate historical messages on reload or thread switch.
- Never hijack scroll if the user scrolled up to read earlier output.

## 1. Pure Pacing Helper (`apps/console/src/lib/smoothStream.ts` + `smoothStream.test.ts`)
Zero React imports.
```ts
/**
 * Compute the next revealed character length given the current revealed length
 * and total target length. Advances 1–2 chars for calm steady streaming and
 * scales up smoothly when a large burst is buffered (or when finishing up).
 * Never splits a UTF-16 surrogate pair.
 */
export function nextRevealLength(
  target: string,
  currentLen: number,
  opts?: { finishing?: boolean; elapsedMs?: number },
): number;
```
Rules:
- If `currentLen >= target.length`, return `target.length`.
- If `target` shrank (e.g. reset), return `target.length`.
- Calculate `backlog = target.length - currentLen`.
- Compute frame step scaled by `dt = Math.min(50, Math.max(8, elapsedMs ?? 16)) / 16`:
  - Normal streaming (`!finishing`):
    - If `backlog <= 24`: step `1 * dt` (minimum `1` char — crisp letter-by-letter feel).
    - Else: `Math.ceil(Math.max(1, backlog / 18) * dt)` (smoothly accelerates during fast bursts so latency stays low).
  - Finishing (`finishing === true`, turn just ended): `Math.ceil(Math.max(2, backlog / 8) * dt)` (finishes remaining tail gracefully instead of snapping).
- Advance `next = Math.min(target.length, currentLen + step)`.
- Surrogate-pair guard: if `next < target.length` and the char at `next - 1` is a high surrogate (`0xD800–0xDBFF`), advance by `+1` so emojis never render broken.

Unit tests in `apps/console/src/lib/smoothStream.test.ts`:
- Small backlog advances slowly (1–2 chars).
- Large backlog catches up faster.
- Finishing mode accelerates cleanly.
- Never exceeds `target.length`.
- Never splits a UTF-16 surrogate pair (e.g. `"hi 🚀!"`).

## 2. React Hook (`apps/console/src/state/useSmoothStream.ts`)
```ts
export function useSmoothStream(text: string, streaming: boolean): {
  displayed: string;
  animating: boolean;
}
```
Behavior:
- Tracks `wasStreamingRef` initialized from `streaming`.
  - If an item **mounts** with `streaming === false` (replayed history), immediately return `displayed = text`, `animating = false` — ZERO animation!
- If `prefers-reduced-motion: reduce` matches, immediately return `displayed = text`, `animating = false`.
- While `streaming` is `true` OR `displayed.length < text.length` (after having streamed):
  - Schedules `requestAnimationFrame` advancing `shownLen` via `nextRevealLength(text, shownLen, { finishing: !streaming, elapsedMs })`.
  - Cancels rAF cleanly on unmount.
- Returns `{ displayed: text.slice(0, shownLen), animating: shownLen < text.length }`.

## 3. Wire into `apps/console/src/components/Timeline.tsx`
- Extract a tiny local `<AssistantMessage item={item} onAdvance={scrollIfNearBottom} />` component.
- Uses `const { displayed, animating } = useSmoothStream(item.text, item.streaming);`.
- Renders `ReactMarkdown` with `displayed || (item.streaming ? "…" : "")`.
- Keeps the pulsing caret visible while `item.streaming || animating`.
- Auto-scroll helper `scrollIfNearBottom()`: only pins `scrollTop = scrollHeight` when `scrollHeight - scrollTop - clientHeight < 120` so scrolling up to read stays uninterrupted.

## 4. Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm vitest run apps/console/src/lib/smoothStream.test.ts apps/console/src/lib/timeline.test.ts`
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
