import { describe, expect, it } from "vitest";
import { formatBytes, relayHostLabel } from "./format.js";

describe("formatBytes", () => {
  it("renders bytes under 1 KiB as integers", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(7)).toBe("7 B");
    expect(formatBytes(1023)).toBe("1023 B");
  });

  it("renders KiB/MB with one decimal under 10, none above", () => {
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(48 * 1024)).toBe("48 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(20 * 1024 * 1024)).toBe("20 MB");
  });

  it("falls back to an honest dash for non-finite or negative input", () => {
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
  });
});

describe("relayHostLabel", () => {
  it("extracts the host from a real relay URL", () => {
    expect(relayHostLabel("wss://relay.example.com/room/abc")).toBe("relay.example.com");
    expect(relayHostLabel("https://relay:4318")).toBe("relay:4318");
  });

  it("returns the raw string when unparseable and a dash when absent", () => {
    expect(relayHostLabel("not a url")).toBe("not a url");
    expect(relayHostLabel(null)).toBe("—");
    expect(relayHostLabel(undefined)).toBe("—");
    expect(relayHostLabel("")).toBe("—");
  });
});
