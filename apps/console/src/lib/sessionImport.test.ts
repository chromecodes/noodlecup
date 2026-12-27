import { describe, it, expect } from "vitest";
import {
  checkedKeysToItems,
  filterSessions,
  formatImportSummary,
  formatSessionTime,
  selectUnimportedKeys,
  selectionKey,
  sourceBadgeLabel,
  type DiscoveredSessionRow,
} from "./sessionImport.js";

const rows: DiscoveredSessionRow[] = [
  { source: "pi", id: "p1", title: "Fix login bug", subtitle: "/home/demo", model: "acme/large", createdAt: 1000, updatedAt: 2000, messageCount: 4, alreadyImported: false },
  { source: "opencode", id: "o1", title: "Refactor API", subtitle: "/srv/app", model: null, createdAt: null, updatedAt: 3000, messageCount: 2, alreadyImported: true },
  { source: "antigravity", id: "a1", title: "Plan trip", subtitle: null, model: "gemini-test", createdAt: 4000, updatedAt: 4000, messageCount: 1, alreadyImported: false },
];

describe("filterSessions", () => {
  it("filters by source pill", () => {
    expect(filterSessions(rows, { source: "pi", query: "" })).toHaveLength(1);
    expect(filterSessions(rows, { source: "all", query: "" })).toHaveLength(3);
  });

  it("searches title, subtitle, model, and id case-insensitively", () => {
    expect(filterSessions(rows, { source: "all", query: "LOGIN" }).map((r) => r.id)).toEqual(["p1"]);
    expect(filterSessions(rows, { source: "all", query: "/srv" }).map((r) => r.id)).toEqual(["o1"]);
    expect(filterSessions(rows, { source: "all", query: "gemini" }).map((r) => r.id)).toEqual(["a1"]);
    expect(filterSessions(rows, { source: "all", query: "p1" }).map((r) => r.id)).toEqual(["p1"]);
  });

  it("empty query returns everything for the chosen source", () => {
    expect(filterSessions(rows, { source: "all", query: "   " })).toHaveLength(3);
  });
});

describe("selection helpers", () => {
  it("selectionKey is stable and source-scoped", () => {
    expect(selectionKey("pi", "p1")).toBe("pi:p1");
    expect(selectionKey("opencode", "p1")).not.toBe(selectionKey("pi", "p1"));
  });

  it("selectUnimportedKeys skips already-imported rows", () => {
    expect(selectUnimportedKeys(rows)).toEqual(["pi:p1", "antigravity:a1"]);
  });

  it("checkedKeysToItems maps keys to API items and never re-imports", () => {
    const checked = new Set(["pi:p1", "opencode:o1", "bogus:x"]);
    expect(checkedKeysToItems(rows, checked)).toEqual([{ source: "pi", id: "p1" }]);
  });
});

describe("formatting", () => {
  it("sourceBadgeLabel is honest about availability", () => {
    expect(sourceBadgeLabel(undefined)).toBe("—");
    expect(sourceBadgeLabel({ available: false, root: null, sessionCount: 0, error: null })).toBe("Not found");
    expect(sourceBadgeLabel({ available: true, root: "/r", sessionCount: 1, error: null })).toBe("1 session");
    expect(sourceBadgeLabel({ available: true, root: "/r", sessionCount: 37, error: null })).toBe("37 sessions");
  });

  it("formatImportSummary renders the required summary line", () => {
    expect(formatImportSummary({ imported: 2, skippedAlreadyImported: 1, failed: 0, threadIds: ["t", "u"] })).toBe(
      "Imported 2 · Skipped 1 · Failed 0",
    );
  });

  it("formatSessionTime keeps missing timestamps honest", () => {
    expect(formatSessionTime(null)).toBe("—");
    expect(formatSessionTime(Number.NaN)).toBe("—");
    expect(formatSessionTime(0)).not.toBe("—");
  });
});
