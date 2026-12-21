# Authentic Provider Brand Logos Blueprint

## Goal
Replace the generic wire-stroke placeholder icons in `apps/console/src/components/ProviderIcon.tsx` with authentic, filled, instantly recognizable **brand logo silhouettes** for `pi`, `antigravity`, and `opencode` — keeping them monochrome via `currentColor` (zero hex colors, zero external network fetches) so they look crisp at 14–16px in both dark and light modes.

## Non-Goals
- Do NOT edit `Sidebar.tsx`, `ModelSelector.tsx`, `ProvidersView.tsx`, `App.tsx`, `theme.css`, or any backend/domain/db files.
- Keep the exact `ProviderIcon({ harnessId, className })` prop signature intact.
- Zero hardcoded hex colors — use `currentColor` only.
- Zero external image URLs or CDNs (100% inline SVG).

## Authentic Logo Geometry (`apps/console/src/components/ProviderIcon.tsx`, `viewBox="0 0 24 24"`)

1. **`pi` (`PiMark` — Pi coding agent brand mark):**
   - Replace the thin stroke `π` with a **bold, solid filled pixel/block geometric mark** matching Pi's real square/blocky mark (solid top horizontal block bar + solid vertical left leg + solid vertical right leg with clean blocky foot, `fill="currentColor"`).
   - Must read clearly and solidly at `14px × 14px` in the sidebar and `16px × 16px` in `ProvidersView`.

2. **`antigravity` (`AntigravityMark` — Google Antigravity logo silhouette):**
   - Replace the thin semicircular wire arc with **Antigravity's real filled logo silhouette**: an open, smooth rounded-apex **"A"-arch without a crossbar**, thick through the shoulders, tapering cleanly into **softly outward-flared curved feet** (`fill="currentColor"`, `viewBox="0 0 24 24"`).
   - Matches the real Google Antigravity mark silhouette unmistakably.

3. **`opencode` (`OpencodeMark` — OpenCode brand mark):**
   - Replace the generic `>_` terminal box with **OpenCode's real nested-square logo mark**: bold outer square frame with a clean inner square cavity (`fillRule="evenodd"` / thick `rect` + inner translucent/cutout rectangle, sharp minimal geometry matching `opencode.ai/brand`, `fill="currentColor"`).
   - Instantly distinguishable from a generic terminal icon at `14px`.

4. **`mock`:** Keep `FlaskConical` from `lucide-react`.
5. **default / `null` / `undefined`:** Keep `Terminal` from `lucide-react` (never returns `null`).

## Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/ProviderIcon.tsx` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
