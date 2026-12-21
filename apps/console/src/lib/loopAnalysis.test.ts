import { describe, expect, it } from "vitest";
import { analyzeLoop, formatLoopAnalysisMarkdown } from "./loopAnalysis.js";
import type { ProcessStep } from "./timeline.js";

const tool = (over: Partial<Extract<ProcessStep, { kind: "tool" }>> = {}): ProcessStep => ({
  kind: "tool", key: "s1", toolCallId: "tc1", name: "read_file", done: true, ...over,
});

describe("analyzeLoop", () => {
  it("computes honest counts, files, errors and ~ tokens", () => {
    const a = analyzeLoop({
      steps: [
        { kind: "thinking", key: "s1", text: "thinking text here", streaming: false },
        tool({ key: "s2", name: "read_file", input: JSON.stringify({ path: "src/a.ts" }), output: "hello world" }),
        tool({ key: "s3", name: "bash", input: JSON.stringify({ command: "npm test" }), error: "exit 1 boom" }),
        { kind: "permission", key: "s4", requestId: "r1", title: "Run", decision: "allow" },
      ],
      assistantText: "All done now",
    });
    expect(a.totalSteps).toBe(4);
    expect(a.toolCalls).toBe(2);
    expect(a.errorCount).toBe(1);
    expect(a.breakdown).toMatchObject({ reads: 1, commands: 1, thoughts: 1, approvals: 1 });
    expect(a.filesTouched).toEqual([{ path: "src/a.ts", status: "read" }]);
    expect(a.errors[0]).toMatchObject({ tool: "bash", error: "exit 1 boom" });
    expect(a.tokenComposition.assistantReply).toBe(Math.ceil("All done now".length / 4));
    expect(a.estimatedTokens).toBe(a.tokenComposition.thinking + a.tokenComposition.toolInputs + a.tokenComposition.toolOutputs + a.tokenComposition.assistantReply);
    expect(a.durationMs).toBeNull();
  });

  it("derives duration only from timestamps or explicit duration", () => {
    expect(analyzeLoop({ steps: [], startedAt: 1000, endedAt: 4000 }).durationMs).toBe(3000);
    expect(analyzeLoop({ steps: [], durationMs: 500 }).durationMs).toBe(500);
    expect(analyzeLoop({ steps: [] }).durationMs).toBeNull();
  });

  it("marks failed edits and formats markdown with ~ estimates", () => {
    const a = analyzeLoop({
      steps: [tool({ name: "edit_file", input: JSON.stringify({ path: "src/b.ts" }), error: "denied" })],
      assistantText: "nope",
    });
    expect(a.filesTouched).toEqual([{ path: "src/b.ts", status: "failed" }]);
    const md = formatLoopAnalysisMarkdown(a);
    expect(md).toContain("~");
    expect(md).toContain("src/b.ts (failed)");
    expect(md).toContain("edit_file");
  });
});
