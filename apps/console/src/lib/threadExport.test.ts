import { describe, expect, it } from "vitest";
import { exportFileName, exportMimeType, timelineToJson, timelineToMarkdown } from "./threadExport.js";
import type { TimelineItem } from "./timeline.js";

const items: TimelineItem[] = [
  { kind: "user", key: "s1", text: "Fix the bug", seq: 1 },
  { kind: "assistant", key: "s2", text: "Done — fixed it.", streaming: false, seq: 2 },
  { kind: "tool", key: "s3", toolCallId: "t1", name: "bash", output: "ok", done: true, seq: 3 },
  { kind: "error", key: "s4", message: "something broke" },
  { kind: "compaction", key: "s5", status: "completed" },
  { kind: "handoff", key: "s6", profileName: "pi" },
];

describe("timelineToMarkdown", () => {
  it("renders user/assistant/tool/error/lifecycle rows", () => {
    const md = timelineToMarkdown("My Thread", items);
    expect(md).toContain("# My Thread");
    expect(md).toContain("## User");
    expect(md).toContain("Fix the bug");
    expect(md).toContain("## Assistant");
    expect(md).toContain("Done — fixed it.");
    expect(md).toContain("### Tool · bash");
    expect(md).toContain("ok");
    expect(md).toContain("**Error:** something broke");
    expect(md).toContain("_Context compaction: completed_");
    expect(md).toContain("_Handoff to pi_");
  });

  it("falls back to a generic title and skips empty assistant text", () => {
    const md = timelineToMarkdown("  ", [{ kind: "assistant", key: "a", text: "   ", streaming: false }]);

    expect(md).toContain("# Untitled thread");
    expect(md).not.toContain("## Assistant");
  });
});

describe("timelineToJson", () => {
  it("emits parseable JSON with metadata + items", () => {
    const parsed = JSON.parse(timelineToJson("thr_1", "T", items)) as {
      threadId: string;
      title: string;
      items: TimelineItem[];
    };
    expect(parsed.threadId).toBe("thr_1");
    expect(parsed.title).toBe("T");
    expect(parsed.items).toHaveLength(items.length);
    expect(parsed.items[0]!.kind).toBe("user");
  });
});

describe("exportFileName / exportMimeType", () => {
  it("slugifies the title and picks the extension", () => {
    expect(exportFileName("My Cool Thread!", "md")).toBe("my-cool-thread.md");
    expect(exportFileName("My Cool Thread!", "json")).toBe("my-cool-thread.json");
    expect(exportFileName("!!!", "md")).toBe("thread.md");
  });

  it("maps formats to mime types", () => {
    expect(exportMimeType("md")).toContain("text/markdown");
    expect(exportMimeType("json")).toContain("application/json");
  });
});
