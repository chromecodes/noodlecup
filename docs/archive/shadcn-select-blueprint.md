# Noodlecup shadcn-Style Select Primitive Blueprint

**Status:** Plan ready for execution (zero overlap with `thr_m6pnsquc6b`)
**Goal:** Replace every native OS `<select>` dropdown in `@noodlecup/console` with a clean, theme-inheriting **shadcn-style `Select`** component built on the already-installed **`@base-ui/react/select`** primitive (matching `popover.tsx`, `menu.tsx`, and `dialog.tsx`).

---

## 1. Current State (verified 2026-12-23)

- `@base-ui/react@1.10.0` is already installed and exports `@base-ui/react/select`.
- Only **one** native `<select>` exists: `Select` in `apps/console/src/components/ui/input.tsx` (line 17).
- Exactly **6 caller files** (11 usages) import `Select` from `ui/input.js`:
  1. `apps/console/src/components/panel/ParallelChatTab.tsx` (2 usages)
  2. `apps/console/src/components/AddAccountWizard.tsx` (1 usage)
  3. `apps/console/src/components/settings/ProvidersSection.tsx` (2 usages)
  4. `apps/console/src/components/settings/GeneralSection.tsx` (1 usage)
  5. `apps/console/src/components/TtsSettingsSection.tsx` (4 usages)
  6. `apps/console/src/components/CustomizeRailDialog.tsx` (1 usage)
- None of these files overlap with the active `thr_m6pnsquc6b` branch (`env_gvpvyj9if2`).

---

## 2. Design (`apps/console/src/components/ui/select.tsx`)

Copy-owned shadcn-style primitive built on `@base-ui/react/select`, styled strictly with Noodlecup's 3-tone zinc OKLCH CSS tokens (zero hardcoded hex colors, automatically tracks `.dark` `950/900/850` and `.light` `100/50/200`):

- Exports: `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel`, `SelectSeparator`.
- **Trigger (`SelectTrigger`):** rounded-md border `var(--border)`, surface `var(--surface-raised)`, ink `var(--foreground)`, hover `var(--state-hover)`, focus ring `var(--ring)`, disabled opacity, trailing `ChevronDown` (`lucide-react`), clean truncation for long labels.
- **Popup (`SelectContent`):** rendered in `BaseSelect.Portal` + `BaseSelect.Positioner` (`z-50`, `sideOffset={6}`, `align="start"`), rounded-xl border `var(--border)`, surface `var(--popover)`, ink `var(--foreground)`, `shadow-xl`, bounded `max-h-64 overflow-y-auto`, matches trigger width when desired (`min-w-[var(--anchor-width)]`).
- **Items (`SelectItem`):** clean row padding, highlighted state `data-[highlighted]:bg-[var(--state-hover)]`, selected state indicator (`Check` icon from `lucide-react` on the right/left, subtle `var(--state-active)`), keyboard navigation & type-ahead free from Base UI.
- **Pure helper (no duplication):** remove native `<select>` from `apps/console/src/components/ui/input.tsx` after migrating all 6 callers to `ui/select.tsx` (keeps `Input` and `Textarea` untouched).

### Important Base UI v1.10 API note
Inspect `node_modules/@base-ui/react/select/index.d.mts` (or component `.d.ts` files) before writing code so props (`onValueChange`, `items`, `value`, `disabled`, `Select.ItemIndicator`, `Select.Icon`, etc.) match the exact installed `1.10.0` types with zero casts or hacks.

---

## 3. Scope (Strict)

**Allowed files ONLY:**
- `apps/console/src/components/ui/select.tsx` (new)
- `apps/console/src/components/ui/input.tsx` (remove native `Select` export only; leave `Input`/`Textarea` untouched)
- `apps/console/src/components/panel/ParallelChatTab.tsx`
- `apps/console/src/components/AddAccountWizard.tsx`
- `apps/console/src/components/settings/ProvidersSection.tsx`
- `apps/console/src/components/settings/GeneralSection.tsx`
- `apps/console/src/components/TtsSettingsSection.tsx`
- `apps/console/src/components/CustomizeRailDialog.tsx`

**Forbidden files (do NOT touch):**
- `BrowserTab.tsx`, `UsageView.tsx`, `App.tsx`, `RightPanel.tsx`, `components/browser/*`, `lib/railPrefs.ts`, `packages/**`, `apps/server/**`, `apps/extension/**`, `mobile` / `e4d1c47`, `pnpm-lock.yaml` (no new dependencies needed!).

---

## 4. Verification Required
1. `grep -rn "<select" apps/console/src/` returns **zero** matches.
2. Hex grep across all 8 touched files returns **zero** matches.
3. `pnpm --filter @noodlecup/console typecheck && pnpm --filter @noodlecup/console build` pass cleanly.
4. `git status --short` clean; commit on worktree branch (do NOT push, do NOT merge into `main`).
