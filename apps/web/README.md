# @noodlecup/web — Noodlecup landing page

A clean, calm, static landing page for Noodlecup: 3-tone zinc (950 / 900 / 850 +
soft white), the exact Noodlecup logo (`public/icon128.png`, the same asset the
MV3 extension and the in-app rail use), and honest feature copy — multi-harness
switching, native `WebContentsView` browsing with viewports, a real xterm.js PTY,
the 4-column keyboard-first shell, Notes, Vault, UI Guide, and the optional
browser extension. No external requests, no analytics, no fake claims.

## Develop

From the repo root:

```sh
pnpm install
pnpm --filter @noodlecup/web dev      # Vite dev server
pnpm --filter @noodlecup/web build    # → apps/web/dist/
pnpm --filter @noodlecup/web preview  # preview the production build
```

## How it ships inside the app

- The Vite build uses a relative `base: "./"`, so the same `dist/` works at a
  domain root **and** mounted under a path.
- `pnpm -r build` builds it with everything else. When `apps/web/dist/` exists,
  the app server mounts it at **`/site/`** (with `/welcome` redirecting there) —
  existing API/WS routes are untouched.
- In the desktop/web app, the bottom-most rail logo opens a bundled in-app
  landing overlay with the same content (Escape returns), so it works fully
  offline even before `/site` is built.

## Deploy to Vercel (1-click)

1. Import the `noodlecup` repository in Vercel.
2. Set **Root Directory** to `apps/web`.
3. Framework preset **Vite** (already in `vercel.json`: frozen-lockfile install,
   `pnpm build`, output `dist/`).
4. Deploy — the static `dist/` is served as-is.
