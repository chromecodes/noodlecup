import { describe, expect, it } from "vitest";
import type { ExternalBbEventRow } from "@noodlecup/db";
import { parseBbEvents } from "./bb-parser.js";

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
