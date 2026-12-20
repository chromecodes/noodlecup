import { describe, expect, it } from "vitest";
import { formatBytes, formatMessageWithAttachments, isTextLikeFile } from "./attachments.js";
import { BUILTIN_SKILLS, filterPrompts } from "./prompts.js";

describe("attachment helpers", () => {
  it("formats byte sizes and detects text-like files", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(isTextLikeFile({ name: "notes.md", type: "" })).toBe(true);
    expect(isTextLikeFile({ name: "data.json", type: "application/json" })).toBe(true);
    expect(isTextLikeFile({ name: "photo.png", type: "image/png" })).toBe(false);
  });

  it("serializes inline text and binary/image attachment placeholders cleanly", () => {
    const out = formatMessageWithAttachments("Check these", [
      { id: "1", name: "a.ts", mimeType: "text/plain", size: 12, kind: "file", textContent: "const x = 1;" },
      { id: "2", name: "shot.png", mimeType: "image/png", size: 4096, kind: "image" },
    ]);
    expect(out).toContain("Check these");
    expect(out).toContain("Attached file `a.ts` (12 B)");
    expect(out).toContain("const x = 1;");
    expect(out).toContain("[Attached image: shot.png (image/png, 4.0 KB)");
  });
});

describe("prompt & skill helpers", () => {
  it("filters prompts case-insensitively and exposes built-in skills", () => {
    const list = [
      { id: "1", title: "Bug triage", content: "Find root cause", createdAt: 1 },
      { id: "2", title: "Docs", content: "Write README", createdAt: 2 },
    ];
    expect(filterPrompts(list, "ROOT")).toHaveLength(1);
    expect(filterPrompts(list, "")).toHaveLength(2);
    expect(BUILTIN_SKILLS.length).toBeGreaterThanOrEqual(3);
  });
});
