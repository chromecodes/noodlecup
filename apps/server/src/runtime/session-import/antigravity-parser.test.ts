import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverAntigravityTranscripts, parseAntigravityTranscriptFile, stripAntigravityWrapper } from "./antigravity-parser.js";

/**
 * Synthetic Antigravity transcript fixture (zero private data) mirroring the
 * verified line shape: `{ step_index, source, type, status, created_at,
 * content, model?, input_tokens?, ... }`.
 */

let root: string;
let brainId = "11111111-2222-3333-4444-555555555555";
let transcriptPath: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "nc-agy-"));
  transcriptPath = join(root, brainId, ".system_generated", "logs", "transcript.jsonl");
  mkdirSync(join(root, brainId, ".system_generated", "logs"), { recursive: true });
  const lines = [
    JSON.stringify({
      step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE",
      created_at: "2026-01-01T00:00:00Z",
      content: "<USER_REQUEST>\nfix the login bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is irrelevant\n</ADDITIONAL_METADATA>",
    }),
    JSON.stringify({
      step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE",
      created_at: "2026-01-01T00:00:05Z", model: "gemini-test", input_tokens: 1000, cache_read_tokens: 0, output_tokens: 42,
      content: "On it — patching the login flow.",
    }),
    JSON.stringify({ step_index: 2, source: "SYSTEM", type: "SOME_UNKNOWN_STEP", status: "DONE", created_at: "2026-01-01T00:00:06Z", content: "ignored" }),
    "corrupted{{{json",
    JSON.stringify({
      step_index: 3, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE",
      created_at: "2026-01-01T00:01:00Z", content: "<USER_REQUEST>thanks!</USER_REQUEST>",
    }),
  ];
  writeFileSync(transcriptPath, `${lines.join("\n")}\n`);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("stripAntigravityWrapper", () => {
  it("removes the USER_REQUEST wrapper and metadata block", () => {
    const out = stripAntigravityWrapper("<USER_REQUEST>\nhello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nsecret-ish context\n</ADDITIONAL_METADATA>");
    expect(out).toBe("hello");
  });

  it("handles truncated wrappers gracefully", () => {
    expect(stripAntigravityWrapper("<USER_REQUEST>\npartial text")).toBe("partial text");
    expect(stripAntigravityWrapper("plain text")).toBe("plain text");
  });
});

describe("parseAntigravityTranscriptFile", () => {
  it("parses user/assistant turns with honest tokens and skips unknown types", () => {
    const parsed = parseAntigravityTranscriptFile(transcriptPath, brainId);
    expect(parsed.id).toBe(brainId);
    expect(parsed.model).toBe("gemini-test");
    expect(parsed.createdAt).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(parsed.updatedAt).toBe(Date.parse("2026-01-01T00:01:00Z"));
    expect(parsed.title).toBe("fix the login bug");
    expect(parsed.messages).toHaveLength(3); // unknown step + corrupt line skipped
    const [user1, assistant, user2] = parsed.messages;
    expect(user1!.role).toBe("user");
    expect(user1!.text).toBe("fix the login bug"); // metadata block stripped
    expect(assistant!.role).toBe("assistant");
    expect(assistant!.text).toBe("On it — patching the login flow.");
    expect(assistant!.usage).toEqual({ inputTokens: 1000, outputTokens: 42, costUsd: null }); // no cost in source → null
    expect(user2!.text).toBe("thanks!");
  });

  it("returns an honest empty result for unreadable files", () => {
    const parsed = parseAntigravityTranscriptFile(join(root, "missing", "transcript.jsonl"), "x");
    expect(parsed.messages).toEqual([]);
  });

  it("emits a lossless event stream covering every real line type without inline base64", () => {
    const richRoot = mkdtempSync(join(tmpdir(), "nc-agy-rich-"));
    try {
      const richPath = join(richRoot, "transcript.jsonl");
      const lines = [
        JSON.stringify({
          step_index: 0,
          source: "USER_EXPLICIT",
          type: "USER_INPUT",
          status: "DONE",
          created_at: "2026-03-01T00:00:00Z",
          content: "<USER_REQUEST>\nrich task\n</USER_REQUEST>",
          media: [{ mime_type: "image/png", uri: "file:///tmp/shot.png", data: "BASE64SECRET" }],
        }),
        JSON.stringify({
          step_index: 1,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-03-01T00:00:05Z",
          model: "gemini-test",
          input_tokens: 1000,
          cache_read_tokens: 25,
          output_tokens: 42,
          thinking: "planning the patch",
          content: "the plan",
          tool_calls: [{ id: "call_1", name: "run_command", args: { CommandLine: "ls" } }],
        }),
        JSON.stringify({
          step_index: 2,
          source: "MODEL",
          type: "CODE_ACTION",
          status: "DONE",
          created_at: "2026-03-01T00:00:10Z",
          command: "ls -la",
          content: "output text",
        }),
        JSON.stringify({
          step_index: 3,
          source: "MODEL",
          type: "ERROR_MESSAGE",
          status: "ERROR",
          created_at: "2026-03-01T00:00:15Z",
          error: "boom",
          error_code: "E_FAIL",
          content: "failed content",
        }),
        JSON.stringify({ step_index: 4, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", created_at: "2026-03-01T00:00:20Z", content: "sys note" }),
        JSON.stringify({ step_index: 5, source: "SYSTEM", type: "EPHEMERAL_MESSAGE", status: "DONE", created_at: "2026-03-01T00:00:25Z", content: "ephemeral note" }),
        JSON.stringify({
          step_index: 6,
          source: "MODEL",
          type: "CHECKPOINT",
          status: "DONE",
          created_at: "2026-03-01T00:00:30Z",
          content: "checkpoint summary",
          tokens: { input: 100 },
        }),
        JSON.stringify({ step_index: 7, source: "SYSTEM", type: "CONVERSATION_HISTORY", status: "DONE", created_at: "2026-03-01T00:00:35Z", content: "old history" }),
        JSON.stringify({ step_index: 8, source: "MODEL", type: "WEIRD_FUTURE", status: "DONE", created_at: "2026-03-01T00:00:40Z", content: "weird" }),
      ];
      writeFileSync(richPath, `${lines.join("\n")}\n`);
      const parsed = parseAntigravityTranscriptFile(richPath, "rich-brain");
      expect(parsed.events).toBeDefined();
      const events = parsed.events!.map((e) => e.event);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("BASE64SECRET");

      const user = events.find((e) => e.type === "user_message" && e.text.includes("rich task"));
      expect(user).toBeDefined();
      if (user?.type === "user_message") {
        expect(user.text).toContain('media: [{"mime_type":"image/png","uri":"file:///tmp/shot.png"}]');
      }

      expect(events.some((e) => e.type === "thinking" && e.text === "planning the patch")).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && e.text === "the plan")).toBe(true);
      expect(events.some((e) => e.type === "usage" && e.inputTokens === 1000 && e.outputTokens === 42 && e.cacheReadTokens === 25 && !("costUsd" in e))).toBe(true);
      const plannerCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "agy_plan_1_0");
      expect(plannerCall).toMatchObject({
        name: "run_command",
        input: { args: { CommandLine: "ls" }, id: "call_1" },
      });

      const codeCall = events.find((e) => e.type === "tool_call" && e.name === "code_action");
      expect(codeCall).toBeDefined();
      if (codeCall?.type === "tool_call") {
        const input = codeCall.input as Record<string, unknown>;
        expect(input.command).toBe("ls -la");
        expect(input.step_index).toBe(2);
      }
      const codeCallId = codeCall?.type === "tool_call" ? codeCall.toolCallId : "";
      const codeResult = events.find((e) => e.type === "tool_result" && e.toolCallId === codeCallId);
      expect(codeResult).toMatchObject({ output: "output text", isError: false });

      const errorEvent = events.find((e) => e.type === "error" && e.message.includes("boom"));
      expect(errorEvent).toBeDefined();
      if (errorEvent?.type === "error") {
        expect(errorEvent.message).toContain("error_code: E_FAIL");
        expect(errorEvent.message).toContain("failed content");
      }

      expect(events.some((e) => e.type === "assistant_message" && e.text === "[SYSTEM_MESSAGE]\nsys note")).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && e.text === "[EPHEMERAL_MESSAGE]\nephemeral note")).toBe(true);
      expect(events.some((e) => e.type === "compaction" && e.status === "completed")).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[Checkpoint summary]") &&
            e.text.includes("checkpoint summary") &&
            e.text.includes('tokens: {"input":100}'),
        ),
      ).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && e.text.includes("[CONVERSATION_HISTORY]") && e.text.includes("old history"))).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && e.text.includes("[WEIRD_FUTURE]") && e.text.includes("weird"))).toBe(true);

      const times = parsed.events!.map((e) => e.createdAt ?? 0);
      for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
    } finally {
      rmSync(richRoot, { recursive: true, force: true });
    }
  });
});

describe("discoverAntigravityTranscripts", () => {
  it("finds transcripts under brain roots", () => {
    const { files, error } = discoverAntigravityTranscripts([root]);
    expect(error).toBeNull();
    expect(files).toHaveLength(1);
    expect(files[0]!.id).toBe(brainId);
  });

  it("missing roots are an honest empty result", () => {
    const { files, error } = discoverAntigravityTranscripts([join(root, "nope")]);
    expect(files).toEqual([]);
    expect(error).toBeNull();
  });
});
