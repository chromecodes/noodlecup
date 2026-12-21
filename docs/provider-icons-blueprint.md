# Unified Provider Icons Blueprint

## Goal
Create one shared, crisp `<ProviderIcon>` component with distinctive `currentColor` marks for every Noodlecup harness (`pi`, `antigravity`, `opencode`, `mock`, plus a safe fallback so an icon is **never missing / `null`**) and use it everywhere providers appear (`Sidebar.tsx`, `ModelSelector.tsx`, `ProvidersView.tsx`).

## Non-Goals
- Do NOT edit backend, domain, db, or `theme.css`.
- Zero hardcoded hex colors — use `currentColor` and BB OKLCH tokens only.
- Zero external image fetches or network icon CDNs (100% inline SVG / Lucide).

## 1. Shared Component (`apps/console/src/components/ProviderIcon.tsx`)
```tsx
export function ProviderIcon({
  harnessId,
  className,
}: {
  harnessId?: string | null;
  className?: string;
});
```

Distinctive, legible `16×16` (`viewBox="0 0 16 16"`) inline SVG marks using `currentColor`:
- **`pi`:** clean bold geometric `π` mark (instant recognition at 14px).
- **`antigravity`:** clean curved arch / `A`-apex mark (clean rounded stroke, no harsh corners).
- **`opencode`:** clean crisp rounded square with terminal prompt/frame glyph (minimal geometric mark).
- **`mock`:** `FlaskConical` from `lucide-react`.
- **default / `null` / `undefined`:** `Terminal` from `lucide-react` (never returns `null`!).

Always pass `aria-hidden="true"` by default (callers handle accessible labels), default size `h-3.5 w-3.5 shrink-0` merged via `cn()`.

## 2. Wire into Every Provider Surface
1. **`apps/console/src/components/Sidebar.tsx`:**
   - Remove local `HARNESS_ICON` map.
   - Render `<ProviderIcon harnessId={profile?.harnessId} className="h-3.5 w-3.5 text-[var(--subtle-foreground)] opacity-85" />` in the row's fixed left slot when idle/read (never returns `null` even if a profile is missing or still loading).
2. **`apps/console/src/components/ModelSelector.tsx`:**
   - Remove local `HarnessIcon` function.
   - Replace every `<HarnessIcon harnessId={...} ... />` with `<ProviderIcon harnessId={...} ... />`.
3. **`apps/console/src/components/ProvidersView.tsx`:**
   - Show `<ProviderIcon harnessId={profile.harnessId} className="h-4 w-4 text-[var(--muted-foreground)]" />` next to each profile card's name.

## 3. Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/{ProviderIcon,Sidebar,ModelSelector,ProvidersView}.tsx` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
