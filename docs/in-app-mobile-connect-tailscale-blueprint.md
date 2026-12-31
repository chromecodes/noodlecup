# In-App Mobile Connect + Tailscale HTTPS Blueprint

Status: **Implemented** — `pnpm -r build` exit 0, `pnpm -r typecheck` exit 0
(12/12 workspaces), `pnpm test` exit 0: **218 test files, 2378 tests passed**
(incl. 5 new focused tests: 2 in `http-guards.test.ts`, 3 in
`tailscale-service.test.ts`, plus extended `mobile.test.ts` WS native-origin
upgrade assertions and `server.test.ts` route-level `httpsPort` argv coverage).

Goal: Mobile Connect works 100% in-app — zero manual env vars, zero manual
`tailscale serve` CLI commands. Native Capacitor origins are auto-allowed when
Mobile Connect (mobileAuth) is enabled, Settings → Mobile Connect gets a
1-click Tailscale HTTPS toggle with HTTPS-port support (existing `:443` routes
like `/pvvault` are preserved), and the pairing QR auto-uses the active
Tailscale HTTPS URL.

## 1. Exact Native Mobile Origins + Complete CORS (`http-guards.ts`, `app.ts`)

- Export `NATIVE_MOBILE_ORIGINS = ["https://localhost", "capacitor://localhost"] as const`
  from `apps/server/src/security/http-guards.ts` (single source of truth).
  - `https://localhost` — Capacitor Android (`androidScheme: "https"` in
    `apps/mobile/capacitor.config.ts`).
  - `capacitor://localhost` — Capacitor iOS WKWebView scheme.
- `app.ts`: `meshAllowedOrigins()` appends `NATIVE_MOBILE_ORIGINS` only when
  `mobileAuth.enabled === true` (the exact public readonly flag on
  `MobileAuthService`; wired through a closure ref assigned right after the
  service is constructed, since the origins getter is declared earlier).
  User-provided `NOODLECUP_ALLOWED_ORIGINS` entries still merge (guards hook
  already concatenates env list + dynamic list). No env var needed anymore.
- `isExplicitlyAllowedOrigin()` / `isOriginAllowed()`: honor **exact**
  allowlist entries for any scheme (fixes `capacitor://localhost`, whose
  `URL.origin` is `null` in Node and which previously failed the http/https
  protocol check). Wildcard (`*.`) matching stays http(s)-only; `*` in the
  allowlist is still never reflected; `null`/`file://` still rejected.
  - This fixes all three enforcement points at once: `OPTIONS` preflight (204),
    non-OPTIONS CORS reflection in `onSend` (already present — verified and
    covered by tests for `GET`/`POST`), and the mutating-method CSRF guard
    (`POST`/`PATCH`/`DELETE`), plus the `/ws` upgrade origin check (same
    `isOriginAllowed`, native origins included via `meshAllowedOrigins()`).
- Host guard: `*.ts.net` (with any port, e.g.
  `hameed-….tail0b74af.ts.net:8443`) already passes `isHostHeaderAllowed`
  regardless of mesh mode — intentional and safe: `.ts.net` names resolve only
  inside a tailnet (MagicDNS), so DNS-rebinding to a public origin is still
  blocked; `self.dnsName` always ends in `.ts.net` and is covered by the same
  rule. No bypass added; port-suffixed ts.net Hosts get explicit tests.

## 2. `httpsPort` Support (`tailscale-service.ts`, `schemas.ts`, `app.ts`)

- `TailscaleServeInputSchema` gains optional `httpsPort` (int 1–65535); new
  `TailscaleServeOffInputSchema` for the off route's optional body.
- `enableTailscaleServe(port, confirm, opts)`: optional `opts.httpsPort`
  (validated integer) → argv `["serve", "--bg", "--https=<port>", "<port>"]`
  via `spawn("tailscale", args)` — zero shell interpolation. Omitted →
  unchanged legacy `["serve", "--bg", "<port>"]` (default :443), so
  ConnectionsSection's existing contract is untouched.
- `disableTailscaleServe(opts)`: optional `opts.httpsPort` →
  `["serve", "--https=<port>", "off"]` (removes ONLY that port's mapping, so
  `/pvvault` on `:443` survives); omitted → legacy `["serve", "off"]`.
- `parseTailscaleServeUrl(text, targetPort?)`: with `targetPort`, reflects a
  serve URL only when a `Web` handler proxies to `http://(127.0.0.1|localhost|
  [::1]):<targetPort>` — never an unrelated route like `/pvvault → :8787`;
  no match → `null`. Without `targetPort`, legacy first-key behavior is
  unchanged (network-info fallback keeps working). Loopback-target matcher is
  exported and reused by `network-info.ts` (its private copy removed — no
  duplication).
- `getTailscaleStatus({ serveTargetPort })`: status endpoint resolves the real
  server port (`app.server.address()` → `PORT`/`NOODLECUP_PORT` env → 4317
  fallback) and target-matches `serveUrl` to it; serve route's default target
  port resolves the same way instead of hardcoded 4317.
- Audit meta on serve enable/disable includes `httpsPort` when provided.

## 3. 1-Click Tailscale HTTPS Card (`MobileConnectSection.tsx`)

- New `apps/console/src/components/settings/TailscaleHttpsCard.tsx` reusing
  `api.getTailscaleStatus()` / `api.enableTailscaleServe` /
  `api.disableTailscaleServe` (extended minimally with optional `httpsPort`).
- Honest live status: `Not installed` / `Not signed in` / `Off` /
  `Active: https://…` (Badge + mono URL + CopyButton).
- HTTPS port Input default **8443** (keeps `:443` routes safe), validated
  1–65535; Enable/Disable via Dialog confirmations matching the existing
  `confirm: true` contract, with honest tailnet-exposure warnings and a note
  that Disable removes only the Noodlecup route on the chosen port.
- On enable (or when already active), the card reports the active `serveUrl`
  upward; MobileConnectSection auto-selects it as the pairing base URL when the
  current selection is empty or equals the pre-serve suggestion — QR codes then
  contain `https://<tailnet-host>:<port>/pair#code=…`.
- Manual Custom URL + fallback CLI snippet stay available (collapsible,
  power-user secondary). The old copy-paste `tailscaleServeCmd` Alert is
  replaced by this card. Zero hex/rgb/hsl, zero native `<select>`, zero
  `window.confirm`; primitives only (`Button`/`Input`/`Badge`/`Alert`/`Dialog`/
  `CopyButton`/`SettingsGroup`/`SettingsField`).

## 4. `PairScreen.tsx` Cleanup

- Remove the `NOODLECUP_ALLOWED_ORIGINS=https://localhost,capacitor://localhost`
  developer instruction (now automatic). Replace with: "Scan the QR code in
  Settings → Mobile Connect, or paste the pairing link."

## 5. Verification

1. `pnpm -r build` ✅ exit 0 · `pnpm -r typecheck` ✅ exit 0 · `pnpm test` ✅
   218 files / 2378 tests passed (counts in the status line).
2. Focused tests: `http-guards.test.ts` (preflight + real GET/POST/PATCH/DELETE
   CORS reflection for both native origins, unmatched/unknown-scheme denial,
   no `*`, ts.net:8443 Host), `tailscale-service.test.ts` (mocked fake-CLI
   argv for `--https=` enable/off, invalid-port rejection, multi-route
   serve-status target matching incl. `/pvvault` confusion case),
   `server.test.ts` (route-level `httpsPort` passthrough argv assertion).
3. Static grep audit on touched files: no hex/rgb/hsl colors, no native
   `<select>`, no `window.confirm`, no SQL outside `packages/db/`, no secrets,
   no wildcard `*` CORS.
4. Single commit on the worktree branch; no push/merge; host `tailscale serve`
   never mutated (all tests use fake CLIs on a temp PATH).

## 6. Out of Scope / Notes

- Live Android end-to-end pairing verification happens after merge + desktop
  repack (device-in-the-loop).
- `usesCleartextTraffic="false"`, `mobile`/`e4d1c47` held branches, and the
  `SecretStore` credential flow are untouched.