import { describe, expect, it } from "vitest";
import type { ExternalT3MessageRow, ExternalT3TurnItemRow } from "@noodlecup/db";
import { parseT3MessagesAndItems } from "./t3-parser.js";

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
