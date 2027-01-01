import { describe, expect, it } from "vitest";
import { resolveEffectiveTtsEngine, splitSpeechChunks, TTS_ENGINES, TTS_SPEEDS } from "./tts.js";

describe("tts chunking (extracted console logic)", () => {
  it("splits into sentence chunks within word budget", () => {
    const chunks = splitSpeechChunks("Hello world. This is a test of chunking speech text nicely.");
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0]?.text).toContain("Hello world");
    for (const c of chunks) expect(c.text.split(" ").filter(Boolean).length).toBeLessThanOrEqual(42);
  });
  it("empty text -> no chunks", () => {
    expect(splitSpeechChunks("  ")).toEqual([]);
  });
  it("engine resolution is honest", () => {
    expect(resolveEffectiveTtsEngine({ engine: "kokoro" }, false, true)).toBe("none");
    expect(resolveEffectiveTtsEngine({ engine: "auto" }, true, true)).toBe("kokoro");
    expect(TTS_ENGINES).toContain("auto");
    expect(TTS_SPEEDS).toContain(1);
  });
});
