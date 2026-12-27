import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePiSessionFile, discoverPiSessionFiles } from "./pi-parser.js";

/**
 * Synthetic Pi JSONL fixture (zero private data) mirroring the verified
 * on-disk format: session header, model_change, user/assistant/toolResult
 * messages with real usage shapes.
 */

let dir: string;
let filePath: string;

const SYNTHETIC_TOKEN = "sk-ant-synthetic0000000000";

beforeAll(() => {
  dir = join(mkdtempSync(join(tmpdir(), "nc-pi-parser-")), "sessions", "--home-demo--");
  mkdirSync(dir, { recursive: true });
  filePath = join(dir, "2026-01-01T00-00-00-000Z_sess-uuid-1.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: "sess-uuid-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/home/demo" }),
    JSON.stringify({ type: "model_change", id: "e1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", provider: "acme", modelId: "large" }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:02.000Z", message: { role: "user", content: [{ type: "text", text: `deploy with key ${SYNTHETIC_TOKEN} please` }], timestamp: "2026-01-01T00:00:02.000Z" } }),
    "this is not json{{{",
    JSON.stringify({ type: "message", id: "m2", parentId: "m1", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "assistant", content: [
      { type: "thinking", thinking: "Let me think", text: "inner thought" },
      { type: "text", text: "Running the deploy now." },
      { type: "toolCall", id: "call_9", name: "bash", arguments: "{}" },
    ], api: "x", provider: "acme", model: "acme/large", usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 120, cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 } }, stopReason: "toolUse", timestamp: "2026-01-01T00:00:03.000Z", responseId: "r1" } }),
    JSON.stringify({ type: "message", id: "m3", parentId: "m2", timestamp: "2026-01-01T00:00:04.000Z", message: { role: "toolResult", toolCallId: "call_9", toolName: "bash", content: [{ type: "text", text: "deployed ok" }], isError: false, timestamp: "2026-01-01T00:00:04.000Z" } }),
    JSON.stringify({ type: "message", id: "m4", parentId: "m3", timestamp: "2026-01-01T00:00:05.000Z", message: { role: "system", content: [{ type: "text", text: "system note" }] } }),
  ];
  writeFileSync(filePath, `${lines.join("\n")}\n`);
});

afterAll(() => {
  rmSync(join(dir, "..", ".."), { recursive: true, force: true });
});

describe("parsePiSessionFile", () => {
  it("parses header, model, and conversation turns with honest usage", () => {
    const parsed = parsePiSessionFile(filePath);
    expect(parsed.id).toBe("sess-uuid-1");
    expect(parsed.subtitle).toBe("/home/demo");
    expect(parsed.model).toBe("acme/large");
    expect(parsed.createdAt).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(parsed.updatedAt).toBe(Date.parse("2026-01-01T00:00:05.000Z"));
    // user + assistant only; system lines and the malformed line are skipped.
    expect(parsed.messages).toHaveLength(2);
    const user = parsed.messages[0]!;
    expect(user.role).toBe("user");
    expect(user.text).toContain(SYNTHETIC_TOKEN); // redaction happens at import, not parse
    const assistant = parsed.messages[1]!;
    expect(assistant.role).toBe("assistant");
    expect(assistant.text).toBe("Running the deploy now.");
    expect(assistant.thinking).toBe("inner thought");
    expect(assistant.model).toBe("acme/large");
    // Real Pi reasoning/cache fields pass through honestly (0 stays 0, absent stays null).
    expect(assistant.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.003,
    });
    expect(assistant.tools).toEqual([{ id: "call_9", name: "bash", output: "deployed ok", isError: false }]);
  });

  it("falls back to the filename stem when the header id is missing", () => {
    const orphan = join(dir, "2026-01-02T00-00-00-000Z_orphan-id.jsonl");
    writeFileSync(orphan, JSON.stringify({ type: "message", id: "x", timestamp: "2026-01-02T00:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "hi" }] } }));
    const parsed = parsePiSessionFile(orphan);
    expect(parsed.id).toBe("orphan-id");
  });

  it("returns an honest empty result for unreadable files", () => {
    const parsed = parsePiSessionFile(join(dir, "missing.jsonl"));
    expect(parsed.messages).toEqual([]);
    expect(parsed.id).toBe("");
  });

  it("emits a lossless chronological event stream with tool inputs, outputs, thinking and usage", () => {
    const parsed = parsePiSessionFile(filePath);
    expect(parsed.events).toBeDefined();
    const events = parsed.events!.map((e) => e.event);
    expect(events.some((e) => e.type === "user_message" && e.text.includes(SYNTHETIC_TOKEN))).toBe(true);
    expect(events.some((e) => e.type === "thinking" && e.text === "inner thought")).toBe(true);
    expect(events.some((e) => e.type === "assistant_message" && e.text === "Running the deploy now.")).toBe(true);
    expect(events.some((e) => e.type === "tool_call" && e.toolCallId === "call_9" && e.name === "bash" && e.input !== undefined && JSON.stringify(e.input) === "{}" )).toBe(true);
    expect(events.some((e) => e.type === "tool_result" && e.toolCallId === "call_9" && e.output === "deployed ok" && e.isError === false)).toBe(true);
    expect(
      events.some(
        (e) => e.type === "usage" && e.inputTokens === 100 && e.outputTokens === 20 && e.costUsd === 0.003,
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === "assistant_message" && e.text === "[system] system note")).toBe(true);
    // Malformed JSON line is skipped honestly; event count stays finite/ordered.
    const times = parsed.events!.map((e) => e.createdAt ?? 0);
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
  });

  it("preserves every line type (custom, compaction, media descriptors, unknown) without leaking inline base64", () => {
    const richPath = join(dir, "2026-01-03T00-00-00-000Z_sess-rich.jsonl");
    const lines = [
      JSON.stringify({ type: "session", version: 3, id: "sess-rich", timestamp: "2026-01-03T00:00:00.000Z", cwd: "/home/demo" }),
      JSON.stringify({ type: "thinking_level_change", id: "e0", timestamp: "2026-01-03T00:00:00.500Z", level: "high" }),
      JSON.stringify({ type: "custom", id: "e1", timestamp: "2026-01-03T00:00:01.000Z", customType: "hook", data: { a: 1 } }),
      JSON.stringify({ type: "custom_message", id: "e2", timestamp: "2026-01-03T00:00:02.000Z", customType: "note", content: "hello", display: true, details: { x: 1 } }),
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "2026-01-03T00:00:03.000Z",
        message: {
          role: "assistant",
          timestamp: "2026-01-03T00:00:03.000Z",
          content: [
            { type: "thinking", thinking: "deep thought", thinkingSignature: "sig" },
            { type: "text", text: "answer text" },
            { type: "toolCall", id: "c1", name: "bash", arguments: "{\"cmd\":\"ls\"}" },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        id: "m2",
        timestamp: "2026-01-03T00:00:04.000Z",
        message: {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "bash",
          content: [
            { type: "text", text: "done" },
            { type: "image", data: "BASE64SECRETPAYLOAD", mimeType: "image/png" },
          ],
          isError: false,
          timestamp: "2026-01-03T00:00:04.000Z",
        },
      }),
      JSON.stringify({
        type: "compaction",
        id: "cmp1",
        timestamp: "2026-01-03T00:00:05.000Z",
        summary: "compacted prose",
        tokensBefore: 123,
        firstKeptEntryId: "e1",
        usage: { input: 5, output: 2, cost: { total: 0.5 } },
        details: { x: 1 },
        fromHook: true,
        systemMessage: { note: "kept" },
      }),
      JSON.stringify({ type: "future_event", timestamp: "2026-01-03T00:00:06.000Z", payload: { foo: "bar" } }),
    ];
    writeFileSync(richPath, `${lines.join("\n")}\n`);
    const parsed = parsePiSessionFile(richPath);
    const events = parsed.events!.map((e) => e.event);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("BASE64SECRETPAYLOAD");

    expect(events.some((e) => e.type === "assistant_message" && e.text.includes("[Custom event: hook]") && e.text.includes('"a":1'))).toBe(true);
    expect(events.some((e) => e.type === "assistant_message" && e.text.includes("[custom_message: note]") && e.text.includes("details: {\"x\":1}") && e.text.includes("display: true"))).toBe(true);
    expect(events.some((e) => e.type === "thinking" && e.text === "deep thought")).toBe(true);
    expect(events.some((e) => e.type === "assistant_message" && e.text === "answer text")).toBe(true);
    expect(events.some((e) => e.type === "tool_call" && e.toolCallId === "c1" && e.name === "bash" && JSON.stringify(e.input) === '{"cmd":"ls"}')).toBe(true);
    const result = events.find((e) => e.type === "tool_result" && e.toolCallId === "c1");
    expect(result).toBeDefined();
    if (result?.type === "tool_result") {
      expect(result.name).toBe("bash");
      expect(result.output).toContain("done");
      expect(result.output).toContain('[image: {"mimeType":"image/png"}]');
      expect(result.isError).toBe(false);
    }
    expect(events.some((e) => e.type === "compaction" && e.compactionId === "cmp1" && e.status === "completed")).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "assistant_message" &&
          e.text.includes("[Compaction summary]") &&
          e.text.includes("compacted prose") &&
          e.text.includes("tokensBefore: 123") &&
          e.text.includes("firstKeptEntryId: e1") &&
          e.text.includes("fromHook: true") &&
          e.text.includes("kept"),
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === "usage" && e.inputTokens === 5 && e.outputTokens === 2 && e.costUsd === 0.5)).toBe(true);
    expect(events.some((e) => e.type === "assistant_message" && e.text.includes("[Pi event: future_event]") && e.text.includes('"foo":"bar"'))).toBe(true);
    expect(serialized).not.toContain("thinking_level_change");
  });
});

describe("discoverPiSessionFiles", () => {
  it("discovers session files under the root", () => {
    const { files, error } = discoverPiSessionFiles(join(dir, ".."));
    expect(error).toBeNull();
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(files.some((f) => f.id === "sess-uuid-1")).toBe(true);
  });

  it("returns an empty honest result for a missing root", () => {
    const { files, error } = discoverPiSessionFiles(join(dir, "nope"));
    expect(files).toEqual([]);
    expect(error).toBeNull(); // ENOENT is "not available", not an error
  });
});
