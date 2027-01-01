/**
 * Secure-storage seam for private identity material.
 *
 * SECURITY CONTRACT: private identity keys (JWK) and the one-time `pairCode`
 * must NEVER be written to plain `localStorage`.
 *
 * On native Android the default is the bundled first-party `KeystoreStorage`
 * Capacitor plugin (`android/app/src/main/java/app/noodlecup/companion/
 * KeystoreStoragePlugin.java`): values are wrapped with an AndroidKeyStore
 * AES-256-GCM key and stored as `v1:<iv>:<ciphertext+tag>` envelopes in
 * app-private SharedPreferences — see docs/mobile-android-keystore-blueprint.md.
 * Everywhere else the default adapter is IN-MEMORY only (dev/tests/web).
 *
 * Non-secret metadata (deviceId, relay/room, pinned public host key, paired
 * flag) uses the separate `MetaStorage` and may live in `localStorage`.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";

export interface SecureStorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys currently held (never values) — for diagnostics/tests. */
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export const IDENTITY_PRIVATE_JWK_KEY = "noodlecup-mobile:identity-private-jwk";
export const PENDING_PAIR_CODE_KEY = "noodlecup-mobile:pending-pair-code";

/** Dev/test fallback: memory only, explicitly not persistent. */
export class InMemorySecureStorage implements SecureStorageAdapter {
  private readonly map = new Map<string, string>();
  async get(key: string): Promise<string | null> { return this.map.get(key) ?? null; }
  async set(key: string, value: string): Promise<void> { this.map.set(key, value); }
  async delete(key: string): Promise<void> { this.map.delete(key); }
  async keys(): Promise<string[]> { return [...this.map.keys()]; }
  async clear(): Promise<void> { this.map.clear(); }
}

/**
 * Shape of the native `KeystoreStorage` Capacitor plugin (Android:
 * `KeystoreStoragePlugin.java`). Rejections from the native side carry a
 * Capacitor error code (`invalid_argument`, `keystore_error`,
 * `decryption_failed`, `storage_write_failed`) and MUST propagate unswallowed.
 */
export interface KeystoreStoragePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  delete(options: { key: string }): Promise<void>;
  /** Key names only — never values. */
  keys(): Promise<{ keys: string[] }>;
  clear(): Promise<void>;
}

/**
 * `SecureStorageAdapter` backed by the native Android Keystore plugin.
 * The plugin instance is injectable for unit tests; production resolves it
 * through `registerPlugin("KeystoreStorage")` (registered in MainActivity).
 * Normalizes absent native fields; never catches native rejections.
 */
export class CapacitorKeystoreSecureStorage implements SecureStorageAdapter {
  private readonly plugin: KeystoreStoragePlugin;

  constructor(plugin?: KeystoreStoragePlugin) {
    this.plugin = plugin ?? registerPlugin<KeystoreStoragePlugin>("KeystoreStorage");
  }

  async get(key: string): Promise<string | null> {
    const { value } = await this.plugin.get({ key });
    return value ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.plugin.set({ key, value });
  }

  async delete(key: string): Promise<void> {
    await this.plugin.delete({ key });
  }

  async keys(): Promise<string[]> {
    const { keys } = await this.plugin.keys();
    return keys ?? [];
  }

  async clear(): Promise<void> {
    await this.plugin.clear();
  }
}

/**
 * Default adapter for `RelayClient`: Keystore-backed inside the native Android
 * shell, in-memory elsewhere (web preview, tests, non-Android platforms).
 */
export function createDefaultSecureStorage(): SecureStorageAdapter {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android"
    ? new CapacitorKeystoreSecureStorage()
    : new InMemorySecureStorage();
}

/** Keys that must never be persisted through MetaStorage. */
const FORBIDDEN_META_KEYS = new Set([IDENTITY_PRIVATE_JWK_KEY, PENDING_PAIR_CODE_KEY, "pairCode", "privateKey", "token", "secret"]);

export interface MetaStorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** localStorage-backed NON-SECRET metadata (deviceId, relay, room, hostPub, paired). */
export function createLocalMetaStorage(): MetaStorageAdapter {
  const store: Storage | null = typeof localStorage !== "undefined" ? localStorage : null;
  return {
    get(key) { return store?.getItem(key) ?? null; },
    set(key, value) {
      if (FORBIDDEN_META_KEYS.has(key) || /paircode|privatekey/i.test(key)) {
        throw new Error(`refusing to store secret "${key}" in plain metadata storage`);
      }
      store?.setItem(key, value);
    },
    remove(key) { store?.removeItem(key); },
  };
}

/** In-memory meta storage for tests/SSR. */
export function createMemoryMetaStorage(): MetaStorageAdapter {
  const map = new Map<string, string>();
  return {
    get(key) { return map.get(key) ?? null; },
    set(key, value) {
      if (FORBIDDEN_META_KEYS.has(key) || /paircode|privatekey/i.test(key)) {
        throw new Error(`refusing to store secret "${key}" in plain metadata storage`);
      }
      map.set(key, value);
    },
    remove(key) { map.delete(key); },
  };
}
