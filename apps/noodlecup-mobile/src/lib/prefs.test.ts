import { describe, expect, it } from "vitest";
import { parsePrefs, DEFAULT_PREFS } from "./prefs.js";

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
});
