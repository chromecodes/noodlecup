import { describe, expect, it } from "vitest";
import type { ProcessStep } from "./timeline.js";
import {
  classifyTool,
  formatDuration,
  formatToolAction,
  groupStepsIntoPhases,
  summarizePhase,
} from "./processFormat.js";

const tool = (
  key: string,
  name: string,
  input?: Record<string, unknown>,
  opts: { error?: string; done?: boolean } = {},
): Extract<ProcessStep, { kind: "tool" }> => ({
  kind: "tool",
  key,
  toolCallId: key,
  name,
  ...(input !== undefined ? { input: JSON.stringify(input) } : {}),
  ...(opts.error ? { error: opts.error } : {}),
  done: opts.done ?? true,
});

const thought = (key: string, text = "hmm", streaming = false): Extract<ProcessStep, { kind: "thinking" }> => ({
  kind: "thinking",
  key,
  text,
  streaming,
});

describe("classifyTool", () => {
  it("classifies common tool names accurately", () => {
    expect(classifyTool("read_file")).toBe("read");
    expect(classifyTool("read")).toBe("read");
    expect(classifyTool("list_dir")).toBe("list");
    expect(classifyTool("glob")).toBe("list");
    expect(classifyTool("grep")).toBe("search");
    expect(classifyTool("search")).toBe("search");
    expect(classifyTool("run_command")).toBe("command");
    expect(classifyTool("bash")).toBe("command");
    expect(classifyTool("edit_file")).toBe("edit");
    expect(classifyTool("write_file")).toBe("edit");
    expect(classifyTool("custom_tool")).toBe("other");
  });
});

describe("formatToolAction", () => {
  it("formats read/list/search/command/edit cleanly with basenames", () => {
    expect(formatToolAction(tool("1", "read_file", { Path: "/a/b/Sidebar.tsx" }))).toEqual({
      verb: "Read",
      target: "Sidebar.tsx",
      category: "read",
    });
    expect(formatToolAction(tool("2", "list_dir", { dir: "." }))).toEqual({
      verb: "Listed",
      target: "files in .",
      category: "list",
    });
    expect(formatToolAction(tool("3", "grep", { query: "PatchThreadInput", dir: "packages/domain" }))).toEqual({
      verb: "Searched for",
      target: "PatchThreadInput in domain",
      category: "search",
    });
    expect(formatToolAction(tool("4", "run_command", { CommandLine: "pnpm install --frozen-lockfile" }))).toEqual({
      verb: "Ran",
      target: "pnpm install --frozen-lockfile",
      category: "command",
    });
    expect(formatToolAction(tool("5", "edit_file", { path: "/tmp/nonexistent" }, { error: "ENOENT" }))).toEqual({
      verb: "Failed to edit",
      target: "nonexistent",
      category: "edit",
    });
    expect(formatToolAction(tool("6", "edit_file", undefined, { error: "missing" }))).toEqual({
      verb: "Failed to edit",
      target: "null",
      category: "edit",
    });
  });
});

describe("summarizePhase & groupStepsIntoPhases", () => {
  it("produces natural BB-style exploration and edit phase summaries", () => {
    const steps: ProcessStep[] = [
      thought("t0"),
      tool("r1", "read_file", { path: "a.ts" }),
      tool("r2", "read_file", { path: "b.ts" }),
      tool("l1", "list_dir", { dir: "." }),
      tool("s1", "grep", { query: "foo" }, { error: "no match" }),
      tool("c1", "run_command", { command: "pnpm test" }),
      tool("e1", "edit_file", { path: "a.ts" }, { error: "fail" }),
      tool("e2", "write_file", { path: "b.ts" }),
    ];

    const phases = groupStepsIntoPhases(steps);
    expect(phases).toHaveLength(2);
    expect(phases[0]!.summary).toBe("Explored 2 files, 1 list, 1 search, ran 1 command");
    expect(phases[0]!.errorCount).toBe(1);
    expect(phases[1]!.summary).toBe("Edited 2 files");
    expect(phases[1]!.errorCount).toBe(1);
  });

  it("handles thought-only steps", () => {
    expect(summarizePhase([thought("t1")])).toBe("Thought");
    expect(summarizePhase([thought("t1"), thought("t2")])).toBe("2 thoughts");
  });
});

describe("formatDuration", () => {
  it("formats sub-second, seconds, minutes, and hours", () => {
    expect(formatDuration(400)).toBe("<1s");
    expect(formatDuration(14_200)).toBe("14s");
    expect(formatDuration(304_000)).toBe("5m 4s");
    expect(formatDuration(300_000)).toBe("5m");
    expect(formatDuration(3_720_000)).toBe("1h 2m");
  });
});
