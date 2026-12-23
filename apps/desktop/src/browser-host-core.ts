/**
 * Pure, Node-testable core helpers for the Electron BrowserHost.
 * Zero Electron imports so vitest runs without launching Electron.
 */
import { evaluateUrl, normalizeNavigationUrl } from "@noodlecup/browser";
import type { BrowserPolicy } from "@noodlecup/domain";
import type { AppShortcut, DesktopRect, ViewportMode } from "./desktop-types.js";

export const MAX_WARM_VIEWS = 6;
export const MOBILE_VIEWPORT = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
} as const;

/** Access-ordered Map: `get`/`touch` refresh recency, `set` returns evicted entries. */
export class LruMap<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new Error("LruMap max must be a positive integer");
  }

  get size(): number {
    return this.map.size;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  /** Read without touching recency. */
  peek(key: K): V | undefined {
    return this.map.get(key);
  }

  /** Read and mark most-recently-used. */
  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  touch(key: K): boolean {
    const value = this.map.get(key);
    if (value === undefined) return false;
    this.map.delete(key);
    this.map.set(key, value);
    return true;
  }

  /** Insert/update and return the entries evicted to stay within capacity. */
  set(key: K, value: V): Array<[K, V]> {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    const evicted: Array<[K, V]> = [];
    while (this.map.size > this.max) {
      const oldest = this.map.entries().next();
      if (oldest.done) break;
      const [oldKey, oldValue] = oldest.value;
      this.map.delete(oldKey);
      evicted.push([oldKey, oldValue]);
    }
    return evicted;
  }

  delete(key: K): V | undefined {
    const value = this.map.get(key);
    this.map.delete(key);
    return value;
  }

  clear(): V[] {
    const values = Array.from(this.map.values());
    this.map.clear();
    return values;
  }

  keys(): K[] {
    return Array.from(this.map.keys());
  }

  /** Least-recently-used key (or null when empty). */
  oldestKey(): K | null {
    const first = this.map.keys().next();
    return first.done ? null : first.value;
  }
}

const roundDimension = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

/**
 * Resolve the native view bounds in window-content CSS pixels:
 * - desktop/mobile use the HTML slot rect sent by the renderer,
 * - fullscreen ignores the slot and fills the whole content area.
 */
export function computeViewBounds(
  mode: ViewportMode,
  slot: DesktopRect | null,
  contentSize: { width: number; height: number },
): DesktopRect | null {
  if (mode === "fullscreen") {
    return {
      x: 0,
      y: 0,
      width: roundDimension(contentSize.width),
      height: roundDimension(contentSize.height),
    };
  }
  if (!slot) return null;
  return {
    x: Number.isFinite(slot.x) ? Math.round(slot.x) : 0,
    y: Number.isFinite(slot.y) ? Math.round(slot.y) : 0,
    width: roundDimension(slot.width),
    height: roundDimension(slot.height),
  };
}

/** CDP emulation payload for the mobile viewport preset (390×844 @2x + touch). */
export function mobileEmulationParams(): {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  screenWidth: number;
  screenHeight: number;
} {
  return {
    width: MOBILE_VIEWPORT.width,
    height: MOBILE_VIEWPORT.height,
    deviceScaleFactor: MOBILE_VIEWPORT.deviceScaleFactor,
    mobile: MOBILE_VIEWPORT.mobile,
    screenWidth: MOBILE_VIEWPORT.width,
    screenHeight: MOBILE_VIEWPORT.height,
  };
}

/**
 * Normalize a user/model supplied login partition name into an Electron
 * persistent partition: `persist:noodlecup-<safe>` (or preserved `persist:*`).
 */
export function normalizePartition(raw?: string | null): string {
  const fallback = "persist:noodlecup-default";
  if (typeof raw !== "string") return fallback;
  let value = raw.trim();
  if (!value) return fallback;
  if (value.startsWith("persist:")) value = value.slice("persist:".length);
  const safe = value
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "")
    .slice(0, 80);
  const segment = safe || "default";
  return `persist:noodlecup-${segment}`;
}

/** Display label for a partition selector (strips the persist namespace). */
export function partitionLabel(partition: string): string {
  const stripped = partition.startsWith("persist:") ? partition.slice("persist:".length) : partition;
  return stripped.startsWith("noodlecup-") ? stripped.slice("noodlecup-".length) : stripped;
}

export interface NavigationGuardResult {
  ok: boolean;
  url?: string;
  error?: string;
  code?: string;
}

/**
 * SSRF/scheme guard for native WebContentsView navigation. Uses the shared
 * `normalizeNavigationUrl` + `evaluateUrl` policy engine. Desktop human
 * browsing opts loopback/private networks in by default so localhost dev
 * servers work; cloud metadata + dangerous schemes stay blocked, and an
 * explicit policy (deniedDomains, allowLoopback: false) still wins.
 */
export function guardNavigationUrl(raw: string, policy: BrowserPolicy = {}): NavigationGuardResult {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return { ok: false, error: "Enter a URL.", code: "invalid_url" };
  if (trimmed === "about:blank") return { ok: true, url: trimmed };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, error: "URL contains invalid characters.", code: "invalid_url" };
  const normalized = normalizeNavigationUrl(trimmed);
  const decision = evaluateUrl(normalized, {
    allowLoopback: true,
    allowPrivateNetworks: true,
    ...policy,
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.reason, code: decision.code };
  }
  if (decision.url.protocol === "http:" || decision.url.protocol === "https:") {
    return { ok: true, url: decision.url.toString() };
  }
  return { ok: false, error: `Blocked URL scheme: ${decision.url.protocol}`, code: "blocked_scheme" };
}

export interface ShortcutInputLike {
  type?: string;
  key?: string;
  control?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/**
 * Map global IDE shortcuts (Ctrl/Cmd+B, Ctrl/Cmd+J, Ctrl/Cmd+1..5) to
 * canonical ids that the renderer can dispatch. Returns null for everything
 * else so page editing keys pass through untouched.
 */
export function matchAppShortcut(input: ShortcutInputLike): AppShortcut | null {
  if (input.type !== "keyDown") return null;
  if (!(input.control || input.meta) || input.alt) return null;
  const key = (input.key ?? "").toLowerCase();
  if (key === "b") return "toggle-sidebar";
  if (key === "j") return "toggle-right-panel";
  if (/^[1-5]$/.test(key)) return `module-${key}` as AppShortcut;
  return null;
}
