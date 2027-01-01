import { describe, expect, it } from "vitest";
import { parsePrefs, DEFAULT_PREFS, quotaRefreshOptions } from "./prefs.js";

describe("parsePrefs", () => {
  it("defaults honestly on empty/corrupt input", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{bad")).toEqual(DEFAULT_PREFS);
  });
  it("sanitizes engine/speed to shipped lists", () => {
    const p = parsePrefs(JSON.stringify({ ttsEngine: "nope", ttsSpeed: 99, fontScale: "large" }));
    expect(p.ttsEngine).toBe("auto");
    expect(p.ttsSpeed).toBe(1);
    expect(p.fontScale).toBe("large");
  });
  it("sanitizes quotaRefreshHours to shipped timeframes or null", () => {
    expect(DEFAULT_PREFS.quotaRefreshHours).toBeNull();
    expect(parsePrefs(JSON.stringify({ quotaRefreshHours: 48 })).quotaRefreshHours).toBe(48);
    expect(parsePrefs(JSON.stringify({ quotaRefreshHours: 168 })).quotaRefreshHours).toBe(168);
    expect(parsePrefs(JSON.stringify({ quotaRefreshHours: 36 })).quotaRefreshHours).toBeNull();
    expect(parsePrefs(JSON.stringify({ quotaRefreshHours: "48" })).quotaRefreshHours).toBeNull();
    expect(parsePrefs(JSON.stringify({})).quotaRefreshHours).toBeNull();
  });
  it("quotaRefreshOptions cover auto + every shipped timeframe", () => {
    const labels = quotaRefreshOptions().map((o) => o.label);
    expect(labels[0]).toBe("Auto (live data)");
    expect(labels).toContain("48h");
    expect(labels).toContain("7 days");
  });
});
