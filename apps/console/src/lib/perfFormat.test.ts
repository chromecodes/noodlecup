import { describe, expect, it } from "vitest";
import {
  formatActiveCount,
  formatCls,
  formatCpuPct,
  formatJsonBody,
  formatLatencyMs,
  formatMemoryBytes,
  formatProcessLoadLine,
  formatRssVsHost,
  formatUptime,
  formatWebVital,
  parseWebVitals,
} from "./perfFormat.js";

describe("formatLatencyMs", () => {
  it("formats sub-second latencies", () => {
    expect(formatLatencyMs(0)).toBe("<1 ms");
    expect(formatLatencyMs(0.4)).toBe("<1 ms");
    expect(formatLatencyMs(1)).toBe("1 ms");
    expect(formatLatencyMs(42.6)).toBe("43 ms");
    expect(formatLatencyMs(999)).toBe("999 ms");
  });

  it("formats seconds and minutes", () => {
    expect(formatLatencyMs(1500)).toBe("1.5 s");
    expect(formatLatencyMs(59_900)).toBe("59.9 s");
    expect(formatLatencyMs(125_000)).toBe("2m 5s");
    expect(formatLatencyMs(120_000)).toBe("2m");
  });

  it("never fabricates unreported values", () => {
    expect(formatLatencyMs(null)).toBe("—");
    expect(formatLatencyMs(undefined)).toBe("—");
    expect(formatLatencyMs(-5)).toBe("—");
    expect(formatLatencyMs(Number.NaN)).toBe("—");
  });
});

describe("formatMemoryBytes", () => {
  it("formats binary units up to TB", () => {
    expect(formatMemoryBytes(0)).toBe("0 B");
    expect(formatMemoryBytes(512)).toBe("512 B");
    expect(formatMemoryBytes(1024)).toBe("1.0 KB");
    expect(formatMemoryBytes(1536)).toBe("1.5 KB");
    expect(formatMemoryBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatMemoryBytes(1.2 * 1024 * 1024 * 1024)).toBe("1.2 GB");
    expect(formatMemoryBytes(16 * 1024 * 1024 * 1024)).toBe("16.0 GB");
    expect(formatMemoryBytes(2 * 1024 ** 4)).toBe("2.0 TB");
  });

  it("null stays null", () => {
    expect(formatMemoryBytes(null)).toBe("—");
    expect(formatMemoryBytes(undefined)).toBe("—");
    expect(formatMemoryBytes(-1)).toBe("—");
  });
});

describe("formatRssVsHost / formatActiveCount / formatProcessLoadLine", () => {
  it("builds the honest pill line", () => {
    expect(formatRssVsHost(1.2 * 1024 ** 3, 16 * 1024 ** 3)).toBe("1.2 GB / 16.0 GB");
    expect(formatActiveCount(4)).toBe("4 running");
    expect(formatActiveCount(1)).toBe("1 running");
    expect(
      formatProcessLoadLine({
        activeCount: 4,
        totalRssBytes: 1.2 * 1024 ** 3,
        hostTotalMemBytes: 16 * 1024 ** 3,
        hostFreeMemBytes: 8 * 1024 ** 3,
        tmuxAvailable: true,
      }),
    ).toBe("4 running · 1.2 GB / 16.0 GB");
  });

  it("degrades to dashes when parts are unreported", () => {
    expect(formatProcessLoadLine(null)).toBe("—");
    expect(formatProcessLoadLine(undefined)).toBe("—");
    expect(
      formatProcessLoadLine({
        activeCount: 0,
        totalRssBytes: null,
        hostTotalMemBytes: null,
        hostFreeMemBytes: null,
        tmuxAvailable: false,
      }),
    ).toBe("0 running · — / —");
    expect(formatActiveCount(null)).toBe("—");
  });
});

describe("formatCpuPct", () => {
  it("formats percentages honestly", () => {
    expect(formatCpuPct(0)).toBe("0.0%");
    expect(formatCpuPct(12.34)).toBe("12.3%");
    expect(formatCpuPct(null)).toBe("—");
  });
});

describe("formatUptime", () => {
  const now = 1_700_000_000_000;
  it("formats relative uptime", () => {
    expect(formatUptime(now - 30_000, now)).toBe("just started");
    expect(formatUptime(now - 5 * 60_000, now)).toBe("5m");
    expect(formatUptime(now - (2 * 60 + 13) * 60_000, now)).toBe("2h 13m");
    expect(formatUptime(now - 3 * 86_400_000, now)).toBe("3d");
    expect(formatUptime(now - (3 * 86_400 + 4 * 3600) * 1000, now)).toBe("3d 4h");
  });

  it("rejects null and future timestamps", () => {
    expect(formatUptime(null, now)).toBe("—");
    expect(formatUptime(now + 1000, now)).toBe("—");
  });
});

describe("formatWebVital / formatCls", () => {
  it("formats nullable vitals", () => {
    expect(formatWebVital(123, (v) => `${Math.round(v)} ms`)).toBe("123 ms");
    expect(formatWebVital(null, (v) => `${v}`)).toBe("—");
    expect(formatCls(0.0234)).toBe("0.02");
    expect(formatCls(null)).toBe("—");
  });
});

describe("parseWebVitals", () => {
  it("extracts the known vitals subset", () => {
    const vitals = parseWebVitals(
      JSON.stringify({ ttfbMs: 210, lcpMs: 1800, cls: 0.05, unknownKey: "ignored" }),
    );
    expect(vitals).toMatchObject({ ttfbMs: 210, lcpMs: 1800, cls: 0.05 });
    expect(vitals?.loadMs).toBeNull();
  });

  it("returns null for missing, malformed, or all-null blobs", () => {
    expect(parseWebVitals(null)).toBeNull();
    expect(parseWebVitals("not json")).toBeNull();
    expect(parseWebVitals("{}")).toBeNull();
    expect(parseWebVitals(JSON.stringify({ a: 1 }))).toBeNull();
  });
});

describe("formatJsonBody", () => {
  it("pretty-prints valid JSON", () => {
    expect(formatJsonBody('{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it("renders non-JSON verbatim", () => {
    expect(formatJsonBody("hello world")).toBe("hello world");
  });

  it("truncates bounded bodies with an honest note", () => {
    const out = formatJsonBody("x".repeat(100), 50);
    expect(out.startsWith("x".repeat(50))).toBe(true);
    expect(out).toContain("truncated");
    expect(out).toContain("100 chars total");
  });

  it("empty/null → em dash", () => {
    expect(formatJsonBody(null)).toBe("—");
    expect(formatJsonBody("")).toBe("—");
  });
});