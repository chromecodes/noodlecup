import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readOpencodeSessionTranscript,
  writeSyntheticOpencodeDb,
  type SyntheticOpencodeTranscriptMessage,
} from "@noodlecup/db";
import { loadOpencodeSession, parseOpencodeTranscriptEvents } from "./opencode-parser.js";

const TRANSCRIPT: SyntheticOpencodeTranscriptMessage[] = [
  {
    id: "msg_user",
    type: "user",
    seq: 1,
    timeCreated: 1000,
    data: {
      time: { created: 1000 },
      text: "run with sk-secret123456",
      files: [
        {
          type: "file",
          uri: "file:///work/a.pdf",
          mime: "application/pdf",
          name: "a.pdf",
          data: "BASE64SECRET",
        },
      ],
      extraField: { x: 1 },
    },
  },
  {
    id: "msg_assist",
    type: "assistant",
    seq: 2,
    timeCreated: 2000,
    data: {
      time: { created: 2000 },
      cost: 0.002,
      tokens: { input: 10, output: 5, reasoning: 3, cache: { read: 2, write: 1 } },
      model: { id: "m1", providerID: "p" },
    },
    parts: [
      { ordinal: 0, type: "reasoning", data: { text: "reasoning prose" } },
      { ordinal: 1, type: "text", data: { text: "final answer" } },
      {
        ordinal: 2,
        type: "tool",
        data: {
          id: "tool_1",
          name: "bash",
          state: {
            status: "completed",
            input: { command: "ls", token: "sk-secret123456" },
            output: "file list",
            metadata: { exit: 0 },
            title: "Run ls",
          },
        },
      },
      {
        ordinal: 3,
        type: "tool",
        data: {
          id: "tool_2",
          name: "grep",
          state: {
            status: "error",
            input: { pattern: "x" },
            error: { type: "ToolError", message: "permission denied", extra: "e" },
            content: [
              { type: "text", text: "partial" },
              { type: "file", uri: "file:///b.png", mime: "image/png", name: "b.png", data: "BASE64SECRET" },
            ],
          },
        },
      },
      {
        ordinal: 4,
        type: "file",
        data: { uri: "file:///c.png", mime: "image/png", name: "c.png", data: "BASE64SECRET" },
      },
      {
        ordinal: 5,
        type: "future_part",
        data: { some: "value", data: "BASE64SECRET" },
      },
    ],
  },
  {
    id: "msg_switch",
    type: "model-switched",
    seq: 3,
    data: { time: { created: 3000 }, model: { id: "claude-x" } },
  },
  {
    id: "msg_compact",
    type: "compaction",
    seq: 4,
    data: {
      time: { created: 4000 },
      status: "failed",
      reason: "context_overflow",
      error: { type: "CompactionError", message: "too big" },
      summary: "Summary prose",
      cost: 0.1,
      tokens: { input: 100, output: 50 },
      model: "m2",
    },
  },
  {
    id: "msg_idle_fail",
    type: "idle",
    seq: 5,
    data: {
      time: { created: 5000 },
      outcome: "failed",
      error: { type: "ProviderError", message: "rate limited", status: 429 },
      extra: "x",
    },
  },
  {
    id: "msg_idle_ok",
    type: "idle",
    seq: 6,
    data: { time: { created: 6000 }, outcome: "succeeded" },
  },
  {
    id: "msg_idle_cancel",
    type: "idle",
    seq: 7,
    data: { time: { created: 7000 }, outcome: "cancelled" },
  },
  {
    id: "msg_synthetic",
    type: "synthetic",
    seq: 8,
    data: { time: { created: 8000 }, text: "synthetic text", metadata: { a: 1 }, extra: 1 },
  },
  {
    id: "msg_system",
    type: "system",
    seq: 9,
    data: { time: { created: 9000 }, text: "system text", description: "desc" },
  },
  {
    id: "msg_unknown",
    type: "future_type",
    seq: 10,
    data: { time: { created: 9500 }, foo: "bar" },
    parts: [
      { ordinal: 0, type: "mystery", data: { nested: 1 } },
      { ordinal: 1, type: "raw", data: "{not-valid-json" },
    ],
  },
  {
    id: "msg_assist_fallback",
    type: "assistant",
    seq: 11,
    timeCreated: 10000,
    data: { time: { created: 10000 }, text: "fallback assistant text" },
    parts: [],
  },
];

describe("OpenCode lossless transcript event parser", () => {
  it("maps every real OpenCode message/part type in order, strips inline base64 and preserves tools/errors/usage", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-events-"));
    try {
      const dbPath = join(dir, "opencode.db");
      writeSyntheticOpencodeDb(dbPath, {
        sessionId: "ses_events",
        title: "Lossless",
        directory: "/work/demo",
        model: "session-model",
        createdAt: 1000,
        updatedAt: 10000,
        transcript: TRANSCRIPT,
      });
      const transcript = readOpencodeSessionTranscript(dbPath, "ses_events");
      expect(transcript.messages).toHaveLength(TRANSCRIPT.length);
      const events = parseOpencodeTranscriptEvents(transcript).map((e) => e.event);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("BASE64SECRET");

      // User message keeps files descriptors and extra payload fields.
      const user = events.find((e) => e.type === "user_message" && e.text.includes("run with sk-secret123456"));
      expect(user).toBeDefined();
      if (user?.type === "user_message") {
        expect(user.text).toContain('files: [{"type":"file","uri":"file:///work/a.pdf","mime":"application/pdf","name":"a.pdf"}]');
        expect(user.text).toContain('payload: {"extraField":{"x":1}}');
      }

      // Assistant parts: reasoning, text, tool pairs, media/future descriptors, usage.
      expect(events.some((e) => e.type === "thinking" && e.text === "reasoning prose")).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && e.text === "final answer")).toBe(true);

      const okCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "tool_1");
      expect(okCall).toMatchObject({
        name: "bash",
        input: {
          input: { command: "ls", token: "sk-secret123456" },
          status: "completed",
          metadata: { exit: 0 },
          title: "Run ls",
        },
      });
      expect(events.find((e) => e.type === "tool_result" && e.toolCallId === "tool_1")).toMatchObject({
        name: "bash",
        output: "file list",
        isError: false,
      });

      const errCall = events.find((e) => e.type === "tool_call" && e.toolCallId === "tool_2");
      expect(errCall).toMatchObject({ name: "grep", input: { input: { pattern: "x" }, status: "error" } });
      const errResult = events.find((e) => e.type === "tool_result" && e.toolCallId === "tool_2");
      expect(errResult).toBeDefined();
      if (errResult?.type === "tool_result") {
        expect(errResult.isError).toBe(true);
        expect(errResult.error).toContain("type: ToolError");
        expect(errResult.error).toContain("permission denied");
        expect(errResult.error).toContain('"extra":"e"');
        expect(errResult.output).toContain("partial");
        expect(errResult.output).toContain('[file: {"type":"file","uri":"file:///b.png","mime":"image/png","name":"b.png"}]');
      }

      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes('[file: {"uri":"file:///c.png","mime":"image/png","name":"c.png"}]'),
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[future_part:") &&
            e.text.includes('"some":"value"'),
        ),
      ).toBe(true);
      expect(events.some((e) => e.type === "usage" && e.inputTokens === 10 && e.outputTokens === 5 && e.reasoningTokens === 3 && e.cacheReadTokens === 2 && e.cacheWriteTokens === 1 && e.costUsd === 0.002)).toBe(true);

      // model-switched → handoff.
      expect(events.some((e) => e.type === "handoff" && e.profileName === "claude-x")).toBe(true);

      // compaction preserves failed status/error and summary prose as adjacent assistant message + usage.
      expect(events.some((e) => e.type === "compaction" && e.compactionId === "msg_compact" && e.status === "failed" && (e.error ?? "").includes("type: CompactionError") && (e.error ?? "").includes("reason: context_overflow"))).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[Compaction summary]") &&
            e.text.includes("Summary prose") &&
            e.text.includes('"model":"m2"'),
        ),
      ).toBe(true);
      expect(events.some((e) => e.type === "usage" && e.inputTokens === 100 && e.outputTokens === 50 && e.costUsd === 0.1)).toBe(true);

      // idle failed → error with details; succeeded → status only; cancelled → status + honest note.
      const idleError = events.find((e) => e.type === "error" && e.message.includes("ProviderError"));
      expect(idleError).toBeDefined();
      if (idleError?.type === "error") {
        expect(idleError.message).toContain("rate limited");
        expect(idleError.message).toContain("outcome: failed");
        expect(idleError.message).toContain('payload: {"extra":"x"}');
      }
      expect(events.filter((e) => e.type === "status" && e.status === "idle")).toHaveLength(2);
      expect(events.some((e) => e.type === "assistant_message" && e.text === "[idle: cancelled]")).toBe(true);

      // synthetic/system prefixes preserve metadata/description.
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[Synthetic]") &&
            e.text.includes("synthetic text") &&
            e.text.includes('metadata: {"a":1}') &&
            e.text.includes('payload: {"extra":1}'),
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.text.includes("[System]") &&
            e.text.includes("system text") &&
            e.text.includes("description: desc"),
        ),
      ).toBe(true);

      // Unknown message type keeps full data + ordered raw parts.
      const unknown = events.find((e) => e.type === "assistant_message" && e.text.startsWith("[OpenCode event: future_type]"));
      expect(unknown).toBeDefined();
      if (unknown?.type === "assistant_message") {
        expect(unknown.text).toContain('"foo":"bar"');
        expect(unknown.text).toContain('"type":"mystery"');
        // Raw non-JSON part data is preserved verbatim (JSON-escaped once, never double-encoded).
        expect(unknown.text).toContain('"{not-valid-json"');
      }

      // Assistant message with no parts still preserves data.text.
      expect(events.some((e) => e.type === "assistant_message" && e.text === "fallback assistant text")).toBe(true);

      // loadOpencodeSession returns both legacy preview messages and the lossless stream.
      const parsed = loadOpencodeSession(dbPath, "ses_events")!;
      expect(parsed.messages.length).toBeGreaterThanOrEqual(2);
      expect(parsed.events).toBeDefined();
      expect(parsed.events!.length).toBe(events.length);
      const times = parsed.events!.map((e) => e.createdAt ?? 0);
      for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
