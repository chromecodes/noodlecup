import { describe, expect, it } from "vitest";
import { MermaidSvgCache, mermaidCacheKey } from "./mermaidCache.js";

describe("MermaidSvgCache", () => {
  it("stores and returns cached SVG per theme and source", () => {
    const cache = new MermaidSvgCache(4);
    expect(cache.get("dark", "graph TD; A-->B")).toBeNull();
    cache.set("dark", "graph TD; A-->B", "<svg>dark</svg>");
    cache.set("light", "graph TD; A-->B", "<svg>light</svg>");
    expect(cache.get("dark", "graph TD; A-->B")).toBe("<svg>dark</svg>");
    expect(cache.get("light", "graph TD; A-->B")).toBe("<svg>light</svg>");
    expect(mermaidCacheKey("dark", "x")).not.toBe(mermaidCacheKey("light", "x"));
  });

  it("evicts the least-recently-used entry when over capacity", () => {
    const cache = new MermaidSvgCache(2);
    cache.set("dark", "a", "<svg>a</svg>");
    cache.set("dark", "b", "<svg>b</svg>");
    // Touch "a" so "b" becomes least recently used.
    expect(cache.get("dark", "a")).toBe("<svg>a</svg>");
    cache.set("dark", "c", "<svg>c</svg>");
    expect(cache.size).toBe(2);
    expect(cache.get("dark", "b")).toBeNull();
    expect(cache.get("dark", "a")).toBe("<svg>a</svg>");
    expect(cache.get("dark", "c")).toBe("<svg>c</svg>");
  });

  it("updates existing entries and clears cleanly", () => {
    const cache = new MermaidSvgCache(2);
    cache.set("dark", "a", "<svg>1</svg>");
    cache.set("dark", "a", "<svg>2</svg>");
    expect(cache.size).toBe(1);
    expect(cache.get("dark", "a")).toBe("<svg>2</svg>");
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("dark", "a")).toBeNull();
  });
});
