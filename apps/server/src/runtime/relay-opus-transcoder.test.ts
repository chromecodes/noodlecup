import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { RelayOpusTranscoder } from "./relay-opus-transcoder.js";

function fakeChild(behavior: { probeCode?: number; transcodeCode?: number; output?: Buffer; hang?: boolean }) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough; stdout: PassThrough; stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>; exitCode: number | null;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => true);
  child.exitCode = null;
  const received: Buffer[] = [];
  child.stdin.on("data", (c: Buffer) => received.push(c));
  child.stdin.on("end", () => {
    if (behavior.hang) return;
    const isProbe = (child as unknown as { __isProbe?: boolean }).__isProbe;
    queueMicrotask(() => {
      if (!isProbe && behavior.output) child.stdout.write(behavior.output);
      child.exitCode = isProbe ? (behavior.probeCode ?? 0) : (behavior.transcodeCode ?? 0);
      child.emit("close", child.exitCode);
    });
  });
  return { child, received };
}

function makeSpawn(behavior: Parameters<typeof fakeChild>[0]) {
  return vi.fn((..._args: unknown[]) => {
    const { child } = fakeChild(behavior);
    (child as unknown as { __isProbe?: boolean }).__isProbe = (_args[1] as string[]).includes("-version");
    return child;
  }) as never;
}

const wav = Buffer.from("RIFF-fake-wav-bytes-for-tests");

describe("RelayOpusTranscoder", () => {
  it("returns wav fallback when opus is not requested (default off)", async () => {
    const t = new RelayOpusTranscoder({ spawnImpl: makeSpawn({}) });
    const r = await t.transcodeWav(wav);
    expect(r.ok && r.format).toBe("wav");
    if (r.ok) {
      expect(r.fallback).toBe(true);
      expect(r.reason).toBe("opus_not_requested");
      expect(r.bytes.equals(wav)).toBe(true);
      expect(r.originalBytes).toBe(wav.byteLength);
      expect(r.outputBytes).toBe(wav.byteLength);
      expect(r.contentType).toBe("audio/wav");
    }
  });

  it("returns wav fallback when client requests wav", async () => {
    const t = new RelayOpusTranscoder({ spawnImpl: makeSpawn({}) });
    const r = await t.transcodeWav(wav, { format: "wav" });
    expect(r.ok && r.fallback && r.reason).toBe("wav_requested");
  });

  it("transcodes to opus with real byte lengths when ffmpeg succeeds", async () => {
    const opus = Buffer.from("OggS-fake-opus-bytes");
    const spawnImpl = makeSpawn({ output: opus });
    const t = new RelayOpusTranscoder({ spawnImpl });
    const r = await t.transcodeWav(wav, { format: "opus", bitrateKbps: 24, sampleRateHz: 24_000 });
    expect(r.ok).toBe(true);
    if (r.ok && r.format === "opus") {
      expect(r.fallback).toBe(false);
      expect(r.bytes.equals(opus)).toBe(true);
      expect(r.originalBytes).toBe(wav.byteLength);
      expect(r.outputBytes).toBe(opus.byteLength);
      expect(r.contentType).toBe("audio/ogg");
      expect(r.bitrateKbps).toBe(24);
    }
    const transcodeCall = (spawnImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .find((c) => (c[1] as string[]).includes("libopus"));
    expect(transcodeCall).toBeTruthy();
    const args = transcodeCall![1] as string[];
    expect(args).toContain("libopus");
    expect(args).toContain("24k");
    expect(args).toContain("24000");
    expect(args).toContain("1");
  });

  it("falls back honestly when ffmpeg probe fails", async () => {
    const t = new RelayOpusTranscoder({ spawnImpl: makeSpawn({ probeCode: 1 }) });
    const r = await t.transcodeWav(wav, { format: "opus" });
    expect(r.ok && r.fallback).toBe(true);
    if (r.ok) expect(r.format).toBe("wav");
  });

  it("fails instead of falling back when allowFallback is false", async () => {
    const t = new RelayOpusTranscoder({ spawnImpl: makeSpawn({ probeCode: 1 }) });
    const r = await t.transcodeWav(wav, { format: "opus", allowFallback: false });
    expect(r.ok).toBe(false);
  });

  it("falls back when transcoding exits non-zero", async () => {
    const t = new RelayOpusTranscoder({ spawnImpl: makeSpawn({ transcodeCode: 2 }) });
    const r = await t.transcodeWav(wav, { format: "opus" });
    expect(r.ok && r.fallback && r.reason).toBe("ffmpeg_failed");
  });

  it("rejects empty input and out-of-range bitrate", async () => {
    const t = new RelayOpusTranscoder({ spawnImpl: makeSpawn({}) });
    expect((await t.transcodeWav(Buffer.alloc(0), { format: "opus" })).ok).toBe(false);
    const bad = await t.transcodeWav(wav, { format: "opus", bitrateKbps: 8 });
    expect(bad.ok).toBe(false);
  });

  it("probe uses ffmpeg -version with no shell", async () => {
    const spawnImpl = makeSpawn({});
    const t = new RelayOpusTranscoder({ spawnImpl });
    const probe = await t.probeFfmpeg();
    expect(probe.available).toBe(true);
    const first = (spawnImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]!;
    expect(first[0]).toBe("ffmpeg");
    expect(first[1]).toEqual(["-version"]);
    expect(JSON.stringify(first[2] ?? {})).not.toContain("shell");
  });
});
