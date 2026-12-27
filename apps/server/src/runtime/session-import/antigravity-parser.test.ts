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
