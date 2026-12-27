import { describe, it, expect } from "vitest";
import {
  checkedKeysToItems,
  countImportedForSource,
  filterSessions,
  folderBasename,
  formatImportFailure,
  formatImportSummary,
  formatForkSourceLabel,
  formatRelativeTime,
  formatSessionTime,
  formatSubagentBadge,
  groupSessions,
  hasTruncatedSource,
  matchProjectForSessions,
  selectUnimportedKeys,
  selectionKey,
  sortSessions,
  sourceBadgeLabel,
  sourceDisplayLabel,
  sourceKeysFromScan,
  type DiscoveredSessionRow,
  type SessionScanResponse,
} from "./sessionImport.js";

const rows: DiscoveredSessionRow[] = [
  { source: "pi", id: "p1", title: "Fix login bug", subtitle: "/home/demo/app", model: "acme/large", createdAt: 1000, updatedAt: 2000, messageCount: 4, alreadyImported: false },
  { source: "opencode", id: "o1", title: "Refactor API", subtitle: "/srv/app", model: null, createdAt: null, updatedAt: 3000, messageCount: 12, alreadyImported: true },
  { source: "antigravity", id: "a1", title: "Plan trip", subtitle: null, model: "gemini-test", createdAt: 4000, updatedAt: 4000, messageCount: 1, alreadyImported: false },
];

describe("filterSessions", () => {
  it("filters by source pill and status", () => {
    expect(filterSessions(rows, { source: "pi", query: "" })).toHaveLength(1);
    expect(filterSessions(rows, { source: "all", status: "unimported", query: "" }).map((r) => r.id)).toEqual(["p1", "a1"]);
    expect(filterSessions(rows, { source: "all", status: "imported", query: "" }).map((r) => r.id)).toEqual(["o1"]);
  });

  it("searches title, subtitle, model, id, and source label case-insensitively", () => {
    expect(filterSessions(rows, { source: "all", query: "LOGIN" }).map((r) => r.id)).toEqual(["p1"]);
    expect(filterSessions(rows, { source: "all", query: "/srv" }).map((r) => r.id)).toEqual(["o1"]);
    expect(filterSessions(rows, { source: "all", query: "gemini" }).map((r) => r.id)).toEqual(["a1"]);
    expect(filterSessions(rows, { source: "all", query: "p1" }).map((r) => r.id)).toEqual(["p1"]);
    expect(filterSessions(rows, { source: "all", query: "opencode" }).map((r) => r.id)).toEqual(["o1"]);
  });
});

describe("sorting and grouping", () => {
  it("sorts newest, oldest, and most_messages", () => {
    expect(sortSessions(rows, "newest").map((r) => r.id)).toEqual(["a1", "o1", "p1"]);
    expect(sortSessions(rows, "oldest").map((r) => r.id)).toEqual(["p1", "o1", "a1"]);
    expect(sortSessions(rows, "most_messages").map((r) => r.id)).toEqual(["o1", "p1", "a1"]);
  });

  it("groups by folder basename or date bucket", () => {
    expect(folderBasename("/home/demo/app/")).toBe("app");
    expect(folderBasename(null)).toBe("No folder");

    const byFolder = groupSessions(rows, "folder");
    expect(byFolder.map((g) => g.label)).toEqual(["app", "app", "No folder"]);
    expect(byFolder[0]?.key).not.toBe(byFolder[1]?.key);

    const flat = groupSessions(rows, "none");
    expect(flat).toHaveLength(1);
    expect(flat[0]?.rows).toHaveLength(3);
  });
});

describe("selection and project auto-matching", () => {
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

  it("matchProjectForSessions auto-matches unambiguous cwd roots", () => {
    const projects = [
      { id: "proj-1", rootPath: "/home/demo" },
      { id: "proj-2", rootPath: "/home/demo/app" },
      { id: "proj-3", rootPath: "/srv/app" },
    ];
    expect(matchProjectForSessions([rows[0]!], projects)).toBe("proj-2");
    expect(matchProjectForSessions([rows[0]!, rows[1]!], projects)).toBeNull();
    expect(matchProjectForSessions([rows[2]!], projects)).toBeNull();
  });
});

describe("dynamic sources, truncation honesty, and formatting", () => {
  it("sourceBadgeLabel reports availability and truncation honestly", () => {
    expect(sourceBadgeLabel(undefined)).toBe("—");
    expect(sourceBadgeLabel({ available: false, root: null, sessionCount: 0, error: null })).toBe("Not found");
    expect(sourceBadgeLabel({ available: true, root: "/r", sessionCount: 1, error: null })).toBe("1 session");
    expect(sourceBadgeLabel({ available: true, root: "/r", sessionCount: 200, truncated: true, error: null })).toBe("200+ (truncated)");
  });

  it("reads dynamic keys and truncation state from scan payload", () => {
    const scan: SessionScanResponse = {
      sources: {
        pi: { available: true, root: "/pi", sessionCount: 1, error: null },
        opencode: { available: true, root: "/oc", sessionCount: 200, truncated: true, error: null },
        antigravity: { available: false, root: null, sessionCount: 0, error: null },
        bb: { available: true, root: "/bb", sessionCount: 3, error: null },
        t3: { available: true, root: "/t3", sessionCount: 2, error: null },
      },
      sessions: rows,
    };
    expect(sourceKeysFromScan(scan)).toEqual(["pi", "opencode", "antigravity", "bb", "t3"]);
    expect(countImportedForSource(rows, "opencode")).toBe(1);
    expect(hasTruncatedSource(scan)).toBe(true);
  });

  it("formats summaries, failures, and timestamps honestly", () => {
    expect(formatImportSummary({ imported: 2, skippedAlreadyImported: 1, failed: 1, threadIds: ["t", "u"] })).toBe(
      "Imported 2 · Skipped 1 · Failed 1",
    );
    expect(formatImportFailure({ source: "pi", id: "p1", reason: "profile not found" })).toBe(
      "Pi · p1: profile not found",
    );
    expect(formatRelativeTime(10_000, 10_000)).toBe("just now");
    expect(formatRelativeTime(0, 120_000)).toBe("2m ago");
    expect(formatSessionTime(null)).toBe("—");
    expect(formatSessionTime(Number.NaN)).toBe("—");
  });
});

describe("bb & t3 dynamic source labels, subagent badges, and fork provenance", () => {
  it("renders dynamic labels and badges for bb and t3", () => {
    expect(sourceDisplayLabel("bb")).toBe("BB");
    expect(sourceDisplayLabel("t3")).toBe("T3 Code");
    expect(formatSubagentBadge(0)).toBeNull();
    expect(formatSubagentBadge(undefined)).toBeNull();
    expect(formatSubagentBadge(1)).toBe("+1 subagent");
    expect(formatSubagentBadge(4)).toBe("+4 subagents");
    expect(formatForkSourceLabel(JSON.stringify({ source: "bb", forkMode: true }))).toBe("Forked from BB");
    expect(formatForkSourceLabel(JSON.stringify({ source: "t3", forkMode: false }))).toBe("Imported from T3 Code");
    expect(formatForkSourceLabel(null)).toBeNull();
    expect(formatForkSourceLabel("{bad")).toBeNull();
  });
});
