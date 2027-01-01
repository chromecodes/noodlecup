# Noodlecup Mobile (`@noodlecup/noodlecup-mobile`)

Standalone Capacitor 6 companion app (`appId: app.noodlecup.companion`,
display name **Noodlecup Mobile**) — distinct from `apps/mobile`, which is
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

## Honest Phase 3 notes

- **Secure storage:** `src/transport/secureStorage.ts` defines the
  `SecureStorageAdapter` seam. The bundled default is **in-memory only**
  (dev/tests). Private identity keys (`pairCode` + private JWK) are never
  written to plain `localStorage`, but persistent Keystore-backed storage
  still needs the physical-device plugin spike before "pair once forever"
  can claim persistence across app kills in production.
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
