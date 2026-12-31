import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { KokoroTtsService, MAX_KOKORO_RESPONSE_BYTES, TtsServiceError } from "./tts-service.js";

function fakeWav(bytes = 64): Uint8Array {
  const buf = new Uint8Array(bytes);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  return buf;
}

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  stderr = new EventEmitter();
  killedSignals: string[] = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    const sig = typeof signal === "string" ? signal : "SIGTERM";
    this.killedSignals.push(sig);
    this.exitCode = 0;
    queueMicrotask(() => this.emit("exit", 0, sig));
    return true;
  }
}

describe("KokoroTtsService SSRF & URL validation", () => {
  it("rejects non-loopback URLs by default without throwing", async () => {
    const fetchMock = vi.fn();
    const service = new KokoroTtsService({
      baseUrl: "http://10.0.0.5:8756",
      allowRemote: false,
      fetchImpl: fetchMock as unknown as typeof fetch,
      existsImpl: () => true,
    });
    const status = await service.getStatus();
    expect(status.available).toBe(false);
    expect(status.ready).toBe(false);
    expect(status.installed).toBe(false);
    expect(status.error).toContain("non-loopback");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows remote URLs only when allowRemote is explicitly true", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ok", ready: true, voices: ["fixture_a"], default_voice: "fixture_a" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const service = new KokoroTtsService({
      baseUrl: "https://tts.example.internal:8756",
      allowRemote: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
      existsImpl: () => false,
    });
    const status = await service.getStatus();
    expect(status.available).toBe(true);
    expect(status.ready).toBe(true);
    expect(status.voices).toEqual(["fixture_a"]);
    expect(status.defaultVoice).toBe("fixture_a");
  });

  it("rejects invalid URLs and non-http protocols gracefully", async () => {
    const bad = new KokoroTtsService({ baseUrl: "not-a-url", existsImpl: () => true });
    expect((await bad.getStatus()).error).toContain("Invalid");

    const fileProto = new KokoroTtsService({ baseUrl: "file:///etc/passwd", existsImpl: () => true });
    expect((await fileProto.getStatus()).error).toContain("Invalid");
  });
});

describe("KokoroTtsService synthesis & cancellation", () => {
  it("always sends stream: false and passes dynamic voice & speed", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(fakeWav(128), {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    });
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const result = await service.synthesize({
      text: "Hello world.",
      voice: "fixture_voice_b",
      speed: 1.25,
      jobId: "job-42",
    });

    expect(result.contentType).toBe("audio/wav");
    expect(result.audio.byteLength).toBe(128);
    expect(capturedBody).toEqual({
      text: "Hello world.",
      voice: "fixture_voice_b",
      speed: 1.25,
      job_id: "job-42",
      stream: false,
    });
  });

  it("maps unreachable daemon to 503 kokoro_offline", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(service.synthesize({ text: "Hi" })).rejects.toMatchObject({
      name: "TtsServiceError",
      statusCode: 503,
      code: "kokoro_offline",
    } satisfies Partial<TtsServiceError>);
  });

  it("enforces the 25 MB response cap via content-length", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(fakeWav(16), {
        status: 200,
        headers: { "content-length": String(MAX_KOKORO_RESPONSE_BYTES + 1) },
      }),
    );
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(service.synthesize({ text: "Hi" })).rejects.toMatchObject({
      statusCode: 502,
      code: "response_too_large",
    });
  });

  it("passes upstream 400 error JSON cleanly", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Unknown voice" }), { status: 400 }),
    );
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(service.synthesize({ text: "Hi", voice: "nope" })).rejects.toMatchObject({
      statusCode: 400,
      message: "Unknown voice",
    });
  });

  it("cancel() calls upstream DELETE best-effort", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ cancelled: true }), { status: 200 }));
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const res = await service.cancel("job-99");
    expect(res).toEqual({ cancelled: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8756/synthesize?job_id=job-99",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("KokoroTtsService managed child lifecycle", () => {
  it("reports notInstalled when daemon binary is absent", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const spawnMock = vi.fn();
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
      spawnImpl: spawnMock as unknown as typeof import("node:child_process").spawn,
      existsImpl: () => false,
    });
    const res = await service.start();
    expect(res.notInstalled).toBe(true);
    expect(res.status.installed).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("spawns without shell and stops only its own managed child", async () => {
    const fakeChild = new FakeChild();
    const spawnMock = vi.fn().mockReturnValue(fakeChild as unknown as ChildProcess);
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      binaryPath: "/usr/local/bin/mock-kokoro",
      fetchImpl: fetchMock as unknown as typeof fetch,
      spawnImpl: spawnMock as unknown as typeof import("node:child_process").spawn,
      existsImpl: () => true,
    });

    // Stopping when nothing was spawned must return stopped: false
    const stopBefore = await service.stop();
    expect(stopBefore.stopped).toBe(false);

    const started = await service.start();
    expect(started.status.starting).toBe(true);
    expect(started.status.managed).toBe(true);
    expect(spawnMock).toHaveBeenCalledWith("/usr/local/bin/mock-kokoro", [], {
      stdio: ["ignore", "ignore", "pipe"],
    });

    const stopped = await service.stop();
    expect(stopped.stopped).toBe(true);
    expect(fakeChild.killedSignals).toEqual(["SIGTERM"]);
  });
});
