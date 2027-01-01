# Blueprint: Native Android Keystore Secure Storage (`app.noodlecup.companion`)

Status: implemented on `main` (working tree only, no commit/push per instructions).
Physical-device kill/reboot verification is still pending (see §8).

## 1. Goal

`RelayClient`'s default secure storage must survive full app kills and reboots
on Android, so `IDENTITY_PRIVATE_JWK_KEY` (identity private JWK) and
`PENDING_PAIR_CODE_KEY` (one-time pair code) persist. Before this change the
default was `InMemorySecureStorage` — never persisted. This replaces the
README's "physical-device plugin spike" placeholder with a first-party plugin.

## 2. Threat model & security contract

Assets: identity private JWK, one-time pair code.

| Threat | Mitigation |
|---|---|
| Other app / compromised process reading app-private files | Values are stored only as ciphertext wrapped under a non-exportable `AndroidKeyStore` AES-256-GCM key; the plaintext never touches disk. |
| Cloud backup / device-to-device migration restoring dead ciphertext | `android:allowBackup="false"` — Keystore keys never migrate, so restored envelopes would be permanently undecryptable. We refuse that state entirely. |
| Secrets leaking via logs | Values are never logged; exception messages contain the storage key name and exception class only, never values. `keys()` returns key names (non-secret identifiers), never values. |
| Plaintext downgrade | None exists: `get` decrypts or explicitly rejects. There is no plaintext fallback path and no silent `null` on corruption. |

Contract:

- Wrapping key: `AndroidKeyStore` provider, alias
  `app.noodlecup.companion.secure_storage`, AES-256 (`setKeySize(256)`),
  `PURPOSE_ENCRYPT | PURPOSE_DECRYPT`, `BLOCK_MODE_GCM`,
  `ENCRYPTION_PADDING_NONE`, `setRandomizedEncryptionRequired(true)`
  (fresh platform-RNG 12-byte IV per write). No user-auth/biometric gate
  (key usable while the device is unlocked).
- Stored envelope (app-private `SharedPreferences`
  `noodlecup_secure_storage`): `v1:<base64(iv)>:<base64(ciphertext+GCM tag)>`
  with RFC-4648 base64. Versioned so a future format change is detectable.
- All operations synchronized on a dedicated plugin lock; writes use
  `SharedPreferences.commit()` with the boolean result checked.
- Non-secret metadata (deviceId, relay/room, pinned host pub, paired flag)
  stays in `MetaStorage`/`localStorage` — unchanged.

## 3. API contract (mirrors `SecureStorageAdapter`)

| TS adapter | Native `@PluginMethod` | Native result |
|---|---|---|
| `get(key)` | `get({ key })` | `{ value: string \| null }` — explicit `null` when absent |
| `set(key, value)` | `set({ key, value })` | resolves, or rejects |
| `delete(key)` | `delete({ key })` | resolves (idempotent), or rejects |
| `keys()` | `keys()` | `{ keys: string[] }` — names only |
| `clear()` | `clear()` | resolves, or rejects |

Error codes (`call.reject(message, code)`):

| Code | When |
|---|---|
| `invalid_argument` | missing/empty `key`, or missing `value` for `set` |
| `keystore_error` | Keystore unavailable/unusable, wrapping key missing or wrong type, encryption/key-generation failure, invalid IV |
| `decryption_failed` | malformed or wrong-version envelope, bad base64, IV ≠ 12 bytes, ciphertext < 16 bytes (GCM tag), `AEADBadTagException`, `KeyPermanentlyInvalidatedException`, any decrypt-time `GeneralSecurityException` |
| `storage_write_failed` | `SharedPreferences.commit()` returned `false` |

The decrypt path never generates a key (`loadExistingKey` only) — a missing
keystore key with ciphertext present is a hard `keystore_error`, never a
silently regenerated key (which would masquerade as fresh/empty data).

## 4. `minSdkVersion` 22 → 23 justification

`KeyGenParameterSpec` and AndroidKeyStore AES-GCM secret-key generation
require API 23 (Marshmallow). API 22 has no AndroidKeyStore secret-key
generation; supporting it would require a plaintext or software-key fallback,
violating the threat model. Capacitor 6 itself targets API 22+, so this costs
only pre-Marshmallow devices.

## 5. Corruption & invalidation handling

- Envelope not `<version>:<iv>:<ct>` (wrong part count), unknown version,
  undecodable base64, IV ≠ 12 bytes, ciphertext < 16 bytes → `decryption_failed`.
- `AEADBadTagException` (tampered ciphertext or wrong key) → `decryption_failed`.
- `KeyPermanentlyInvalidatedException` (subclass of `InvalidKeyException`,
  covered by the decrypt-path catch) → `decryption_failed`.
- Keystore alias missing/unusable while ciphertext exists → `keystore_error`.
- All rejects are explicit; the TS adapter never catches or downgrades them.

## 6. Backup exclusion

`android:allowBackup="false"` in `AndroidManifest.xml` disables Auto Backup
and device transfer of the ciphertext. Rationale in §2. (Keystore keys are
hardware-bound and non-exportable; any backup of the envelope alone is
unrecoverable.)

## 7. File map

| File | Change |
|---|---|
| `docs/mobile-android-keystore-blueprint.md` | this file |
| `apps/noodlecup-mobile/android/app/src/main/java/app/noodlecup/companion/KeystoreStorageEnvelope.java` | new — pure-Java envelope codec + key validation; Base64 encoder/decoder injected (prod: `android.util.Base64`, JUnit: `java.util.Base64`) so it has zero Android deps and runs without Robolectric |
| `apps/noodlecup-mobile/android/app/src/main/java/app/noodlecup/companion/KeystoreStoragePlugin.java` | new — `@CapacitorPlugin(name = "KeystoreStorage")` |
| `apps/noodlecup-mobile/android/app/src/main/java/app/noodlecup/companion/MainActivity.java` | `registerPlugin(KeystoreStoragePlugin.class)` in `onCreate` **before** `super.onCreate` |
| `apps/noodlecup-mobile/android/variables.gradle` | `minSdkVersion 22 → 23` |
| `apps/noodlecup-mobile/android/app/src/main/AndroidManifest.xml` | `android:allowBackup="false"` |
| `apps/noodlecup-mobile/android/app/src/test/java/app/noodlecup/companion/KeystoreStorageEnvelopeTest.java` | new — pure JUnit envelope tests |
| `apps/noodlecup-mobile/src/transport/secureStorage.ts` | `KeystoreStoragePlugin` interface, `CapacitorKeystoreSecureStorage`, `createDefaultSecureStorage()` |
| `apps/noodlecup-mobile/src/transport/relayClient.ts` | default `secureStorage` becomes `createDefaultSecureStorage()` |
| `apps/noodlecup-mobile/src/transport/secureStorage.test.ts` | new — Vitest adapter tests |
| `apps/noodlecup-mobile/README.md` | honest secure-storage status |

## 8. Test plan

- **Java (pure JUnit, `testDebugUnitTest`):** envelope roundtrip (`v1:` prefix,
  part count, byte-exact IV/ciphertext), wrong version, wrong part count,
  invalid base64, short IV, short ciphertext, null envelope, empty/blank/null
  key rejection, valid key acceptance.
- **TS (Vitest, `@capacitor/core` mocked):** all five methods delegate to the
  native plugin with exact args; `undefined` → `null` (get) and `undefined` →
  `[]` (keys) normalization; rejections propagate unswallowed;
  `createDefaultSecureStorage()` returns the Capacitor adapter only for
  native Android (`registerPlugin("KeystoreStorage")`), `InMemorySecureStorage`
  otherwise (web, native iOS).
- **Manual (pending, physical device `adb-5fbb7718-hdImOe`):** pair → kill app
  → relaunch → identity persists; reboot → persists; clear app data → fresh
  identity (Keystore wiped with app data).
