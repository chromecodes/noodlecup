import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEAD_PAD_MS,
  DEFAULT_SCHEDULE_LEAD_SEC,
  DEFAULT_TAIL_PAD_MS,
  DEFAULT_TRIM_THRESHOLD,
  computeNextScheduledStart,
  findMultiChannelTrimBounds,
  findTrimBounds,
} from "./ttsAudio.js";

function makePcmBuffer(
  sampleRate: number,
  leadMs: number,
  activeMs: number,
  tailMs: number,
  amplitude = 0.25,
): Float32Array {
  const leadSamples = Math.round((leadMs / 1000) * sampleRate);
  const activeSamples = Math.round((activeMs / 1000) * sampleRate);
  const tailSamples = Math.round((tailMs / 1000) * sampleRate);
  const buf = new Float32Array(leadSamples + activeSamples + tailSamples);
  for (let i = 0; i < activeSamples; i += 1) {
    buf[leadSamples + i] = i % 2 === 0 ? amplitude : -amplitude;
  }
  return buf;
}

describe("findTrimBounds", () => {
  const sr = 24000;

  it("exports expected defaults", () => {
    expect(DEFAULT_TRIM_THRESHOLD).toBe(0.01);
    expect(DEFAULT_LEAD_PAD_MS).toBe(20);
    expect(DEFAULT_TAIL_PAD_MS).toBe(60);
    expect(DEFAULT_SCHEDULE_LEAD_SEC).toBe(0.01);
  });

  it("trims typical Kokoro 40ms lead + 270ms tail silence down to 20ms + 60ms pads", () => {
    const pcm = makePcmBuffer(sr, 40, 500, 270);
    const bounds = findTrimBounds(pcm, sr);
    const expectedStart = Math.round((20 / 1000) * sr);
    const expectedEnd = Math.round(((40 + 500 + 60) / 1000) * sr);
    expect(bounds.startSample).toBe(expectedStart);
    expect(bounds.endSample).toBe(expectedEnd);
    expect(bounds.endSample).toBeGreaterThan(bounds.startSample);
  });

  it("handles empty buffers safely", () => {
    expect(findTrimBounds(new Float32Array(0), sr)).toEqual({ startSample: 0, endSample: 0 });
  });

  it("handles all-silent buffers safely with endSample > startSample", () => {
    const silent = new Float32Array(2400);
    const bounds = findTrimBounds(silent, sr);
    expect(bounds).toEqual({ startSample: 0, endSample: 2400 });
    expect(bounds.endSample).toBeGreaterThan(bounds.startSample);
  });

  it("clamps already-loud buffers to [0, length]", () => {
    const loud = makePcmBuffer(sr, 0, 200, 0, 0.5);
    const bounds = findTrimBounds(loud, sr);
    expect(bounds).toEqual({ startSample: 0, endSample: loud.length });
  });

  it("respects custom threshold and padding options", () => {
    const pcm = new Float32Array(sr); // 1 second
    // Quiet hum at 0.005 throughout lead/tail; real speech at 0.2 in [0.2s, 0.5s).
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = 0.005;
    for (let i = Math.round(0.2 * sr); i < Math.round(0.5 * sr); i += 1) pcm[i] = 0.2;

    const bounds = findTrimBounds(pcm, sr, { threshold: 0.05, leadPadMs: 10, tailPadMs: 25 });
    expect(bounds.startSample).toBe(Math.round((0.2 - 0.01) * sr));
    expect(bounds.endSample).toBe(Math.round((0.5 + 0.025) * sr));
  });

  it("returns non-empty bounds for a single active sample", () => {
    const pcm = new Float32Array(1000);
    pcm[500] = 0.5;
    const bounds = findTrimBounds(pcm, sr, { leadPadMs: 0, tailPadMs: 0 });
    expect(bounds).toEqual({ startSample: 500, endSample: 501 });
  });
});

describe("findMultiChannelTrimBounds", () => {
  const sr = 24000;

  it("combines earliest active sample and latest active sample across all channels", () => {
    const left = makePcmBuffer(sr, 100, 200, 300); // active [100ms, 300ms)
    const right = makePcmBuffer(sr, 200, 300, 100); // active [200ms, 500ms)
    const bounds = findMultiChannelTrimBounds([left, right], sr, { leadPadMs: 20, tailPadMs: 60 });
    expect(bounds.startSec).toBeCloseTo(0.08, 4);
    expect(bounds.durationSec).toBeCloseTo(0.48, 4);
  });

  it("ignores an all-silent sibling channel instead of losing tight trim bounds", () => {
    const active = makePcmBuffer(sr, 100, 200, 300); // 600ms total, active [100ms, 300ms)
    const silent = new Float32Array(active.length);
    const bounds = findMultiChannelTrimBounds([active, silent], sr, { leadPadMs: 20, tailPadMs: 60 });
    expect(bounds.startSec).toBeCloseTo(0.08, 4);
    expect(bounds.durationSec).toBeCloseTo(0.28, 4);
  });

  it("returns full duration for all-silent stereo buffers", () => {
    const silent = new Float32Array(sr); // 1.0s
    const bounds = findMultiChannelTrimBounds([silent, silent], sr);
    expect(bounds).toEqual({ startSec: 0, durationSec: 1 });
  });

  it("handles empty channel lists, zero-length channels, and invalid sample rates", () => {
    expect(findMultiChannelTrimBounds([], sr)).toEqual({ startSec: 0, durationSec: 0 });
    expect(findMultiChannelTrimBounds([new Float32Array(0)], sr)).toEqual({ startSec: 0, durationSec: 0 });
    expect(findMultiChannelTrimBounds([makePcmBuffer(sr, 10, 100, 10)], 0)).toEqual({ startSec: 0, durationSec: 0 });
  });
});

describe("computeNextScheduledStart", () => {
  it("returns scheduledEndSec for a 0 ms seam when scheduling ahead of playback", () => {
    expect(computeNextScheduledStart(1.0, 4.5)).toBe(4.5);
    expect(computeNextScheduledStart(1.0, 1.05, 0.01)).toBe(1.05);
  });

  it("clamps late or initial starts to nowSec + minLeadSec", () => {
    expect(computeNextScheduledStart(5.0, 0)).toBeCloseTo(5.0 + DEFAULT_SCHEDULE_LEAD_SEC, 6);
    expect(computeNextScheduledStart(5.0, 4.8)).toBeCloseTo(5.0 + DEFAULT_SCHEDULE_LEAD_SEC, 6);
    expect(computeNextScheduledStart(5.0, 4.8, 0.025)).toBeCloseTo(5.025, 6);
    expect(computeNextScheduledStart(5.0, 4.8, 0)).toBe(5.0);
  });

  it("guards negative and non-finite inputs safely", () => {
    expect(computeNextScheduledStart(Number.NaN, -1, -5)).toBe(0);
    expect(computeNextScheduledStart(2.0, Number.POSITIVE_INFINITY, 0.01)).toBeCloseTo(2.01, 6);
  });
});
