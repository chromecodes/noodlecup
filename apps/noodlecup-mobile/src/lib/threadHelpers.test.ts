import { describe, expect, it } from "vitest";
import {
  MAX_RELAY_ATTACHMENT_BASE64_BYTES,
  checkRelayAttachmentSize,
  contextToneVar,
  formatBytes,
  formatContextPillLabel,
  formatCostUsd,
  formatPermissionMode,
  formatTokenCount,
  isRelayTooLargeError,
  normalizeSafeUrl,
  parseCalloutHeader,
} from "./threadHelpers.js";

describe("threadHelpers", () => {
  it("formats token counts and costs honestly", () => {
    expect(formatTokenCount(null)).toBe("—");
    expect(formatTokenCount(undefined)).toBe("—");
    expect(formatTokenCount(450)).toBe("450");
    expect(formatTokenCount(12_345)).toBe("12.3k");
    expect(formatTokenCount(12_345, true)).toBe("~12.3k");
    expect(formatTokenCount(150_000)).toBe("150k");
    expect(formatTokenCount(1_250_000)).toBe("1.3M");
    expect(formatCostUsd(null)).toBe("—");
    expect(formatCostUsd(0)).toBe("$0.00");
    expect(formatCostUsd(0.0042)).toBe("$0.0042");
    expect(formatCostUsd(1.256)).toBe("$1.26");
  });

  it("formats bytes and enforces 120 KiB relay attachment cap", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(checkRelayAttachmentSize("a".repeat(MAX_RELAY_ATTACHMENT_BASE64_BYTES)).ok).toBe(true);
    const over = checkRelayAttachmentSize("a".repeat(MAX_RELAY_ATTACHMENT_BASE64_BYTES + 1));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.message).toContain("Too large for E2EE relay frame");
  });

  it("detects HTTP 413 relay frame errors", () => {
    expect(isRelayTooLargeError({ status: 413, message: "err" })).toBe(true);
    expect(isRelayTooLargeError(new Error("frame_too_large"))).toBe(true);
    expect(isRelayTooLargeError({ status: 404, message: "not found" })).toBe(false);
  });

  it("formats context pill labels and tone variables honestly", () => {
    expect(formatContextPillLabel(null)).toBe("—");
    const base = {
      profileId: "p1",
      harnessSessionId: null,
      usedTokens: 1000,
      limitTokens: 10000,
      usedPct: 10,
      estimated: false,
      lastCompactedAt: null,
      capabilities: { manualCompaction: true, contextUsage: true, fork: true, editMessage: false },
    };
    expect(formatContextPillLabel(base)).toBe("10%");
    expect(formatContextPillLabel({ ...base, estimated: true })).toBe("~10%");
    expect(formatContextPillLabel({ ...base, usedPct: null, usedTokens: 2500, estimated: true })).toBe("~2.5k");
    expect(contextToneVar(null)).toBe("var(--muted-foreground)");
    expect(contextToneVar(50)).toBe("var(--primary)");
    expect(contextToneVar(80)).toBe("var(--warning)");
    expect(contextToneVar(95)).toBe("var(--destructive)");
  });

  it("parses GFM callout headers", () => {
    expect(parseCalloutHeader("[!NOTE]\nHello world")).toEqual({ kind: "NOTE", body: "Hello world" });
    expect(parseCalloutHeader("[!warning]\nCareful")).toEqual({ kind: "WARNING", body: "Careful" });
    expect(parseCalloutHeader("Plain quote")).toBeNull();
  });

  it("normalizes safe http/https URLs and rejects unsafe schemes", () => {
    expect(normalizeSafeUrl("example.com")).toBe("https://example.com/");
    expect(normalizeSafeUrl("http://localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(normalizeSafeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeSafeUrl("")).toBeNull();
  });

  it("formats domain permission modes", () => {
    expect(formatPermissionMode("prompt")).toBe("Prompt");
    expect(formatPermissionMode("auto")).toBe("Auto");
    expect(formatPermissionMode(null)).toBe("Prompt");
  });
});
