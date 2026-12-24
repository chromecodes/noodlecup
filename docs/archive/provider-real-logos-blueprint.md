# Official Downloaded Provider Logos Blueprint

## Goal
Use the **actual official original SVG logo files** for `pi`, `antigravity`, and `opencode` — stored locally in `apps/console/src/assets/logos/` and bundled by Vite (zero runtime external fetches, zero hand-drawn approximations).

## Local Assets (`apps/console/src/assets/logos/`)
- `pi.svg` — downloaded from `https://pi.dev/logo.svg`
- `antigravity.svg` — downloaded from `@lobehub/icons-static-svg` (`antigravity-color.svg`)
- `opencode-dark.svg` — downloaded from `homarr-labs/dashboard-icons` (`opencode-dark.svg`)
- `opencode-light.svg` — downloaded from `homarr-labs/dashboard-icons` (`opencode-light.svg`)

## Component (`apps/console/src/components/ProviderIcon.tsx`)
- Imports all 4 official SVGs statically so Vite inlines/bundles them cleanly.
- Renders `<img>` with `object-contain`, `draggable={false}`, `aria-hidden="true"`.
- Switches `opencode-dark.svg` / `opencode-light.svg` via Tailwind `dark:block` / `dark:hidden`.
- Keeps `mock` (`FlaskConical`) and default (`Terminal` — never `null`).

## Verification Checklist
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- Confirm live Vite serves `200` and renders the bundled SVG assets.
