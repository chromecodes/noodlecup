import { describe, expect, it } from "vitest";
import {
  BRAINSTORM_TEMPLATES,
  compileSendText,
  datetimeLocalToEpochMs,
  decisionStatusTone,
  defaultBrainstormBoardTitle,
  epochToDatetimeLocal,
  filterBoards,
  formatTokenRange,
  groupBoardsByProject,
  partitionBrainstormBoards,
  taskStatusTone,
} from "./brainstormUi.js";
import type { BrainstormBoardSummary } from "../api.js";

const board = (id: string, projectId: string | null, updatedAt: number, title = `Board ${id}`): BrainstormBoardSummary => ({
  id,
  projectId,
  threadId: null,
  title,
  nodeCount: 0,
  edgeCount: 0,
  decisionCount: 0,
  taskCount: 0,
  version: 1,
  createdAt: 0,
  updatedAt,
});

describe("filterBoards", () => {
  it("keeps everything for blank/whitespace queries without mutating input", () => {
    const boards = [board("a", null, 1), board("b", "p1", 2)];
    const out = filterBoards(boards, "  ");
    expect(out).toHaveLength(2);
    expect(out).not.toBe(boards);
  });

  it("matches case-insensitively on title", () => {
    const boards = [board("a", null, 1, "Login Flow"), board("b", null, 2, "API Sketch")];
    expect(filterBoards(boards, "flow").map((b) => b.id)).toEqual(["a"]);
    expect(filterBoards(boards, "API").map((b) => b.id)).toEqual(["b"]);
  });
});

describe("groupBoardsByProject", () => {
  it("follows the project order and renders the null group last", () => {
    const groups = groupBoardsByProject(
      [board("n", null, 5), board("b", "p2", 4), board("a", "p1", 3), board("c", "p1", 9)],
      ["p1", "p2"],
    );
    expect(groups.map((g) => g.projectId)).toEqual(["p1", "p2", null]);
    expect(groups[0]!.boards.map((b) => b.id)).toEqual(["c", "a"]);
    expect(groups[2]!.boards.map((b) => b.id)).toEqual(["n"]);
  });

  it("appends unknown projects after known ones by first appearance", () => {
    const groups = groupBoardsByProject(
      [board("x", "p9", 1), board("y", "p1", 2)],
      ["p1"],
    );
    expect(groups.map((g) => g.projectId)).toEqual(["p1", "p9"]);
  });
});

describe("formatTokenRange", () => {
  it("returns null honestly when nothing is known", () => {
    expect(formatTokenRange(null, null)).toBeNull();
  });

  it("renders single bounds and ranges with ~ prefix", () => {
    expect(formatTokenRange(1200, 2500)).toBe("~1.2k–2.5k tok");
    expect(formatTokenRange(300, 900)).toBe("~300–900 tok");
    expect(formatTokenRange(500, null)).toBe("~500 tok");
    expect(formatTokenRange(null, 4000)).toBe("~4k tok");
    expect(formatTokenRange(700, 700)).toBe("~700 tok");
  });
});

describe("status tones", () => {
  it("maps decision and task statuses to badge variants", () => {
    expect(decisionStatusTone("open")).toBe("muted");
    expect(decisionStatusTone("accepted")).toBe("success");
    expect(decisionStatusTone("rejected")).toBe("destructive");
    expect(taskStatusTone("draft")).toBe("muted");
    expect(taskStatusTone("scheduled")).toBe("accent");
    expect(taskStatusTone("done")).toBe("success");
  });
});

describe("compileSendText", () => {
  it("fences the compiled content per format and never leaks raw scene JSON", () => {
    expect(compileSendText("Login", "ascii", "┌──┐")).toBe(
      "**Brainstorm — Login** (ascii)\n\n```text\n┌──┐\n```",
    );
    expect(compileSendText("Login", "mermaid", "flowchart TD")).toContain("```mermaid");
    expect(compileSendText("Login", "semantic", "{}")).toContain("```json");
  });
});

describe("datetime-local conversions", () => {
  it("round-trips a local minute-precision timestamp", () => {
    const ms = datetimeLocalToEpochMs("2026-03-05T14:30");
    expect(ms).not.toBeNull();
    expect(epochToDatetimeLocal(ms!)).toBe("2026-03-05T14:30");
  });

  it("returns null honestly for garbage", () => {
    expect(datetimeLocalToEpochMs("")).toBeNull();
    expect(datetimeLocalToEpochMs("not-a-date")).toBeNull();
  });
});

describe("BRAINSTORM_TEMPLATES", () => {
  it("covers all four template ids exactly once", () => {
    expect(BRAINSTORM_TEMPLATES.map((t) => t.id)).toEqual(["ui_shell", "flowchart", "sequence", "blank"]);
  });
});

describe("defaultBrainstormBoardTitle", () => {
  it("inherits the thread title when non-empty", () => {
    expect(defaultBrainstormBoardTitle("Auth Refactor", "Flowchart")).toBe("Auth Refactor — Flowchart");
    expect(defaultBrainstormBoardTitle("  Checkout UX  ", "UI Shell")).toBe("Checkout UX — UI Shell");
  });

  it("falls back to '<templateLabel> Sketch' when thread title is blank or missing", () => {
    expect(defaultBrainstormBoardTitle(null, "Blank")).toBe("Blank Sketch");
    expect(defaultBrainstormBoardTitle("   ", "Sequence")).toBe("Sequence Sketch");
    expect(defaultBrainstormBoardTitle(undefined, "")).toBe("Quick Sketch");
  });
});

describe("partitionBrainstormBoards", () => {
  it("deduplicates by id and places thread-linked boards before project sketches sorted by updatedAt desc", () => {
    const t1 = { ...board("b1", "p1", 10, "Thread A"), threadId: "thr-1" };
    const t2 = { ...board("b2", "p1", 30, "Thread B"), threadId: "thr-1" };
    const standalone = { ...board("b3", "p1", 50, "Standalone"), threadId: null };
    const sibling = { ...board("b4", "p1", 20, "Other Thread"), threadId: "thr-2" };
    const staleDup = { ...board("b1", "p1", 5, "Thread A (stale)"), threadId: "thr-1" };

    const res = partitionBrainstormBoards([t1, t2], [staleDup, standalone, sibling], "thr-1");
    expect(res.threadBoards.map((b) => b.id)).toEqual(["b2", "b1"]);
    expect(res.threadBoards[1]?.title).toBe("Thread A");
    expect(res.projectBoards.map((b) => b.id)).toEqual(["b3", "b4"]);
    expect(res.allBoards.map((b) => b.id)).toEqual(["b2", "b1", "b3", "b4"]);
  });

  it("places all boards in projectBoards when threadId is null", () => {
    const a = { ...board("a", "p1", 10), threadId: null };
    const b = { ...board("b", "p1", 20), threadId: "thr-1" };
    const res = partitionBrainstormBoards([], [a, b], null);
    expect(res.threadBoards).toEqual([]);
    expect(res.projectBoards.map((x) => x.id)).toEqual(["b", "a"]);
  });
});
