# Authentic Provider Brand Logos Blueprint

## Goal
Replace the generic wire-stroke placeholder icons in `apps/console/src/components/ProviderIcon.tsx` with authentic, filled, instantly recognizable **brand logo silhouettes** for `pi`, `antigravity`, and `opencode` — keeping them monochrome via `currentColor` (zero hex colors, zero external network fetches) so they look crisp at 14–16px in both dark and light modes.

## Non-Goals
- Do NOT edit `Sidebar.tsx`, `ModelSelector.tsx`, `ProvidersView.tsx`, `App.tsx`, `theme.css`, or any backend/domain/db files.
- Keep the exact `ProviderIcon({ harnessId, className })` prop signature intact.
- Zero hardcoded hex colors — use `currentColor` only.
- Zero external image URLs or CDNs (100% inline SVG).

## Authentic Logo Geometry (`apps/console/src/components/ProviderIcon.tsx`, `viewBox="0 0 24 24"`)

1. **`pi` (`PiMark` — Pi coding agent pixel "P I" brand mark):**
   - Replace the thin stroke `π` with **Pi's exact pixelated 4×4 block logo** matching:
     ```
     ▀▀█
     █▀ █
     ```
   - Exact `4×4` pixel grid (cell size `5`, origin `(2,2)` in `viewBox="0 0 24 24"`, `fill="currentColor"`):
     - Row 0: cols 0, 1, 2 → `<rect x="2" y="2" width="15" height="5" />`
     - Row 1: col 2 → `<rect x="12" y="7" width="5" height="5" />`
     - Row 2: cols 0, 1, 3 → `<rect x="2" y="12" width="10" height="5" />` and `<rect x="17" y="12" width="5" height="5" />`
     - Row 3: cols 0, 3 → `<rect x="2" y="17" width="5" height="5" />` and `<rect x="17" y="17" width="5" height="5" />`
   - Crisp sharp edges (no `rx`), reads unmistakably as Pi's real logo at `14px × 14px` and `16px × 16px`.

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
