import { describe, it, expect, afterEach } from "vitest";
import {
  PROVIDER_FAVORITES_KEY,
  isProviderFavorite,
  providerFavoriteKey,
  readProviderFavorites,
  sortFavoritesFirst,
  toggleProviderFavorite,
  writeProviderFavorites,
} from "./providerFavorites.js";

/** Minimal localStorage stub — the helpers must degrade honestly without one. */
function stubLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };
  return store;
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("providerFavoriteKey / isProviderFavorite / toggleProviderFavorite", () => {
  it("keys favorites by harness + wire model id", () => {
    expect(providerFavoriteKey("pi", "gemini-helium-high")).toBe("pi:gemini-helium-high");
  });

  it("toggles add and remove purely", () => {
    const key = providerFavoriteKey("pi", "gpt-5");
    const added = toggleProviderFavorite([], key);
    expect(added).toEqual([key]);
    expect(isProviderFavorite(added, key)).toBe(true);
    const removed = toggleProviderFavorite(added, key);
    expect(removed).toEqual([]);
    expect(isProviderFavorite(removed, key)).toBe(false);
  });

  it("never mutates the input list", () => {
    const input = ["pi:a"];
    const next = toggleProviderFavorite(input, "pi:b");
    expect(input).toEqual(["pi:a"]);
    expect(next).toEqual(["pi:a", "pi:b"]);
  });
});

describe("sortFavoritesFirst", () => {
  it("puts favorites first and keeps relative order elsewhere (stable)", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const favIds = new Set(["b", "d"]);
    expect(sortFavoritesFirst(items, (item) => favIds.has(item.id)).map((i) => i.id)).toEqual(["b", "d", "a", "c"]);
    expect(sortFavoritesFirst([], () => true)).toEqual([]);
  });
});

describe("readProviderFavorites / writeProviderFavorites", () => {
  it("round-trips through localStorage under the noodlecup:provider-favorites key", () => {
    const store = stubLocalStorage();
    expect(readProviderFavorites()).toEqual([]);
    writeProviderFavorites(["pi:gpt-5", "antigravity:gemini-helium"]);
    expect(store.get(PROVIDER_FAVORITES_KEY)).toBe(JSON.stringify(["pi:gpt-5", "antigravity:gemini-helium"]));
    expect(readProviderFavorites()).toEqual(["pi:gpt-5", "antigravity:gemini-helium"]);
  });

  it("drops malformed entries and survives corrupt JSON or missing storage", () => {
    stubLocalStorage();
    localStorage.setItem(PROVIDER_FAVORITES_KEY, JSON.stringify(["ok", 42, null, "also-ok"]));
    expect(readProviderFavorites()).toEqual(["ok", "also-ok"]);
    localStorage.setItem(PROVIDER_FAVORITES_KEY, "{not json");
    expect(readProviderFavorites()).toEqual([]);
    localStorage.setItem(PROVIDER_FAVORITES_KEY, JSON.stringify({ not: "an array" }));
    expect(readProviderFavorites()).toEqual([]);

    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(readProviderFavorites()).toEqual([]); // honest degradation, no throw
    writeProviderFavorites(["x"]); // no throw without storage
  });
});