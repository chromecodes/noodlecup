# Mobile In-App QR Scanner Blueprint

> **Status:** **Implemented — CI verification complete (see §7): build ✓, typecheck ✓, 90/90 console test files & 1,121/1,121 tests ✓, debug APK ✓.** Physical camera scanning on the OnePlus Nord N10 5G is pending the user installing the rebuilt APK post-merge.
> **Date:** 2026-12-31
> **Scope:** In-app camera QR scanner for the mobile Pair Screen (`/pair`) + Android Capacitor shell. Closes the "camera QR barcode scanner plugin" follow-up explicitly deferred in `docs/mobile-connect-blueprint.md` §Deferred — implemented **in-app with web APIs**, zero native plugin. Zero DB migrations, zero server changes, zero held-branch touches (`mobile` @ `c2cf985`, `e4d1c47` untouched), zero overlap with unmerged `27bbee0`.

## 1. Problem & Goal

Desktop **Settings → Mobile Connect** renders a pairing QR (`${origin}/pair#code=${secret}`, 5-min TTL, single-use). Today phone users must manually retype the host URL + paste/scan-elsewhere the code. Goal: a **"Scan QR Code"** button on `PairScreen` that opens an in-app camera viewfinder (native Android APK **and** mobile browsers/PWAs), decodes the QR entirely on-device, and fills `serverUrl` + `qrCode` — then the user reviews the device name and taps **Pair Device**. Graceful fallback (file/photo picker) when camera access is denied, unavailable, or the context is insecure.

## 2. Strict File Scope (zero overlap with `27bbee0`)

| File | Action | Responsibility |
|---|---|---|
| `docs/mobile-qr-scanner-blueprint.md` | Create | This document. |
| `apps/console/src/lib/qrScanner.ts` | Create | Pure helpers: `resolveScannedPairingPayload()`, `decodeImageDataQr()` (lazy `jsqr`), native `BarcodeDetector` feature-check + detect wrapper. |
| `apps/console/src/lib/qrScanner.test.ts` | Create | Vitest coverage incl. **real synthetic QR decode** via already-installed `qrcode`. |
| `apps/console/src/components/mobile/QrScannerDialog.tsx` | Create | Accessible dialog: live camera viewfinder, throttled scan loop, photo fallback, guaranteed teardown. |
| `apps/console/src/components/mobile/PairScreen.tsx` | Modify | Add **Scan QR Code** button (visible in native APK + browsers), `onDetected` wiring, auto-focus Pair Device. All existing URL/PIN/name flows intact. |
| `apps/console/package.json` + `pnpm-lock.yaml` | Modify | Add **`jsqr@^1.4.0`** (Apache-2.0, verified in `node_modules/jsqr/package.json` after install). |
| `apps/mobile/android/app/src/main/AndroidManifest.xml` | Modify | `<uses-permission android:name="android.permission.CAMERA"/>` + `<uses-feature android:name="android.hardware.camera" android:required="false"/>`. |
| `apps/mobile/android/app/src/main/java/app/noodlecup/mobile/MainActivity.java` | **No change** | Inspected: plain `BridgeActivity` subclass. Capacitor 6's `BridgeWebChromeClient.onPermissionRequest` (verified in `node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java` L106–131) already maps `android.webkit.resource.VIDEO_CAPTURE` → `Manifest.permission.CAMERA` via `RequestMultiplePermissions` launcher and grants/denies the web `PermissionRequest`. Adding Java handling would **duplicate** Capacitor — forbidden by no-duplication rule. |

**Explicitly NOT touched:** `packages/**`, `apps/server/**`, `apps/desktop/**`, `apps/web/**`, `apps/mobile/**` beyond the manifest, held branches. No push, no merge.

## 3. Pure Helpers — `qrScanner.ts`

### 3.1 `resolveScannedPairingPayload(rawText, options?)`

`options: { allowCodeOnly?: boolean }` (default `false`). Returns
`{ ok: true, serverBaseUrl: string | null, code: string } | { ok: false, error: string }`.

Pipeline (zero duplicated URL/code parsing — reuses `parsePairingInput`, `parsePairCodeFromHash` via it, `normalizeServerBaseUrl`, `normalizePairPath`, `isInsecureRemoteContext`):

1. Empty/whitespace → honest error.
2. **Not a parseable URL** → code-only branch: accepted only when `allowCodeOnly` **and** text matches the pairing-secret shape `/^[A-Za-z0-9_-]{24,128}$/` (server secrets are `randomToken(24)` → 32-char base64url; bounds reject junk words and 6-digit PINs, which stay manual-entry). `allowCodeOnly` is passed `!isCapacitorNative()` by `PairScreen`: on web/PWA the current origin **is** the server so a bare code is meaningful; inside the APK a code without a host is unpairable.
3. **URL branch** — `parsePairingInput(raw)`:
   - `serverBaseUrl === null` → rejects `javascript:`, `data:`, `ftp:`, credentialed URLs → "not a Noodlecup pairing link".
   - **Scheme policy:** `https:` accepted on any host; `http:` accepted **only on loopback** (`localhost`/`127.0.0.1`/`::1` — reuses exported `isInsecureRemoteContext` so the loopback set has one source of truth). Non-loopback `http:` → honest error pointing at HTTPS (Tailscale) or the paste flow. Rationale: auto-filling a remote plain-HTTP host from a scanned QR is a MITM surface; the paste flow (unchanged) remains the explicit LAN-http escape hatch with its existing warning banner.
   - **Path policy:** requires `/pair` or `/pair/` via `normalizePairPath` — matches the server generator exactly (`apps/server/src/runtime/mobile-auth.ts`: `qrUrl = ${origin}/pair#code=${secret}`), rejecting look-alike phishing links.
   - **Code extraction:** `parsePairingInput`'s `#code=` result (which delegates to `parsePairCodeFromHash`); if absent, a minimal `?code=` search-param fallback (the spec'd fallback; `parsePairingInput` has no query support, so this is additive, not duplicated). Missing code → honest "regenerate" error.
4. Never logs codes/tokens; errors are human-readable, never contain the scanned text.

### 3.2 `decodeImageDataQr(image)`

Structural input `{ data: Uint8ClampedArray; width; height }` (testable in Node without `ImageData`). **Lazy** `await import("jsqr")` → own Vite chunk, stays out of the desktop main bundle. `inversionAttempts: "dontInvert"` (doubles cost otherwise). Returns decoded text or `null`.

### 3.3 Native `BarcodeDetector`

`supportsNativeQrDetection()` — clean feature check (`typeof globalThis.BarcodeDetector === "function"`; Safari/Firefox lack it). `createNativeQrDetector(): NativeQrDetector | null` — constructs `new BarcodeDetector({ formats: ["qr_code"] })` once per scanner session (null when unsupported or construction throws). `detect(source)` returns `{ text, failed }` and never throws; after the first native error the instance stays `failed: true` so the dialog permanently downgrades to `jsqr` instead of paying double work per frame. Healthy native hits skip `jsqr` entirely.

## 4. `QrScannerDialog.tsx`

Controlled `<Dialog open onOpenChange>` (Base-UI primitive, same pattern as `ToolRow.tsx`). Props: `open`, `onOpenChange`, `onDetected(payload)`, `allowCodeOnly`.

- **Camera start (on open only — never on mount, no camera prompt in Electron/desktop web):** guard `window.isSecureContext` (Capacitor `https://localhost` qualifies; plain-HTTP LAN web does not → immediate honest Alert + fallback). `getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })`. Errors mapped honestly: `NotAllowedError` → permission denied; `NotFoundError`/`NotReadableError`/`OverconstrainedError` → no usable camera; else generic. All → `Alert` + **photo fallback**.
- **Scan loop:** `setTimeout` ~130 ms; draw video frame to hidden canvas capped at ~512 px max dimension; `getImageData`; native `BarcodeDetector` first when supported, else lazy `jsqr`. Decoded text → `resolveScannedPairingPayload(text, { allowCodeOnly })`; invalid QR → inline honest error, **keeps scanning** (user may have pointed at the wrong code).
- **On valid payload:** stop camera → `onDetected` → close. Never auto-pairs; `PairScreen` shows the existing green **Pairing code detected** badge and auto-focuses **Pair Device**.
- **Photo fallback:** `<input type="file" accept="image/*" capture="environment">` → `createImageBitmap` → canvas (capped ~1600 px) → same `decodeImageDataQr` + `resolveScannedPairingPayload` path.
- **Teardown guarantee:** single `stopAll()` (cancel timer, stop **every** `MediaStream` track, clear `srcObject`) runs on close/Escape/unmount via effect cleanup + `open` transition; a `generationRef` token makes late async results (getUserMedia resolution after close) no-ops. Camera is never left active in the background.
- **Styling:** token-only (`var(--primary)`, `var(--border)`, `var(--surface-raised)`, …), zero hex/rgb/hsl, zero native `<select>`, zero `window.confirm`; reuses `Dialog`, `Button`, `Alert`, `Badge`; `lucide-react` monochrome icons; viewfinder corner brackets via token borders; status line "Point camera at the QR code in Settings → Mobile Connect"; Cancel button.

## 5. `PairScreen.tsx` Wiring

- **Scan QR Code** button at top of the pair form (full width, `QrCode` icon, secondary variant) — rendered for **both** native APK and web/PWA, above Host Server URL / PIN fields.
- `handleScanDetected`: close dialog → `setServerUrl` (when payload carries an origin) → `setQrCode` → clear `pin` + `error` → auto-focus the submit button (effect-keyed flag, `id="nc-pair-submit"`).
- Untouched: `#code=` hash capture + URL scrub on mount, `handleServerUrlChange`/`handlePinChange` paste parsing, native server-URL validation, push opt-in gesture, `NOODLECUP_ALLOWED_ORIGINS` tip (kept concise at the existing spot), paired-device card.

## 6. Android Manifest

`<uses-permission android:name="android.permission.CAMERA"/>` + `<uses-feature android:name="android.hardware.camera" android:required="false"/>` (app remains installable camera-less). `usesCleartextTraffic="false"` and `androidScheme: "https"` unchanged — `getUserMedia` runs in the secure `https://localhost` context. **`MainActivity.java` unchanged** (§2 verification).

## 7. Verification Plan & Results

1. `pnpm install` → license audit `node_modules/jsqr/package.json` = Apache-2.0; jsqr ships own `dist/index.d.ts` (no `@types` needed).
2. `pnpm -r build` → exit 0; confirm `jsqr` lands in its own lazy chunk (grep `apps/console/dist/assets`), not the entry chunk.
3. `pnpm -r typecheck` → exit 0.
4. `pnpm vitest run apps/console` → all green, incl. `qrScanner.test.ts`: valid URL+hash, `?code=` fallback, non-pairing path, `javascript:`/`data:` rejection, HTTP loopback vs non-loopback policy, code-only vs native mode, junk/PIN rejection, empty input, and **real synthetic QR decode** (`qrcode` matrix → pure-JS RGBA raster with quiet zone → `decodeImageDataQr` → exact round-trip).
5. `pnpm --filter @noodlecup/mobile run build:android` → exit 0 (APK path + size reported; **no** `adb install`).
6. Static audit on touched files: zero hex/rgb/hsl, zero `<select`, zero `window.confirm`, zero SQL, zero secrets.
7. Single clean commit; `git status -s` empty. **Honest note:** physical camera scanning on the OnePlus Nord N10 5G can only be validated after the user installs the rebuilt APK post-merge — CI/device-loop verification here is build+unit-level only.

### Results (verified in this worktree, branch `t3/add-in-app-qr-scanner-to-mobile`)

1. **License audit:** `node_modules/.pnpm/jsqr@1.4.0/node_modules/jsqr/package.json` → `license: Apache-2.0` ✓ (ships own `dist/index.d.ts`; no `@types` package needed). Lockfile updated by `pnpm install`.
2. **`pnpm -r build`** → exit 0. `jsqr` lands in its own lazy chunk `apps/console/dist/assets/jsQR-sdsuqCrr.js` (129,923 B); the entry chunk contains only the dynamic-import call site — zero jsqr library internals (verified by grep for finder-pattern/alignment markers) → desktop main bundle not bloated.
3. **`pnpm -r typecheck`** → exit 0 (all 12 workspaces).
4. **`pnpm vitest run apps/console`** → **90/90 test files, 1,121/1,121 tests passed**, including 18 new `qrScanner.test.ts` cases: valid HTTPS URL+hash, loopback HTTP (localhost/127.0.0.1/`[::1]`), non-loopback HTTP rejection, wrong-path/missing-code/non-pairing URL rejection, `javascript:`/`data:` rejection, `?code=` fallback, percent-encoded hash codes, empty/non-string input, code-only vs native mode, junk/PIN rejection, no-echo of scanned content, blank/noise pixels → `null`, native-detector seam (absent/mock-success/ctor-throws/permanent-downgrade), and **two real synthetic QR round-trips** (`qrcode` matrix → pure-JS RGBA raster with quiet zone → `decodeImageDataQr` → exact string).
5. **`pnpm --filter @noodlecup/mobile run build:android`** → exit 0 (BUILD SUCCESSFUL, 82 tasks). APK: `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` — **11,013,792 bytes (~10.5 MiB)**. `aapt2 dump permissions` on the built APK confirms `android.permission.CAMERA` merged alongside `INTERNET`. `MainActivity.java` unchanged (Capacitor 6 forwards CAMERA — §2). No `adb install` run.
6. **Static audit** on all touched `.ts`/`.tsx` + manifest: zero hex/rgb/hsl colors, zero native `<select>`, zero `window.confirm`, zero SQL, zero real secrets (the single grep hit is a fake test fixture asserting scanned text never leaks into error messages).
7. **Scope audit:** `git status` shows only the 8 in-scope files (blueprint, `qrScanner.ts`/`.test.ts`, `QrScannerDialog.tsx`, `PairScreen.tsx`, console `package.json`, `pnpm-lock.yaml`, `AndroidManifest.xml`); generated Capacitor assets and APKs are gitignored. No push, no merge, held branches untouched.
8. **Honest limitation:** camera permission UX, `getUserMedia` behavior in the Capacitor `https://localhost` WebView, and real-world QR decode on the OnePlus Nord N10 5G cannot be exercised in this environment — they require the user to install this APK post-merge. Everything CI can verify (compile, unit logic, synthetic decode, manifest merge) is green.

## 8. Post-Install Fix — Camera Preview Mount Race (`videoRef.current === null`)
- **Symptom on device:** `QrScannerDialog` consistently showed *"The camera preview could not be rendered. Use the photo option below instead."* even after `getUserMedia()` succeeded.
- **Root cause:** `<video ref={videoRef} />` was conditionally mounted only when `phase === "scanning"`, while `start()` read `videoRef.current` while `phase` was still `"starting"`.
- **Fix:** Keep `<video ref={videoRef} />` mounted whenever `phase !== "unavailable"` (rendering the `"Requesting camera access…"` overlay until `phase === "scanning"`), and wait briefly via `requestAnimationFrame` if the dialog portal commits on the next frame before attaching `stream`.