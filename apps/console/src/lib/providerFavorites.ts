/**
 * Client-only favorite models (blueprint `t3-provider-settings-ui-blueprint.md`
 * §5 P1-3, §8-Q2): persisted per browser under `noodlecup:provider-favorites`
 * — honest scope: per-browser, not per-server (server persistence is a P2
 * backend decision). The pure helpers below are shared by the Providers
 * detail catalog and the composer `ModelSelector` (zero duplication);
 * read/write follow the `prefs.ts` localStorage pattern.
 */

export const PROVIDER_FAVORITES_KEY = "noodlecup:provider-favorites";

/**
 * Stable favorites key: a wire model id, favorite for one provider/harness.
 * Both surfaces compute the same key space, so a model starred in Settings
 * reads as starred in the composer selector.
 */
export function providerFavoriteKey(harnessId: string, modelId: string): string {
  return `${harnessId}:${modelId}`;
}

export function isProviderFavorite(keys: readonly string[], key: string): boolean {
  return keys.includes(key);
}

/** Pure toggle: adds the key when missing, removes it when present. */
export function toggleProviderFavorite(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
}

/** Stable favorites-first sort — non-favorites keep their relative order. */
export function sortFavoritesFirst<T>(items: readonly T[], isFavorite: (item: T) => boolean): T[] {
  const favorites = items.filter(isFavorite);
  const rest = items.filter((item) => !isFavorite(item));
  return [...favorites, ...rest];
}

export function readProviderFavorites(): string[] {
  try {
    const raw = localStorage.getItem(PROVIDER_FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function writeProviderFavorites(keys: readonly string[]): void {
  try {
    localStorage.setItem(PROVIDER_FAVORITES_KEY, JSON.stringify([...keys]));
  } catch {
    /* ignore storage errors */
  }
}