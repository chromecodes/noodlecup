/**
 * Secure-storage seam for private identity material.
 *
 * SECURITY CONTRACT: private identity keys (JWK) and the one-time `pairCode`
 * must NEVER be written to plain `localStorage`. This interface is the seam
 * where the Android Keystore-backed Capacitor plugin plugs in.
 *
 * Honest Phase 3 status: no Keystore plugin is bundled yet (plugin selection
 * + license is a physical-device spike — see README). The default adapter
 * below is IN-MEMORY only: keys survive neither app kill nor reboot, so
 * production Android builds MUST inject a Keystore-backed adapter before
 * claiming "pair once forever" persistence. Non-secret metadata (deviceId,
 * relay/room, pinned public host key, paired flag) uses the separate
 * `MetaStorage` and may live in `localStorage`.
 */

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
