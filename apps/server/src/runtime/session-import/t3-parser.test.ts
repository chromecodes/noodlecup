import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeSyntheticLosslessT3Db,
  type ExternalT3MessageRow,
  type ExternalT3TurnItemRow,
} from "@noodlecup/db";
import { loadT3Session, parseT3MessagesAndItems } from "./t3-parser.js";

describe("parseT3MessagesAndItems", () => {
  it("merges user/assistant messages with run-scoped reasoning and tools", () => {
    const messages: ExternalT3MessageRow[] = [
      {
        id: "m1",
        threadId: "t3_1",
        role: "user",
        payloadJson: JSON.stringify({ runId: "r1", text: "Add bb importer" }),
        createdAt: 1000,
      },
      {
        id: "m2",
        threadId: "t3_1",
        role: "assistant",
        payloadJson: JSON.stringify({ runId: "r1", text: "Done!" }),
        createdAt: 2000,
      },
    ];
    const items: ExternalT3TurnItemRow[] = [
      {
        id: "i1",
        threadId: "t3_1",
        runId: "r1",
        ordinal: 1,
        status: "completed",
        payloadJson: JSON.stringify({ type: "reasoning", text: "Reading schema" }),
        startedAt: 1100,
        completedAt: 1200,
      },
      {
        id: "i2",
        threadId: "t3_1",
        runId: "r1",
        ordinal: 2,
        status: "completed",
        payloadJson: JSON.stringify({ type: "dynamic_tool", toolName: "read_file", output: "ok" }),
        startedAt: 1300,
        completedAt: 1400,
      },
      {
        id: "i3",
        threadId: "t3_1",
        runId: "r1",
        ordinal: 3,
        status: "completed",
        payloadJson: JSON.stringify({ type: "file_change", fileName: "importer.ts", operation: "edit" }),
        startedAt: 1500,
        completedAt: 1600,
      },
    ];

    const msgs = parseT3MessagesAndItems(messages, items);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ role: "user", text: "Add bb importer", usage: null });
    expect(msgs[1]).toMatchObject({
      role: "assistant",
      text: "Done!",
      thinking: "Reading schema",
      usage: null,
    });
    expect(msgs[1]?.tools).toEqual([
      { id: "i2", name: "read_file", output: "ok" },
      { id: "i3", name: "edit: importer.ts" },
    ]);
  });

  it("ignores non-user/assistant roles and malformed JSON safely", () => {
    const msgs = parseT3MessagesAndItems(
      [
        { id: "s1", threadId: "t", role: "system", payloadJson: JSON.stringify({ text: "ignore" }), createdAt: 1 },
        { id: "u1", threadId: "t", role: "user", payloadJson: "{invalid", createdAt: 2 },
      ],
      [],
    );
    expect(msgs).toEqual([]);
  });
});

describe("loadT3Session lossless event stream", () => {
  it("reconciles message rows, maps all 18 real item types and preserves summaries/unknown payloads", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-t3-lossless-"));
    try {
      const dbPath = join(dir, "statev2.sqlite");
      writeSyntheticLosslessT3Db(dbPath);
      const parsed = loadT3Session(dbPath, "t3_lossless")!;
      expect(parsed.id).toBe("t3_lossless");
      expect(parsed.events).toBeDefined();
      const events = parsed.events!.map((e) => e.event);

      // Message reconciliation: message rows matched by messageId or encoded id
      // are emitted once (from the richer item payload), unmatched rows still merge.
      const userMessages = events.filter((e) => e.type === "user_message");
      expect(userMessages).toHaveLength(3);
      const mainUser = userMessages.find((e) => e.type === "user_message" && e.text.includes("Fix lossless import"));
      expect(mainUser).toBeDefined();
      if (mainUser?.type === "user_message") {
        expect(mainUser.text).toContain("senderThreadId: parent_thread_x");
        expect(mainUser.text).toContain("qwen4-35b");
        expect(mainUser.text).toContain("shot.png");
        expect(mainUser.text).toContain("freshContext: true");
      }
      expect(
        userMessages.some(
          (e) =>
            e.type === "user_message" &&
            e.text.includes("Background activity updated") &&
            e.text.includes("Background task completed."),
        ),
      ).toBe(true);
      expect(userMessages.some((e) => e.type === "user_message" && e.text === "Unmatched fallback message")).toBe(true);

      const assistant = events.find((e) => e.type === "assistant_message" && e.text.includes("On it — fixing now."));
      expect(assistant).toBeDefined();
      if (assistant?.type === "assistant_message") {
        expect(assistant.text).toContain("phase: final_answer");
        expect(assistant.text).toContain("mediaSizes:");
      }

      // Reasoning.
      expect(events.some((e) => e.type === "thinking" && e.text === "Thinking through import")).toBe(true);

      // Command execution pairs with real inputs/outputs/exit status.
      const cmdOk = events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_cmd_ok");
      expect(cmdOk).toMatchObject({
        name: "command: pnpm build",
        input: { input: "pnpm build", exitCode: 0, title: "Build", status: "completed" },
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_cmd_ok")).toMatchObject({
        output: "built ok",
      });
      const cmdFail = events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_cmd_fail");
      expect(cmdFail).toMatchObject({ output: "1 failed", isError: true });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_cmd_ok")).not.toMatchObject({ isError: true });

      // dynamic_tool pairs preserve structured input + outputs + failure flags.
      const readCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_tool_ok");
      expect(readCall).toMatchObject({ name: "read_file", input: { input: { path: "a.ts" }, title: "Read" } });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_tool_ok")).toMatchObject({
        output: "file body",
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_tool_fail")).toMatchObject({
        output: "permission denied",
        isError: true,
      });

      // File change/search/subagent/todo/checkpoint/user-input/interrupt items.
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_file")).toMatchObject({
        name: "edit: src/a.ts",
        input: { fileName: "src/a.ts", operation: "edit", additions: 1, deletions: 1, title: "Edit a.ts" },
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_search")).toMatchObject({
        name: "search: lossless",
        input: { pattern: "lossless", title: "Search" },
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_search")).toMatchObject({
        output: '[{"path":"a.ts","line":1,"preview":"lossless"}]',
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_subagent")).toMatchObject({
        name: "subagent: Audit",
        input: { subagentId: "sub_1", driver: "pi", prompt: "Audit schemas", title: "Audit" },
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_subagent")).toMatchObject({
        output: "Audit done",
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_todo")).toMatchObject({
        name: "todo_list: plan_1",
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_ckpt")).toMatchObject({
        name: "checkpoint: cp_1",
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_input")).toMatchObject({
        name: "user_input_request: req_1",
        input: { requestId: "req_1", questions: [{ id: "q1", prompt: "Choose?" }], title: "Question" },
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_input")).toMatchObject({
        output: '{"q1":"A"}',
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_int_req")).toMatchObject({
        name: "run_interrupt_request",
        input: { message: "Interrupt requested", title: "Interrupt" },
      });
      expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_int_res")).toMatchObject({
        name: "run_interrupt_result",
      });

      // Errors/notices preserve class, message, code, retry metadata.
      const errorEvent = events.find((e) => e.type === "error" && e.message.includes("Free usage limit reached"));
      expect(errorEvent).toBeDefined();
      if (errorEvent?.type === "error") {
        expect(errorEvent.message).toContain("class: provider_error");
        expect(errorEvent.message).toContain("code: provider.free-limit");
        expect(errorEvent.message).toContain("retryable: true");
      }
      expect(
        events.some(
          (e) => e.type === "error" && e.message.includes("[system_notice:warning] Heads up: check workspace"),
        ),
      ).toBe(true);

      // Compaction + handoff preserve summary prose as adjacent assistant messages.
      const compactions = events.filter((e) => e.type === "compaction");
      expect(compactions).toHaveLength(1);
      expect(compactions[0]).toMatchObject({ compactionId: "ti_compact", status: "completed" });
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[Compaction summary]") &&
            e.text.includes("Summary prose of compaction.") &&
            e.text.includes("driver: anthropic"),
        ),
      ).toBe(true);
      const handoffs = events.filter((e) => e.type === "handoff");
      expect(handoffs).toHaveLength(1);
      expect(handoffs[0]).toMatchObject({ profileName: "antigravity" });
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[Handoff: antigravity]") &&
            e.text.includes("Handoff summary prose.") &&
            e.text.includes("gemini-helium"),
        ),
      ).toBe(true);

      // Unknown future item type keeps the complete payload in tool input.
      const unknownCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "ti_unknown");
      expect(unknownCall).toMatchObject({
        name: "unknown_future_kind",
        input: { foo: "bar", title: "Unknown future", status: "completed" },
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "ti_unknown")).toBeDefined();

      // Chronological order is non-decreasing in event time.
      const times = parsed.events!.map((e) => e.createdAt ?? 0);
      for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
