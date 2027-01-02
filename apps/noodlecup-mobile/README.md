# Noodlecup Lite (`@noodlecup/noodlecup-mobile`)

Standalone Capacitor 6 companion app (`appId: app.noodlecup.companion`,
display name **Noodlecup Lite** / `noodlecup-lite`) — distinct from the main
mobile app **Noodlecup** (`apps/mobile`, `app.noodlecup.mobile`), which is
untouched. Pure logic lives in `@noodlecup/mobile-core`; the E2EE wire
protocol lives in `@noodlecup/relay-protocol`.

## Run / build

```sh
pnpm --filter @noodlecup/noodlecup-mobile run dev            # Vite web preview
pnpm --filter @noodlecup/noodlecup-mobile run build          # web build -> dist/
pnpm --filter @noodlecup/noodlecup-mobile run typecheck
pnpm --filter @noodlecup/noodlecup-mobile run build:android  # cap sync + gradle assembleDebug
```

`cap add android` succeeded offline; the generated shell was kept and the
`CAMERA` permission added with `android.hardware.camera required="false"`
(matching `apps/mobile` conventions), so the app stays pairable via paste or
photo fallback on camera-less devices.

## UI design system

The companion UI follows `docs/noodlecup-mobile-ui-rework-blueprint.md`: strict
3-tone OKLCH zinc (`950` canvas / `900` raised / `850` recessed + soft white ink,
zero hardcoded hex anywhere), status color only via semantic tokens, custom
sheets instead of native `select`/`confirm`, ≥ 44 px tap targets, safe-area-aware
edge-to-edge chrome, frosted floating nav bar, skeleton shimmer, live status
pulse, GPU-composited press/view/sheet motion with strict
`prefers-reduced-motion` support, and `tabular-nums` for all numeric readouts
(quotas, RTT, SAS code, countdowns). Transport/pairing/security behavior is
untouched by the rework.

## Honest Phase 3 notes

- **Secure storage:** `src/transport/secureStorage.ts` defines the
  `SecureStorageAdapter` seam. On native Android the default is the bundled
  first-party `KeystoreStorage` Capacitor plugin
  (`android/.../KeystoreStoragePlugin.java`): values are wrapped with an
  AndroidKeyStore AES-256-GCM key (fresh random IV per write) and stored as
  `v1:<iv>:<ciphertext+tag>` envelopes in app-private SharedPreferences, so
  private identity keys (`pairCode` + private JWK) survive full app kills.
  `android:allowBackup="false"` prevents restoring unrecoverable
  Keystore-bound ciphertext; corruption rejects explicitly with
  `decryption_failed` / `keystore_error` (never a silent `null` or plaintext
  downgrade). `minSdkVersion` was raised 22 → 23 for Keystore AES-GCM.
  Web/dev still falls back to in-memory. Design + contract:
  `docs/mobile-android-keystore-blueprint.md`. **Pending:** physical-device
  verification (kill / reboot / clear-data) has not been run yet.
- **Host bridge (Phase 2, parallel):** RPC paths/events follow the blueprint
  (`/api/profiles`, `/api/threads`, `/api/notes`, `/api/tts/*`, ratings,
  fork/cancel/permissions). Event payload parsing is defensive
  (`src/lib/threadEvents.ts`) because the bridge's exact event envelope is
  Phase 2's to freeze.
- **TTS over relay:** explicit-tap only, cellular guard, honest
  "Kokoro is offline on the host" on 503. Audio arrives as base64 in the RPC
  body today; chunked Opus is Phase 4.
- **Push:** foreground-only. The Settings push row is disabled with
  "Coming in Phase 4" copy — no dead toggle pretending to work.
- **Console shims (post-merge):** `packages/mobile-core` extracted console
  pure helpers verbatim; console re-export shims land after the parallel
  console agent merges (this phase owns zero `apps/console/**` edits).
