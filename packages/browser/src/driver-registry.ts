import type { BrowserDriver, BrowserPolicy } from "./types.js";
import { ManagedCdpDriver, type ManagedDriverOptions } from "./managed-driver.js";

export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

export interface BrowserDriverRegistryOptions {
  /** Custom driver factory (tests can inject a fake driver). */
  createDriver?: (sessionKey: string) => BrowserDriver;
  /** Close idle drivers after this many ms; <= 0 disables idle eviction. */
  idleTimeoutMs?: number;
  /** Clock injection for tests. */
  now?: () => number;
  /** Policy passed to the default ManagedCdpDriver factory. */
  policy?: BrowserPolicy;
  /** Extra ManagedCdpDriver options used by the default factory. */
  driverOptions?: Partial<Omit<ManagedDriverOptions, "profileKey" | "policy">>;
}

interface RegistryEntry {
  driver: BrowserDriver;
  active: number;
  lastUsed: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Per-session lazy browser driver registry. Drivers are created on first use,
 * reused for subsequent calls, tracked while in-flight, and closed after the
 * idle timeout (or all at once via closeAll()).
 */
export class BrowserDriverRegistry {
  private readonly entries = new Map<string, RegistryEntry>();
  private readonly now: () => number;

  constructor(private readonly options: BrowserDriverRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  private create(sessionKey: string): BrowserDriver {
    if (this.options.createDriver) return this.options.createDriver(sessionKey);
    return new ManagedCdpDriver({
      ...this.options.driverOptions,
      profileKey: sessionKey,
      ...(this.options.policy ? { policy: this.options.policy } : {}),
    });
  }

  private scheduleIdle(sessionKey: string, entry: RegistryEntry): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.active > 0) return;
    const idleTimeoutMs = this.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return;
    entry.timer = setTimeout(() => {
      void this.evictEntry(sessionKey, entry);
    }, idleTimeoutMs);
    entry.timer.unref?.();
  }

  private async evictEntry(sessionKey: string, entry: RegistryEntry): Promise<void> {
    if (this.entries.get(sessionKey) !== entry) return;
    if (entry.active > 0) {
      this.scheduleIdle(sessionKey, entry);
      return;
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.entries.delete(sessionKey);
    try {
      await entry.driver.close();
    } catch {
      /* best-effort cleanup */
    }
  }

  /** Return the existing driver for a session or lazily create it. */
  acquire(sessionKey: string): BrowserDriver {
    let entry = this.entries.get(sessionKey);
    if (!entry) {
      entry = {
        driver: this.create(sessionKey),
        active: 0,
        lastUsed: this.now(),
        timer: null,
      };
      this.entries.set(sessionKey, entry);
    } else {
      entry.lastUsed = this.now();
    }
    this.scheduleIdle(sessionKey, entry);
    return entry.driver;
  }

  /**
   * Run an operation against a session driver while marking it active so the
   * idle timer never closes it mid-operation. Resets the idle timer afterwards.
   */
  async withDriver<T>(sessionKey: string, fn: (driver: BrowserDriver) => Promise<T> | T): Promise<T> {
    const driver = this.acquire(sessionKey);
    const entry = this.entries.get(sessionKey);
    if (!entry) throw new Error("driver registry entry disappeared");
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.active += 1;
    try {
      return await fn(driver);
    } finally {
      entry.active -= 1;
      entry.lastUsed = this.now();
      if (entry.active === 0 && this.entries.get(sessionKey) === entry) {
        this.scheduleIdle(sessionKey, entry);
      }
    }
  }

  /** Peek at an already-created driver without creating one. */
  get(sessionKey: string): BrowserDriver | undefined {
    return this.entries.get(sessionKey)?.driver;
  }

  has(sessionKey: string): boolean {
    return this.entries.has(sessionKey);
  }

  get size(): number {
    return this.entries.size;
  }

  sessionKeys(): string[] {
    return Array.from(this.entries.keys());
  }

  /** Close and remove one session driver. */
  async evict(sessionKey: string): Promise<void> {
    const entry = this.entries.get(sessionKey);
    if (!entry) return;
    this.entries.delete(sessionKey);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    try {
      await entry.driver.close();
    } catch {
      /* best-effort cleanup */
    }
  }

  /** Close every driver and clear pending idle timers. */
  async closeAll(): Promise<void> {
    const entries = Array.from(this.entries.entries());
    this.entries.clear();
    for (const [, entry] of entries) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    }
    await Promise.allSettled(entries.map(([, entry]) => Promise.resolve(entry.driver.close())));
  }
}
