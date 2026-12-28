# App Components Font Size Fix Blueprint

Status: **Implemented**

## 1. Root Cause
`applyFontPrefsToRoot()` only wrote `--nc-app-font-size` onto `<html>`, and only `body { font-size: var(--nc-app-font-size) }` read it.
- Tailwind v4's `text-xs`..`text-3xl` utilities read `--text-xs`..`--text-3xl` (independent of `body` font size).
- 780 component usages specify explicit `text-[10px]`..`text-[13px]` utilities that ignore `body` inheritance entirely.
- Meanwhile Workbench font size worked because `.nc-workbench-font` and `.md-body` explicitly bind `var(--nc-workbench-font-size)` and scale descendants with `em`.

## 2. Systematic Fix
1. **`apps/console/src/lib/fontPrefs.ts`:**
   - Export `APP_TEXT_SCALE_DEFAULTS_PX` (`--text-xs: 12`, `--text-sm: 14`, `--text-base: 16`, `--text-lg: 18`, `--text-xl: 20`, `--text-2xl: 24`, `--text-3xl: 30`).
   - Inside `applyFontPrefsToRoot()`: when `app.sizePx !== DEFAULT_FONT_SIZE_PX.app` (`13`), compute `scale = app.sizePx / 13` and set `--nc-app-font-scale` plus scaled `--text-xs`..`--text-3xl` on `document.documentElement`. Remove all of them when reset to default `13px`.
2. **`apps/console/src/index.css`:**
   - Under `html[style*="--nc-app-font-scale"]`, scale Tailwind arbitrary px text classes (`text-[10px]`..`text-[14px]`) by `var(--nc-app-font-scale)` while excluding `.nc-workbench-font` and `.md-body` subtrees so Workbench remains strictly independent.
3. **Zero layout distortion:** Unlike scaling `html { font-size }` or CSS `zoom`, paddings/widths/heights and native Electron `WebContentsView` bounds remain untouched.

## 3. Verification
- Unit tests in `apps/console/src/lib/fontPrefs.test.ts` verifying `--nc-app-font-scale` and `--text-xs`/`--text-sm` are applied proportionally when non-default and cleanly removed on reset.
- `pnpm --filter @noodlecup/console typecheck && pnpm vitest run apps/console/src/lib/fontPrefs.test.ts && pnpm --filter @noodlecup/console build && pnpm --filter @noodlecup/desktop run pack`.

## 4. Addendum — Font Size Range (`8px–20px`)
- Update `FONT_SIZE_LIMITS` in `apps/console/src/lib/fontPrefs.ts` for both `app` and `workbench` scopes to `{ min: 8, max: 20 }` (defaults unchanged: `app: 13px`, `workbench: 14px`).
- `FontSettingsSection.tsx` already reads `FONT_SIZE_LIMITS[scope]` dynamically.
