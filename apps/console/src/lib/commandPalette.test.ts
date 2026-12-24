import { describe, expect, it } from "vitest";
import {
  filterCommandPalette,
  rankCommandPalette,
  scoreLabel,
  type CommandPaletteEntry,
} from "./commandPalette.js";

const entries: CommandPaletteEntry[] = [
  { id: "t1", kind: "thread", label: "Auth bug fix", hint: "noodlecup" },
  { id: "t2", kind: "thread", label: "Ship landing page" },
  { id: "m1", kind: "module", label: "Go to Notes" },
  { id: "a1", kind: "action", label: "New thread", keywords: ["create", "start"] },
  { id: "a2", kind: "action", label: "Toggle theme" },
  { id: "a3", kind: "action", label: "Open Git Diff", keywords: ["stage", "commit"] },
];

describe("scoreLabel", () => {
  it("prefers exact > prefix > word-boundary > substring > fuzzy", () => {
    const q = "git";
    const exact = scoreLabel("git", q);
    const prefix = scoreLabel("git diff", q);
    const boundary = scoreLabel("Open Git Diff", q);
    const sub = scoreLabel("digitize", q);
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(boundary);
    expect(boundary).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(0);
  });

  it("returns 0 for non-matches", () => {
    expect(scoreLabel("Notes", "zzz")).toBe(0);
    expect(scoreLabel("", "abc")).toBe(0);
  });

  it("matches subsequences fuzzily", () => {
    // "thme" is not a substring of "toggle theme" but every char appears in order.
    expect(scoreLabel("Toggle theme", "thme")).toBeGreaterThan(0);
    expect(scoreLabel("Toggle theme", "xyz")).toBe(0);
  });
});

describe("rankCommandPalette", () => {
  it("returns everything in input order for an empty query", () => {
    const ranked = rankCommandPalette(entries, "");
    expect(ranked.map((r) => r.entry.id)).toEqual(entries.map((e) => e.id));
    expect(ranked.every((r) => r.score === 1)).toBe(true);
  });

  it("drops non-matching entries", () => {
    const ranked = rankCommandPalette(entries, "notes");
    expect(ranked.map((r) => r.entry.id)).toEqual(["m1"]);
  });

  it("ranks label matches above hint/keyword-only matches", () => {
    const ranked = rankCommandPalette(entries, "git");
    expect(ranked[0]!.entry.id).toBe("a3"); // "Open Git Diff"
    expect(ranked[0]!.score).toBeGreaterThan(0);
  });

  it("matches via keywords with a reduced score", () => {
    const ranked = rankCommandPalette(entries, "commit");
    expect(ranked.map((r) => r.entry.id)).toEqual(["a3"]);
    expect(ranked[0]!.score).toBeLessThan(500);
  });

  it("is stable for equal scores", () => {
    const dup: CommandPaletteEntry[] = [
      { id: "x1", kind: "action", label: "Alpha" },
      { id: "x2", kind: "action", label: "Alpha" },
    ];
    expect(rankCommandPalette(dup, "alpha").map((r) => r.entry.id)).toEqual(["x1", "x2"]);
  });
});

describe("filterCommandPalette", () => {
  it("returns plain entries", () => {
    expect(filterCommandPalette(entries, "thread").map((e) => e.id)).toContain("a1");
    expect(filterCommandPalette(entries, "")).toHaveLength(entries.length);
  });
});
