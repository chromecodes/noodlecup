/**
 * Bounded LRU cache for rendered Mermaid SVGs keyed by theme + source.
 * Keeps remounts (tab switches, scroll virtualization, history changes)
 * instant with zero "Drawing diagram…" flash and zero redundant renders.
 */

export type MermaidThemeKey = "dark" | "light";

export const MERMAID_CACHE_MAX_ENTRIES = 64;

export function mermaidCacheKey(theme: MermaidThemeKey, code: string): string {
  return `${theme}:${code}`;
}

export class MermaidSvgCache {
  private readonly entries = new Map<string, string>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = MERMAID_CACHE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries));
  }

  get(theme: MermaidThemeKey, code: string): string | null {
    const key = mermaidCacheKey(theme, code);
    const hit = this.entries.get(key);
    if (hit === undefined) return null;
    // Refresh recency (Map preserves insertion order).
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  set(theme: MermaidThemeKey, code: string, svg: string): void {
    const key = mermaidCacheKey(theme, code);
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, svg);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export const sharedMermaidSvgCache = new MermaidSvgCache();
