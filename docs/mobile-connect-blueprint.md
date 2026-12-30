# Noodlecup — Mobile App Connect Blueprint (v2, Reconciled on `main`)

> Status: **Shipped — merged into `main` via `fc026a8`** (2026-12-30), from `mobile-connect-v2` @ `d288499` (reconciled on `main` `05bfde6`; branch originally cut from `44cc2d3`). Pre-merge WIP snapshot preserved on `backup/mobile-connect-v2-pre-merge` (`0d65baf`). Next unused migration: `MIGRATION_019_SQL`.
> Historical refs preserved untouched (do **not** merge/push unless instructed): `mobile` (`c2cf985`), `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` (`e4d1c47`) — superseded in full by this merge, kept HELD.
> Supersedes the Dec 20 v3 blueprint by reconciling onto current `main` (`MIGRATION_001..017`, `http-guards.ts`, `MeshCard` / Headscale, `staticDir`, modular Settings, 22-theme registry, Focus Mode, and strict 3-tone OKLCH zinc UI tokens).

---

## 1. Goals & Scope

Supervise and drive Noodlecup from a phone while developing inside Noodlecup — zero cloud relays, zero app-store review, single codebase:
- **Installable dark-first PWA** served directly by `apps/server` (`manifest.webmanifest` + `sw.js`, works on Android Chrome and iOS 16.4+ Add-to-Home-Screen).
- **Private transport:** `tailscale serve` (recommended HTTPS for Web Push), self-hosted **Headscale** guidance (via existing `mesh_settings` / `MeshCard`), or private LAN fallback (with explicit HTTPS warning).
- **Pairing & auth:** One-time **QR code (`#code=` fragment) + 6-digit PIN** (5-min TTL, single-use, SHA-256 hashed, rate-limited + failure lockout) exchanged for a revocable 256-bit opaque device token (`HttpOnly; SameSite=Lax; Secure` cookie on HTTPS, or `Authorization: Bearer`).
- **Live mobile workspace (`< 768px`):** Attention-grouped inbox (`Needs Approval → Running → Error → Recent`), streaming thread timeline with `afterSeq` WS replay, sticky **Allow / Deny** bar, composer + Stop, per-thread notification level, and Mobile Settings sheet.
- **BB-style Web Push (VAPID in `SecretStore`):** Per-thread levels (`inherit | all | input-only | muted`), `activeDeviceFirst` smart defer (2m active window, 90s defer, 5s desktop ack), and cross-device read-to-dismiss.

**Deferred:** Mobile file/diff editor, multi-agent orchestration UI, OAuth CLI login wizards from phone, public tunnel adapter, native Expo shell.

---

## 2. Research Updates & Fixes vs Dec 20 (`e4d1c47`)

| Finding (2025–2026 Web Research + `main` Audit) | Design Requirement |
|---|---|
| **iOS Safari bans silent Web Push** — APNs (`*.push.apple.com`) forces a visible banner on every push and throttles/blacklists subscriptions that suppress display. | Never send `{ action: "dismiss" }` silent pushes to Apple (`*.push.apple.com` or `platform === "ios"`) endpoints. Dismiss on iOS via live WS `thread_read` → SW `postMessage({ type: "dismiss", tag })` + Badging API `clearAppBadge()`. Non-Apple endpoints still receive collapsing dismiss pushes. |
| **iOS push permission requires a direct user gesture** (and standalone Home Screen install). | `PairScreen` must **never** call `Notification.requestPermission()` after `await api.pair(...)`. Show an explicit **"Enable Push Notifications"** button (plus iOS Share → Add to Home Screen hint when not standalone). |
| **VAPID subject is strictly validated by APNs** (`mailto:` or `https://`). | Default `NOODLECUP_VAPID_SUBJECT` to valid `mailto:noodlecup@example.com` (configurable via env); private key lives only in `SecretStore`. |
| **QR `#code=` fragment hygiene.** | `PairScreen` reads `location.hash`, captures the code in memory, and immediately calls `history.replaceState(null, "", "/pair")` so the pairing secret never lingers in history or URL bars. |
| **WebSocket CSWSH protection.** | Validate `Origin` header on `/ws` upgrade via existing `isOriginAllowed()` (`apps/server/src/security/http-guards.ts`); reject disallowed origins with `403` before upgrade. |
| **Tailscale Serve vs Headscale HTTPS.** | Official Tailscale SaaS supports `tailscale serve` automatic Let's Encrypt certs (`*.ts.net`). Self-hosted Headscale (`mesh_settings` / `MeshCard`) does **not** auto-provision node-level certs — `network-info` inspects both `tailscale status --json` and `mesh_settings` and surfaces honest reverse-proxy (e.g., Caddy DNS-01 wildcard cert) guidance for Headscale. |
| **Loopback proxy-header spoofing.** | `tailscale serve` proxies to `127.0.0.1` adding `Tailscale-*` / `X-Forwarded-*` / `Forwarded`. Treat requests carrying forwarding/Tailscale headers (or `NOODLECUP_TAILSCALE_SERVE=1`) as **remote** unless `NOODLECUP_TRUST_PROXY=1` explicitly opts in, in which case the first `X-Forwarded-For` IP decides. Never grant loopback bypass blindly. |
| **Service Worker cache poisoning & stale SW.** | Only cache static assets when `res.ok && res.type === "basic"`. Never cache `/api/*`, `/ws*`, `/mcp*`, `/sw.js`, or non-GET requests. Server sends `Cache-Control: no-cache` on `/sw.js` and `/index.html`, and `application/manifest+json` for `.webmanifest`. |
| **Reuse existing `main` modules (zero duplication).** | Reuse `schema_migrations` / `threads.last_read_at` / `threads.notification_level`, `isLoopbackRemoteAddress`, `isOriginAllowed`, `SlidingWindowRateLimiter`, `staticDir`, `NotificationLevelSchema`, `MeshCard` / `mesh_settings`, and `apps/console/src/components/ui/*` (zero native `<select>`, zero hardcoded hex colors, monochrome `lucide-react` icons). |

---

## 3. Data Model (`packages/db` — `MIGRATION_018_SQL`)

Append-only. `MIGRATION_001_SQL..017_SQL` are never rewritten. `threads.last_read_at`, `threads.notification_level`, and `schema_migrations` already exist on `main`.

- **`paired_devices`**: `id PK`, `actor_id`, `name`, `token_hash UNIQUE` (SHA-256 hex), `scopes_json` (`["chat","permissions","cancel"]`), `last_seen_at`, `revoked_at`, `created_at`.
- **`pairing_tokens`**: `id PK`, `actor_id`, `code_hash UNIQUE` (SHA-256 of ≥128-bit QR secret), `pin_hash` (SHA-256 of 6-digit PIN), `expires_at`, `consumed_at`, `created_at`.
- **`push_subscriptions`**: `id PK`, `device_id FK → paired_devices(id)`, `endpoint UNIQUE`, `p256dh`, `auth`, `platform`, `last_seen_at`, `created_at`.
- **`notification_settings`** (singleton `id = 'default'`): `id PK`, `default_level` (`all`), `child_level` (`input-only`), `web_enabled` (`1`), `mobile_enabled` (`1`), `active_device_first` (`0`), `updated_at`.

Zero SQL outside `packages/db/`. Register tables in `DB_STATUS_TABLE_ALLOWLIST` (`maintenance.ts`) and `"018"` in `MIGRATION_VERSIONS` (`client.ts`).

---

## 4. Security Model & API Surface (`apps/server`)

### Guard & Auth Rules
- **Startup guard:** `assertBindAllowed(host, mobileAuthEnabled)` in `main.ts` refuses non-loopback `HOST` unless `NOODLECUP_MOBILE_AUTH` is enabled (default `on`).
- **Desktop/admin-only routes** (loopback direct socket only — rejected with `403` for remote/device-token callers):
  - `POST /api/mobile/pairing` → `{ pairingId, qrUrl, pin, expiresAt }` (honors requested/detected `baseUrl` validated as http/https origin)
  - `GET /api/mobile/devices` → paired device rows (never returns `token_hash`)
  - `DELETE /api/mobile/devices/:id` → revokes row, closes all active WS connections for that device (`4001`), deletes its push subscriptions
  - `GET /api/mobile/network-info` → LAN IPv4s, best-effort `tailscale status --json` (`spawn`, no shell interpolation), and `mesh_settings` Headscale status/guidance
- **Public + rate-limited route:**
  - `POST /api/mobile/pair` (`{ code? , pin?, deviceName }`) — 5 attempts/min/IP via existing `SlidingWindowRateLimiter` + 10-failure 15-min lockout → consumes token atomically (single-use, unexpired), creates `paired_devices` row, returns `{ deviceId, deviceName, token }` and sets `noodlecup_device` cookie (`HttpOnly; SameSite=Lax; Path=/` + `; Secure` when HTTPS/forwarded-https).
- **Authenticated routes (desktop loopback OR valid non-revoked device cookie/Bearer):**
  - `POST /api/mobile/ws-ticket` → `{ ticket, expiresAt }` (single-use, 30s TTL, in-memory SHA-256 hash)
  - `POST /api/mobile/unpair` → device self-revokes current token, clears cookie
  - `GET /api/notifications/settings`, `PATCH /api/notifications/settings`
  - `PATCH /api/threads/:id/notifications` `{ level }`
  - `POST /api/threads/:id/read` → updates `last_read_at`, cancels pending defer timers, broadcasts WS `thread_read`, sends non-Apple dismiss push
  - `POST /api/notifications/activity` `{ channel: "desktop" | "mobile" }`
  - `POST /api/notifications/test` `{ channel: "web" | "mobile" }`
  - `GET /api/mobile/push/public-key` → `{ publicKey }` (lazy ECDSA P-256 VAPID pair stored in `SecretStore` at `vapid:private_key` / `vapid:public_key`)
  - `POST /api/mobile/push/subscribe` `{ endpoint, keys: { p256dh, auth }, platform? }`
  - `DELETE /api/mobile/push/subscribe` `{ endpoint }`
- **All other `/api/*` routes** require valid auth when `isRemoteRequest(req)` is true (or `NOODLECUP_REQUIRE_AUTH_LOCAL=1`), except `/api/mobile/pair` and static PWA assets (`/`, `/pair`, `/index.html`, `/assets/*`, `/manifest.webmanifest`, `/sw.js`, `/icon-*.png`).
- **WebSocket `/ws` upgrade:**
  1. Validate `Origin` header (`isOriginAllowed`). Reject bad origins with `403`.
  2. When remote (or `NOODLECUP_REQUIRE_AUTH_LOCAL=1`), require valid device cookie, Bearer header, or single-use 30s `?ticket=`. Reject unauthorized with `401`.
  3. Track sockets per `deviceId` for instant teardown on revoke.
  4. New events: S→C `thread_read { threadId, readAt }`, `notification { threadId, title, body, kind, tag }`; C→S `activity { channel }`, `notif_ack { tag }`.

---

## 5. Notification Routing (`apps/server/src/runtime/notification-router.ts`)

- Resolution order: `thread.notificationLevel` (if not `inherit`) → `settings.childLevel` (if `thread.parentThreadId` set and not `inherit`) → `settings.defaultLevel`.
- Event mapping: `all` → `permission_request`, `error`, `turn_complete`; `input-only` → `permission_request`, `error`; `muted` → none.
- `activeDeviceFirst` (default `false`): 2-min active window, 90s defer, 5s desktop `notif_ack` fallback. Pending timers cancelled cleanly on `thread_read` and server shutdown.
- Cross-device read-to-dismiss: WS `thread_read` to all clients; silent `{ action: "dismiss", tag }` Web Push **only** to non-Apple endpoints (`!isApplePushEndpoint(sub.endpoint) && sub.platform !== "ios"`).
- Stale subscription pruning: delete `push_subscriptions` rows automatically on HTTP `404` or `410 Gone`.
- Injected clock (`now`, `setTimer`, `clearTimer`) + injected `sendPush` for deterministic unit tests.

---

## 6. UI Architecture (`apps/console`)

Strict 3-tone OKLCH zinc tokens (`950 / 900 / 850` + soft white), CSS status tokens (`--destructive`, `--warning`, `--success`, `--primary`), monochrome `lucide-react` icons, zero native `<select>` (use `ui/select.tsx`), zero hardcoded hex colors.

- **`Settings → Mobile Connect`** (`MobileConnectSection.tsx`, registered in `sections.ts` under `system` group):
  - Network URL selector (Tailscale HTTPS, Headscale guidance from `mesh_settings`, LAN HTTP warning, editable override).
  - Local in-browser QR code (`qrcode` SVG data URL — zero external image calls) + 6-digit PIN + 5-min countdown + Regenerate button.
  - Paired devices table (`name`, `lastSeenAt`, `revokedAt`, one-click Revoke).
  - Notifications card (`webEnabled`, `mobileEnabled`, `activeDeviceFirst`, `defaultLevel`, `childLevel`, browser permission button, Test Web / Test Mobile).
- **`/pair`** (`PairScreen.tsx`): reads `#code=`, immediately scrubs URL via `history.replaceState`, PIN fallback, device name, insecure-HTTP alert, explicit user-gesture **Enable Push Notifications** button, iOS Add-to-Home-Screen hint, then navigates to `/`.
- **Responsive Mobile Shell (`< 768px`, `MobileApp.tsx`)**:
  - Attention-grouped Inbox (`Needs Approval → Running → Error → Recent`) with refresh button & notification badge.
  - Full-width Thread view with `afterSeq` WS replay, sticky Allow/Deny permission bar, composer + Stop, reusable `ThreadNotificationSelect` (`ui/select.tsx`), automatic `POST /api/threads/:id/read` when visible.
  - Mobile Settings sheet (connection status, push toggle + Test, paired device name, Unpair).
- **PWA Assets (`apps/console/public/`):** `manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png`, manifest/theme meta tags in `index.html`.

---

## 7. Parallel Build Waves (Zero File Overlap, Gemini Helium Only)

- **Wave 1 (2 parallel subagents):**
  - **A (`domain-and-db`):** `packages/domain/src/mobile.ts` (+ test, export) and `packages/db` `MIGRATION_016_SQL` + schema + `client.ts` + `maintenance.ts` + `mobile-repositories.ts` (+ test, export).
  - **B (`pwa-assets-and-helpers`):** `apps/console/public/*` (`manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png`) and `apps/console/src/lib/mobile.ts` + `mobile.test.ts`.
- **Wave 2 (2 parallel subagents):**
  - **C (`server-mobile-runtime`):** `apps/server/src/runtime/{mobile-auth,notification-router,network-info,mobile-routes}.ts` + unit tests.
  - **D (`console-mobile-ui`):** `apps/console/src/lib/mobileApi.ts`, `apps/console/src/components/settings/MobileConnectSection.tsx`, `apps/console/src/components/mobile/{PairScreen,MobileApp,ThreadNotificationSelect}.tsx`.
- **Wave 3 (main agent integration & verification):**
  - Wire `app.ts`, `main.ts`, `sections.ts`, `SettingsView.tsx`, `index.html`, `main.tsx` / `App.tsx`.
  - Add `apps/server/src/mobile.test.ts` end-to-end security & notification tests.
  - Run `pnpm -r build && pnpm -r typecheck && pnpm test` and mobile viewport verification.
  - Provide real-phone `tailscale serve` verification checklist.

---

## 8. Addendum — Unified Responsive Single-Codebase Shell (Supersedes Separate `MobileApp.tsx`)

To guarantee **exact 100% feature parity** on mobile with **zero duplicate UI code**, we eliminate the separate `apps/console/src/components/mobile/MobileApp.tsx` (~1,231 lines) and make the canonical `FourColumnShell` + `App` itself responsive.

### Architecture
- **One React tree, one slot model:** Every module (`Chat`, `Settings`, `Git`, `Notes`, `Calendar`, `Usage`, `Vault`, `Dashboard`, `About`) renders identically on desktop and mobile through `FourColumnShell`'s 4 slots (`moduleColumn`, `nav`, `workspace`, `subActions`).
  - **Desktop (`>= 768px`):** existing 4-column grid with drag resize handles and width locks (pixel-identical).
  - **Mobile (`< 768px` or `?view=mobile`):**
    - `workspace` fills the viewport (`min-w-0 flex-1`, `100dvh`, safe-area padding).
    - `moduleColumn` renders as a bottom navigation bar (`ActivityRail` with `orientation="horizontal"` — scrollable module icons, Settings gear, Customize popover opening upward, `>= 44px` touch targets).
    - `nav` renders as an accessible left slide-over drawer (`Escape`/backdrop closes; auto-opens on mobile when no thread is selected; auto-closes on thread/section selection).
    - `subActions` (`RightPanel`: files, diffs, terminal PTYs, live Playwright browser via existing `LiveAgentBrowser` fallback when `!getDesktopBridge()`, context, MCP overrides) renders as an accessible right slide-over sheet.
- **Minimal mobile-only pieces retained:**
  - `/pair` route (`PairScreen.tsx`)
  - `Settings → Mobile Connect` (`MobileConnectSection.tsx`), extended with a **"This Device"** card (push toggle, Test Mobile Push, Unpair, Switch to Desktop) when opened from a paired remote phone (`403` on desktop-admin endpoints degrades calmly to this view instead of an error).
  - `ThreadNotificationSelect.tsx`, `manifest.webmanifest`, `sw.js`, PNG icons, `lib/mobile.ts`, `lib/mobileApi.ts`.
- **Unified auth & deep links:**
  - `apps/console/src/api.ts` sets `credentials: "same-origin"` and exposes a single `setUnauthorizedHandler` for HTTP `401` (exempting `/api/mobile/pair` and `/api/mobile/unpair`).
  - `useWorkspace.ts` and `useThreadSession.ts` stop reconnecting and fire `onUnauthorized` on WS close code `4001`.
  - `App.tsx` handles `/threads/:id` initial deep-link, `popstate`, `history.pushState`, and Service Worker `nc_navigate` messages (sanitizing against `//` and `/\`), plus sends `activity` with the real viewport channel (`"mobile"` vs `"desktop"`).
- **Security invariant preserved:** Default device scopes stay least-privilege (`["chat", "permissions", "cancel"]`). Desktop/admin routes (`/api/mobile/devices`, `/api/mobile/pairing`, `/api/admin/db/*`, etc.) stay desktop-loopback-only unless an explicit opt-in `admin` scope is requested later.
- **CSS & touch hygiene:** `100dvh`, `env(safe-area-inset-*)`, `font-size: max(16px, 1rem)` on mobile inputs (prevents iOS Safari auto-zoom), and `md:`/`lg:` responsive stacking + `overflow-x-auto` in wide inner modules (`Git`, `Notes`, `Calendar`, `Usage`, `Vault`, `Dashboard`, `About`, `Settings`).

---

## 9. Addendum — Standalone Android APK (`apps/mobile` — Capacitor, bb-Connect Style)

Ship a real standalone installable Android `.apk` (`app.noodlecup.mobile`) sharing **100% of `apps/console/dist`** (zero duplicate UI code) that pairs with any Noodlecup host over Tailscale / Headscale / LAN.

### Architecture
- **New workspace:** `apps/mobile/` (`@noodlecup/mobile`) using `@capacitor/core`, `@capacitor/cli`, and `@capacitor/android`. `webDir: "../console/dist"`, `server.androidScheme: "https"`.
- **Single-codebase runtime seam (`apps/console/src/lib/mobileConnection.ts` + `.test.ts`):**
  - Detects native shell via `window.Capacitor?.isNativePlatform?.() === true` (zero `@capacitor/*` import inside `@noodlecup/console`).
  - **Web / PWA / Electron (`false`):** `resolveApiUrl(path)` returns `path`, `nativeAuthHeaders()` returns `{}`, `wsUrl()` stays same-origin (`HttpOnly` cookie unchanged).
  - **Capacitor Android (`true`):** stores `{ serverBaseUrl, deviceToken }` locally (note: encrypted Android Keystore storage plugin is a follow-up hardening item); `resolveApiUrl` prefixes valid `http(s)` `serverBaseUrl`; `api.ts` and `mobileApi.ts` attach `Authorization: Bearer <deviceToken>`; WebSocket connections mint a single-use 30s `?ticket=` via `POST /api/mobile/ws-ticket` (never puts the long-lived token in WS query strings).
- **Scoped CORS on `apps/server` (`security/http-guards.ts`):**
  - Never uses wildcard `*`. Reflects `Access-Control-Allow-Origin` and handles `OPTIONS` preflight **strictly** for origins explicitly configured in `NOODLECUP_ALLOWED_ORIGINS` (e.g. `https://localhost,capacitor://localhost`).
- **Native onboarding (`PairScreen.tsx`):**
  - When `isCapacitorNative()` is `true`, renders a **Host Server URL** input (prefilled if saved) and accepts pasting a full `https://<host>/pair#code=...` link to fill both host URL and pairing secret in one step. On success, saves `{ serverBaseUrl, deviceToken }` and enters `/` (`App`). Shows an honest notice that Web Push (VAPID) is browser-only while live WS alerts work in-app.
  - When `isCapacitorNative()` is `true` and unconfigured (`!serverBaseUrl || !deviceToken`), `main.tsx` routes straight to `/pair` before any network call.
- **Unpairing:** `MobileConnectSection` clears native connection state (`clearNativeConnection()`) before navigating back to `/pair`.
- **Build output:** `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` built locally with JDK 17 + `ANDROID_HOME=/home/hameed/Android/Sdk` and Noodlecup launcher icons generated from `apps/console/public/icon-512.png`.
- **Follow-ups (explicitly deferred):** Android Keystore encrypted token storage, camera QR barcode scanner plugin, native FCM/UnifiedPush background notifications, release signing key / Play Store packaging.


