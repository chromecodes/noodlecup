import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSyntheticLosslessBbDb, type ExternalBbEventRow } from "@noodlecup/db";
import { loadBbSession, parseBbEvents } from "./bb-parser.js";

describe("parseBbEvents", () => {
  it("normalizes user input, reasoning, tool calls, and assistant messages in order", () => {
    const events: ExternalBbEventRow[] = [
      {
        id: "e1",
        threadId: "bb_1",
        sequence: 1,
        type: "client/turn/requested",
        itemId: null,
        itemKind: null,
        data: JSON.stringify({
          input: [
            { type: "text", text: "Fix the failing test" },
            { type: "localFile", path: "/tmp/a.ts" },
          ],
        }),
        createdAt: 1000,
      },
      {
        id: "e2",
        threadId: "bb_1",
        sequence: 2,
        type: "item/completed",
        itemId: "r1",
        itemKind: "reasoning",
        data: JSON.stringify({
          item: { type: "reasoning", id: "r1", summary: ["Inspecting test file"] },
        }),
        createdAt: 1100,
      },
      {
        id: "e3",
        threadId: "bb_1",
        sequence: 3,
        type: "item/completed",
        itemId: "c1",
        itemKind: "commandExecution",
        data: JSON.stringify({
          item: {
            type: "commandExecution",
            id: "c1",
            command: "pnpm test",
            aggregatedOutput: "1 failed",
            exitCode: 1,
          },
        }),
        createdAt: 1200,
      },
      {
        id: "e4",
        threadId: "bb_1",
        sequence: 4,
        type: "item/completed",
        itemId: "a1",
        itemKind: "agentMessage",
        data: JSON.stringify({ item: { type: "agentMessage", id: "a1", text: "Found the issue." } }),
        createdAt: 1300,
      },
    ];

    const msgs = parseBbEvents(events);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ role: "user", text: "Fix the failing test", createdAt: 1000, usage: null });
    expect(msgs[1]).toMatchObject({
      role: "assistant",
      text: "Found the issue.",
      thinking: "Inspecting test file",
      createdAt: 1300,
      usage: null,
    });
    expect(msgs[1]?.tools).toEqual([
      { id: "c1", name: "command: pnpm test", output: "1 failed", isError: true },
    ]);
  });

  it("handles malformed JSON and trailing tool calls without throwing", () => {
    const events: ExternalBbEventRow[] = [
      {
        id: "e1",
        threadId: "bb_2",
        sequence: 1,
        type: "client/turn/requested",
        itemId: null,
        itemKind: null,
        data: "{bad json",
        createdAt: 100,
      },
      {
        id: "e2",
        threadId: "bb_2",
        sequence: 2,
        type: "item/completed",
        itemId: "t1",
        itemKind: "toolCall",
        data: JSON.stringify({ item: { id: "t1", tool: "read_file", result: "ok" } }),
        createdAt: 200,
      },
    ];
    const msgs = parseBbEvents(events);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.role).toBe("assistant");
    expect(msgs[0]?.tools?.[0]?.name).toBe("read_file");
  });
});

describe("loadBbSession lossless event stream", () => {
  it("maps every verified real bb event/item type, retained outputs, deltas, interactions and noise filtering", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-bb-lossless-"));
    try {
      const dbPath = join(dir, "bb.db");
      writeSyntheticLosslessBbDb(dbPath);
      const parsed = loadBbSession(dbPath, "bb_lossless")!;
      expect(parsed.events).toBeDefined();
      const events = parsed.events!.map((e) => e.event);
      expect(events.length).toBeGreaterThan(50);

      const user = events.find((e) => e.type === "user_message" && e.text.includes("Fix the widget"));
      expect(user).toBeDefined();
      if (user?.type === "user_message") {
        expect(user.text).toContain("sk-syntheticLossless0001");
        expect(user.text).toContain("[localFile] /work/lossless/a.ts");
      }

      // Completed reasoning wins over its own earlier delta; no duplicate/empty event.
      const thinking = events.filter((e) => e.type === "thinking");
      expect(thinking.some((e) => e.type === "thinking" && e.text === "Summary line\nContent line")).toBe(true);
      expect(thinking.some((e) => e.type === "thinking" && e.text === "Thinking")).toBe(false);
      expect(thinking.some((e) => e.type === "thinking" && e.text === "Final reasoning")).toBe(true);
      expect(thinking.some((e) => e.type === "thinking" && e.text === "duplicate delta")).toBe(false);

      const cmdCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "c1");
      expect(cmdCall).toMatchObject({
        type: "tool_call",
        name: "command: pnpm test",
        input: {
          command: "pnpm test",
          cwd: "/work/lossless",
          status: "completed",
          approvalStatus: "approved",
          exitCode: 1,
          presentation: { title: "pnpm test", label: { completed: "Ran command" } },
        },
      });
      const cmdResult = events.find((e) => e.type === "tool_result" && e.toolCallId === "c1");
      expect(cmdResult).toMatchObject({ output: "1 failed", isError: true });

      // Plain tool call preserves input arguments and retained full output.
      const t1Call = events.find((e) => e.type === "tool_call" && e.toolCallId === "t1");
      expect(t1Call).toMatchObject({ name: "read_file", input: { arguments: { path: "a.ts" } } });
      const t2Result = events.find((e) => e.type === "tool_result" && e.toolCallId === "t2");
      expect(t2Result).toMatchObject({ output: "FULL RETAINED TOOL RESULT\nline2", name: "grep" });

      // fileChange uses the retained `changes` override (full diff, not truncated).
      const fileChange = events.find((e) => e.type === "tool_call" && e.toolCallId === "f1");
      expect(fileChange).toBeDefined();
      if (fileChange?.type === "tool_call") {
        const input = fileChange.input as { changes: Array<{ path: string; diff: string }> };
        expect(input.changes[0]!.path).toBe("/work/lossless/full.ts");
        expect(input.changes[0]!.diff).toContain("FULL RETAINED DIFF");
      }

      // All other tool-like item kinds keep structured input/output.
      for (const [id, name] of [
        ["fr1", "read: /work/lossless/a.ts"],
        ["iv1", "imageView: /work/lossless/img.png"],
        ["s1", "search: widget"],
        ["wf1", "webFetch: https://example.com"],
        ["ps1", "planSteps"],
        ["d1", "delegate: Research"],
        ["x1", "futureKind"],
      ] as const) {
        const call = events.find((e) => e.type === "tool_call" && e.toolCallId === id);
        expect(call, id).toMatchObject({ name });
      }
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "wf1")).toMatchObject({
        output: "fetched text",
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "x1")).toMatchObject({
        input: { foo: "bar" },
      });

      // Streamed items that never complete keep their deltas and are marked incomplete.
      expect(events.some((e) => e.type === "assistant_message" && e.text === "Streamed answer")).toBe(true);
      expect(events.some((e) => e.type === "thinking" && e.text === "Streamed reasoning")).toBe(true);
      const dcCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "dc1");
      expect(dcCall).toMatchObject({ name: "command: echo partial" });
      const dcResult = events.find((e) => e.type === "tool_result" && e.toolCallId === "dc1");
      expect(dcResult).toMatchObject({ output: "partial output", isError: true });
      if (dcResult?.type === "tool_result") {
        expect(dcResult.error).toContain("Incomplete: item started but never completed");
      }
      const orphan = events.find((e) => e.type === "tool_result" && e.toolCallId === "orphan1");
      expect(orphan).toMatchObject({ isError: true });

      // Interaction lifecycle → permission request/response, structured answer, interrupted error.
      const perms = events.filter((e) => e.type === "permission_request");
      expect(perms.some((e) => e.type === "permission_request" && e.requestId === "pint_a1" && e.title === "Approve: pnpm test")).toBe(true);
      expect(perms.some((e) => e.type === "permission_request" && e.requestId === "pint_q1")).toBe(true);
      expect(events.some((e) => e.type === "permission_response" && e.requestId === "pint_a1" && e.decision === "allow")).toBe(true);
      expect(
        events.some(
          (e) => e.type === "user_message" && e.text.includes("Build curated eval suite [value: 1]"),
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "error" &&
            e.message.includes("Host daemon restarted while awaiting user interaction"),
        ),
      ).toBe(true);

      // System/provider/turn errors and operations.
      const messages = events.filter((e) => e.type === "error").map((e) => (e.type === "error" ? e.message : ""));
      expect(messages.some((m) => m.includes("Thread interrupted because the host daemon disconnected"))).toBe(true);
      expect(messages.some((m) => m.includes("Thread interrupted: host-daemon-restarted"))).toBe(true);
      expect(messages.some((m) => m.includes("Provider error") && m.includes("Service temporarily overloaded"))).toBe(true);
      expect(messages.some((m) => m.includes("Antigravity Auto is unavailable"))).toBe(true);
      expect(messages.some((m) => m.includes("ACP agent exited"))).toBe(true);
      expect(messages.some((m) => m.includes("Cannot edit after compaction"))).toBe(true);
      expect(messages.some((m) => m.includes("boom"))).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("New prompts won’t include messages above"),
        ),
      ).toBe(true);

      // Compaction, context usage, usage deltas, idle statuses.
      expect(events.filter((e) => e.type === "compaction").length).toBe(2);
      expect(events.find((e) => e.type === "context_usage")).toMatchObject({
        usedTokens: 482991,
        limitTokens: 1048576,
        usedPct: 46.1,
      });
      const usages = events.filter((e) => e.type === "usage");
      expect(usages).toHaveLength(2);
      expect(usages[0]).toMatchObject({
        inputTokens: 100,
        outputTokens: 50,
        reasoningTokens: 10,
        cacheReadTokens: 20,
        cacheWriteTokens: 5,
      });
      expect(usages[1]).toMatchObject({
        inputTokens: 50,
        outputTokens: 50,
        reasoningTokens: 10,
        cacheReadTokens: 10,
        cacheWriteTokens: 0,
      });
      expect(events.some((e) => e.type === "status" && e.status === "idle")).toBe(true);

      // Noise event types are never preserved as conversation messages.
      for (const noise of ["provider/unhandled", "turn/started", "thread/identity", "thread/extensionState/updated", "item/toolCall/progress"]) {
        expect(events.some((e) => e.type === "assistant_message" && e.text.includes(noise))).toBe(false);
      }
      // Child events never leak into the root thread.
      expect(events.some((e) => e.type === "user_message" && e.text === "Child task")).toBe(false);

      // Chronological order is monotonic in persisted creation time.
      const times = parsed.events!.map((e) => e.createdAt ?? 0);
      for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
