import { describe, expect, it } from "vitest";
import {
  BASE_WPM,
  KOKORO_CHUNK_RAMP,
  KOKORO_FIRST_CHUNK_WORDS,
  MAX_CHUNK_WORDS,
  TTS_ENGINES,
  TTS_PREFS_CHANGED_EVENT,
  TTS_PREFS_KEY,
  TTS_SPEEDS,
  chunkIndexForTime,
  defaultTtsPrefs,
  estimateDurationSec,
  formatPlayerTime,
  parseTtsPrefs,
  readTtsPrefs,
  resolveEffectiveTtsEngine,
  splitSpeechChunks,
  writeTtsPrefs,
  type TtsPrefs,
} from "./ttsPlayer.js";

describe("TtsPrefs defaults, validation & persistence", () => {
  it("defaults match the blueprint", () => {
    expect(defaultTtsPrefs()).toEqual({
      version: 1,
      autoStart: false,
      voiceUri: null,
      defaultRate: 1,
      position: "bottom-center",
      uiMode: "classic",
      engine: "auto",
      kokoroVoice: null,
    });
  });

  it("round-trips valid prefs through serialization", () => {
    const prefs: TtsPrefs = {
      version: 1,
      autoStart: true,
      voiceUri: "voice-1",
      defaultRate: 1.5,
      position: "top-right",
      uiMode: "compact",
      engine: "kokoro",
      kokoroVoice: "sample_voice_a",
    };
    expect(parseTtsPrefs(JSON.stringify(prefs))).toEqual(prefs);
  });

  it("preserves backward compatibility with legacy version 1 prefs lacking engine/kokoroVoice", () => {
    const legacy = {
      version: 1,
      autoStart: true,
      voiceUri: "legacy-voice",
      defaultRate: 1.25,
      position: "bottom-right",
      uiMode: "compact",
    };
    expect(parseTtsPrefs(JSON.stringify(legacy))).toEqual({
      ...legacy,
      engine: "auto",
      kokoroVoice: null,
    });
  });

  it("falls back to defaults on malformed JSON or a wrong schema version", () => {
    expect(parseTtsPrefs("not json")).toEqual(defaultTtsPrefs());
    expect(parseTtsPrefs("[1,2,3]")).toEqual(defaultTtsPrefs());
    expect(parseTtsPrefs(JSON.stringify({ ...defaultTtsPrefs(), version: 2 }))).toEqual(defaultTtsPrefs());
  });

  it("falls back per-field when every field is invalid", () => {
    const parsed = parseTtsPrefs(
      JSON.stringify({
        version: 1,
        autoStart: "yes",
        voiceUri: "",
        defaultRate: 0,
        position: "middle",
        uiMode: "fancy",
        engine: "cloud",
        kokoroVoice: "   ",
      }),
    );
    expect(parsed).toEqual({
      version: 1,
      autoStart: false,
      voiceUri: null,
      defaultRate: 1,
      position: "bottom-center",
      uiMode: "classic",
      engine: "auto",
      kokoroVoice: null,
    });
  });

  it("keeps valid fields when others are invalid", () => {
    const parsed = parseTtsPrefs(JSON.stringify({ version: 1, autoStart: true, position: "bottom-left" }));
    expect(parsed.autoStart).toBe(true);
    expect(parsed.position).toBe("bottom-left");
    expect(parsed.voiceUri).toBeNull();
    expect(parsed.defaultRate).toBe(1);
    expect(parsed.uiMode).toBe("classic");
  });

  it("readTtsPrefs is safe without localStorage and returns defaults", () => {
    // Node test env has no localStorage: must not throw, must fall back.
    expect(readTtsPrefs()).toEqual(defaultTtsPrefs());
  });

  it("writeTtsPrefs normalizes invalid values and never throws without a DOM", () => {
    const written = writeTtsPrefs({
      ...defaultTtsPrefs(),
      defaultRate: -5,
      position: "nowhere" as TtsPrefs["position"],
      uiMode: "holographic" as TtsPrefs["uiMode"],
    });
    expect(written.defaultRate).toBe(1);
    expect(written.position).toBe("bottom-center");
    expect(written.uiMode).toBe("classic");
  });

  it("exposes the documented storage key, event name, engine list and speed ladder", () => {
    expect(TTS_PREFS_KEY).toBe("noodlecup:tts-prefs");
    expect(TTS_PREFS_CHANGED_EVENT).toBe("noodlecup:tts-prefs-changed");
    expect([...TTS_SPEEDS]).toEqual([0.75, 1, 1.25, 1.5, 1.75, 2]);
    expect([...TTS_ENGINES]).toEqual(["auto", "kokoro", "browser"]);
  });
});

describe("resolveEffectiveTtsEngine", () => {
  it("handles auto mode with fallback priority", () => {
    expect(resolveEffectiveTtsEngine({ engine: "auto" }, true, true)).toBe("kokoro");
    expect(resolveEffectiveTtsEngine({ engine: "auto" }, true, false)).toBe("kokoro");
    expect(resolveEffectiveTtsEngine({ engine: "auto" }, false, true)).toBe("browser");
    expect(resolveEffectiveTtsEngine({ engine: "auto" }, false, false)).toBe("none");
  });

  it("handles explicit kokoro mode", () => {
    expect(resolveEffectiveTtsEngine({ engine: "kokoro" }, true, true)).toBe("kokoro");
    expect(resolveEffectiveTtsEngine({ engine: "kokoro" }, false, true)).toBe("none");
    expect(resolveEffectiveTtsEngine({ engine: "kokoro" }, false, false)).toBe("none");
  });

  it("handles explicit browser mode", () => {
    expect(resolveEffectiveTtsEngine({ engine: "browser" }, true, true)).toBe("browser");
    expect(resolveEffectiveTtsEngine({ engine: "browser" }, true, false)).toBe("none");
    expect(resolveEffectiveTtsEngine({ engine: "browser" }, false, false)).toBe("none");
  });
});

describe("splitSpeechChunks", () => {
  it("returns no chunks for empty or whitespace-only text", () => {
    expect(splitSpeechChunks("")).toEqual([]);
    expect(splitSpeechChunks("   ")).toEqual([]);
  });

  it("chunks at sentence boundaries and accumulates base-rate timings", () => {
    const chunks = splitSpeechChunks("One two. Three four five.");
    expect(chunks).toHaveLength(2);
    expect(chunks.map((c) => c.index)).toEqual([0, 1]);
    expect(chunks[0]?.text).toBe("One two.");
    expect(chunks[0]?.startSec).toBeCloseTo(0);
    expect(chunks[0]?.durationSec).toBeCloseTo((2 * 60) / BASE_WPM); // 0.8s
    expect(chunks[1]?.text).toBe("Three four five.");
    expect(chunks[1]?.startSec).toBeCloseTo((2 * 60) / BASE_WPM);
    expect(chunks[1]?.durationSec).toBeCloseTo((3 * 60) / BASE_WPM); // 1.2s
  });

  it("treats ! and ? as sentence boundaries", () => {
    const chunks = splitSpeechChunks("Really? Yes! OK.");
    expect(chunks.map((c) => c.text)).toEqual(["Really?", "Yes!", "OK."]);
  });

  it("splits an over-long sentence at clause boundaries", () => {
    const a = Array.from({ length: 20 }, (_, i) => `a${i}`).join(" ");
    const b = Array.from({ length: 20 }, (_, i) => `b${i}`).join(" ");
    const c = Array.from({ length: 20 }, (_, i) => `c${i}`).join(" ");
    const chunks = splitSpeechChunks(`${a}, ${b}, ${c}.`);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]?.text).toBe(a);
    expect(chunks[1]?.text).toBe(b);
    expect(chunks[2]?.text).toBe(`${c}.`);
  });

  it("keeps every chunk within the max word budget (hard-splitting run-ons)", () => {
    const words = Array.from({ length: 100 }, (_, i) => `w${i}`);
    const chunks = splitSpeechChunks(`${words.join(" ")}.`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.split(" ").length).toBeLessThanOrEqual(MAX_CHUNK_WORDS);
    }
  });

  it("collapses whitespace before chunking", () => {
    const chunks = splitSpeechChunks("Hello   world.\n\nNext  line.");
    expect(chunks.map((c) => c.text)).toEqual(["Hello world.", "Next line."]);
  });

  it("uses firstChunkMaxWords for chunk 0 and keeps sentence boundary when early", () => {
    const opening = Array.from({ length: 10 }, (_, i) => `intro${i}`).join(" ");
    const second = Array.from({ length: 30 }, (_, i) => `body${i}`).join(" ");
    const chunks = splitSpeechChunks(`${opening}. ${second}.`, {
      firstChunkMaxWords: KOKORO_FIRST_CHUNK_WORDS,
    });
    expect(KOKORO_FIRST_CHUNK_WORDS).toBe(16);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.text).toBe(`${opening}.`);
    expect(chunks[1]?.text).toBe(`${second}.`);
  });

  it("splits chunk 0 at a clause boundary when the first sentence exceeds firstChunkMaxWords", () => {
    const clauseA = Array.from({ length: 10 }, (_, i) => `a${i}`).join(" ");
    const clauseB = Array.from({ length: 24 }, (_, i) => `b${i}`).join(" ");
    const chunks = splitSpeechChunks(`${clauseA}, ${clauseB}.`, {
      firstChunkMaxWords: KOKORO_FIRST_CHUNK_WORDS,
    });
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.text).toBe(clauseA);
    expect(chunks[1]?.text).toBe(`${clauseB}.`);
  });

  it("falls back to word split for chunk 0 without fragmenting the remainder", () => {
    const words = Array.from({ length: 35 }, (_, i) => `w${i}`);
    const chunks = splitSpeechChunks(`${words.join(" ")}.`, {
      firstChunkMaxWords: KOKORO_FIRST_CHUNK_WORDS,
    });
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.text.split(" ")).toHaveLength(KOKORO_FIRST_CHUNK_WORDS);
    expect(chunks[1]?.text.split(" ")).toHaveLength(35 - KOKORO_FIRST_CHUNK_WORDS);
  });

  it("keeps short text as a single chunk when firstChunkMaxWords is set", () => {
    const chunks = splitSpeechChunks("Short greeting here.", {
      firstChunkMaxWords: KOKORO_FIRST_CHUNK_WORDS,
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe("Short greeting here.");
  });

  it("preserves exact cumulative startSec and durationSec with firstChunkMaxWords", () => {
    const words = Array.from({ length: 50 }, (_, i) => `t${i}`);
    const chunks = splitSpeechChunks(`${words.join(" ")}.`, {
      firstChunkMaxWords: KOKORO_FIRST_CHUNK_WORDS,
    });
    let expectedStart = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!;
      expect(chunk.index).toBe(i);
      expect(chunk.startSec).toBeCloseTo(expectedStart);
      expectedStart += chunk.durationSec;
    }
    expect(expectedStart).toBeCloseTo((50 * 60) / BASE_WPM);
  });

  it("keeps default behavior unchanged when options are omitted", () => {
    const words = Array.from({ length: 35 }, (_, i) => `d${i}`).join(" ");
    const chunks = splitSpeechChunks(`${words}.`);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe(`${words}.`);
  });

  it("exports KOKORO_CHUNK_RAMP as [16, 20, 30, 42]", () => {
    expect([...KOKORO_CHUNK_RAMP]).toEqual([16, 20, 30, 42]);
  });

  it("greedily merges tiny opening sentences up to 16w under chunkMaxWordsSchedule", () => {
    const chunks = splitSpeechChunks(
      "Sure! Here is the fix. It trims dead WAV silence and schedules chunks directly.",
      { chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP },
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe(
      "Sure! Here is the fix. It trims dead WAV silence and schedules chunks directly.",
    );
    expect(chunks[0]!.text.split(" ").length).toBeLessThanOrEqual(16);
  });

  it("ramps chunk budgets progressively across short sentences (16 -> 20 -> 30 -> 42)", () => {
    // 30 sentences of 5 words each = 150 words total.
    const sentences = Array.from({ length: 30 }, (_, s) =>
      Array.from({ length: 5 }, (_, w) => `s${s}w${w}`).join(" ") + ".",
    ).join(" ");
    const chunks = splitSpeechChunks(sentences, {
      chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP,
    });
    // Expected greedy packing: 15 (3x5 <= 16), 20 (4x5 <= 20), 30 (6x5 <= 30), 40 (8x5 <= 42), 40 (8x5 <= 42), 5 (1x5 <= 42)
    expect(chunks.map((c) => c.text.split(" ").length)).toEqual([15, 20, 30, 40, 40, 5]);
  });

  it("prefers sentence boundaries over splitting a sentence that fits the next budget", () => {
    const s0 = Array.from({ length: 12 }, (_, i) => `a${i}`).join(" ") + ".";
    const s1 = Array.from({ length: 13 }, (_, i) => `b${i}`).join(" ") + ".";
    const chunks = splitSpeechChunks(`${s0} ${s1}`, {
      chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP,
    });
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.text).toBe(s0);
    expect(chunks[1]?.text).toBe(s1);
  });

  it("falls back to clause boundaries and merges first clause onto a tiny opener", () => {
    const clauseA = Array.from({ length: 10 }, (_, i) => `a${i}`).join(" ");
    const clauseB = Array.from({ length: 14 }, (_, i) => `b${i}`).join(" ");
    const chunks = splitSpeechChunks(`Sure! ${clauseA}, ${clauseB}.`, {
      chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP,
    });
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.text).toBe(`Sure! ${clauseA}`);
    expect(chunks[1]?.text).toBe(`${clauseB}.`);
  });

  it("hard word-splits delimiter-free run-ons along the progressive schedule", () => {
    const words = Array.from({ length: 100 }, (_, i) => `r${i}`);
    const chunks = splitSpeechChunks(`${words.join(" ")}.`, {
      chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP,
    });
    expect(chunks.map((c) => c.text.split(" ").length)).toEqual([16, 20, 30, 34]);
  });

  it("preserves exact cumulative startSec and durationSec under chunkMaxWordsSchedule", () => {
    const text = Array.from({ length: 24 }, (_, s) =>
      Array.from({ length: 6 }, (_, w) => `m${s}_${w}`).join(" ") + ".",
    ).join(" ");
    const chunks = splitSpeechChunks(text, {
      chunkMaxWordsSchedule: KOKORO_CHUNK_RAMP,
    });
    let expectedStart = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!;
      expect(chunk.index).toBe(i);
      expect(chunk.startSec).toBeCloseTo(expectedStart);
      expectedStart += chunk.durationSec;
    }
    expect(expectedStart).toBeCloseTo((24 * 6 * 60) / BASE_WPM);
  });
});

describe("estimateDurationSec", () => {
  // 4 + 4 words at 150 wpm -> 1.6s + 1.6s = 3.2s base.
  const chunks = splitSpeechChunks("One two three four. Five six seven eight.");

  it("scales linearly with rate", () => {
    expect(estimateDurationSec(chunks, 1)).toBeCloseTo(3.2);
    expect(estimateDurationSec(chunks, 2)).toBeCloseTo(1.6);
    expect(estimateDurationSec(chunks, 0.75)).toBeCloseTo(3.2 / 0.75);
  });

  it("falls back to 1x for invalid rates", () => {
    expect(estimateDurationSec(chunks, 0)).toBeCloseTo(3.2);
    expect(estimateDurationSec(chunks, -1)).toBeCloseTo(3.2);
    expect(estimateDurationSec(chunks, Number.NaN)).toBeCloseTo(3.2);
  });

  it("returns zero for no chunks", () => {
    expect(estimateDurationSec([], 1)).toBe(0);
  });
});

describe("chunkIndexForTime & ±15s seek targeting", () => {
  // 5 sentences of 10 words each -> 4s per chunk at 1x, 20s total.
  const text = Array.from({ length: 5 }, (_, s) =>
    Array.from({ length: 10 }, (_, w) => `word${s}_${w}`).join(" "),
  )
    .map((sentence) => `${sentence}.`)
    .join(" ");
  const chunks = splitSpeechChunks(text);

  it("builds the expected 5×4s base-rate timeline", () => {
    expect(chunks).toHaveLength(5);
    expect(estimateDurationSec(chunks, 1)).toBeCloseTo(20);
  });

  it("finds the chunk containing a mid-chunk target", () => {
    expect(chunkIndexForTime(chunks, 0)).toBe(0);
    expect(chunkIndexForTime(chunks, 3.9)).toBe(0);
    expect(chunkIndexForTime(chunks, 4)).toBe(1); // exact boundary starts the next chunk
    expect(chunkIndexForTime(chunks, 12)).toBe(3);
    expect(chunkIndexForTime(chunks, 19.9)).toBe(4);
  });

  it("clamps targets to the first and last chunk", () => {
    expect(chunkIndexForTime(chunks, -30)).toBe(0);
    expect(chunkIndexForTime(chunks, 999)).toBe(4);
  });

  it("maps ±15s seeks at 1x onto chunk indices (clamped to [0, total])", () => {
    const rate = 1;
    const total = estimateDurationSec(chunks, rate);
    // start at 10s, seek -15 -> clamps to 0 -> chunk 0
    expect(chunkIndexForTime(chunks, Math.max(0, 10 - 15) * rate)).toBe(0);
    // start at 10s, seek +15 -> 25 clamps to total 20 -> last chunk 4
    expect(chunkIndexForTime(chunks, Math.min(total, 10 + 15) * rate)).toBe(4);
    // start at 2s, seek +15 -> 17 -> chunk 4
    expect(chunkIndexForTime(chunks, 17 * rate)).toBe(4);
  });

  it("scales real-time seek targets by rate before mapping to base time", () => {
    const rate = 2; // whole text plays in 10s real time
    const total = estimateDurationSec(chunks, rate);
    // +15s from 4s real clamps to 10s real = 20s base -> last chunk
    expect(chunkIndexForTime(chunks, Math.min(total, 4 + 15) * rate)).toBe(4);
    // 2s real at 2x = 4s base -> chunk 1
    expect(chunkIndexForTime(chunks, 2 * rate)).toBe(1);
  });

  it("returns -1 for an empty chunk list", () => {
    expect(chunkIndexForTime([], 5)).toBe(-1);
  });
});

describe("formatPlayerTime", () => {
  it("formats minutes:seconds", () => {
    expect(formatPlayerTime(0)).toBe("0:00");
    expect(formatPlayerTime(5.9)).toBe("0:05");
    expect(formatPlayerTime(83)).toBe("1:23");
    expect(formatPlayerTime(599)).toBe("9:59");
    expect(formatPlayerTime(600)).toBe("10:00");
  });

  it("formats hours when needed", () => {
    expect(formatPlayerTime(3600)).toBe("1:00:00");
    expect(formatPlayerTime(3661)).toBe("1:01:01");
    expect(formatPlayerTime(3725)).toBe("1:02:05");
  });

  it("clamps negatives and non-finite values to zero", () => {
    expect(formatPlayerTime(-3)).toBe("0:00");
    expect(formatPlayerTime(Number.NaN)).toBe("0:00");
    expect(formatPlayerTime(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});