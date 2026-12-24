# Clipboard Fallback & User Message Copy Placement Blueprint

## Root Causes Diagnosed
1. **Copy action silently fails on HTTP LAN (`http://192.168.1.18:5173/`):**
   - `navigator.clipboard` is restricted to secure contexts (`https://` or `localhost`). On plain HTTP LAN IPs it is `undefined`, so `navigator.clipboard?.writeText(value)` does nothing while `<CopyButton>` still falsely flashes `Copied`.
2. **Misplaced Copy icon on user messages (`Timeline.tsx`):**
   - Rendered to the left of the bubble instead of cleanly below it.

## Solution (Single Shared Primitive — Zero Duplication)
1. **`apps/console/src/lib/clipboard.ts` (+ `clipboard.test.ts`):**
   - Pure async helper `copyToClipboard(text: string): Promise<boolean>`:
     - Tries `navigator.clipboard.writeText(text)` when available; returns `true` on success.
     - Otherwise falls back to a temporary off-screen `readonly` `<textarea>`, restores selection/focus, executes `document.execCommand("copy")`, removes textarea, and returns the boolean result.
     - Never throws.
2. **`apps/console/src/components/CopyButton.tsx`:**
   - Calls `await copyToClipboard(value)` and sets `copied = true` **only when it returns `true`**.
   - Shows a subtle failure state (`title` / brief muted cue) if copying genuinely fails.
3. **`apps/console/src/components/Timeline.tsx`:**
   - Change user message wrapper to `group flex flex-col items-end gap-1` and render `<CopyButton>` right-aligned **below** the bubble (`opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100`).

## Verification Checklist
- `pnpm vitest run apps/console/src/lib/clipboard.test.ts`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- Zero hardcoded hex colors.
