import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KokoroTtsService } from "./tts-service.js";
import { registerTtsRoutes } from "./tts-routes.js";

function makeApp(service: KokoroTtsService) {
  const app = Fastify({ logger: false });
  registerTtsRoutes(app, service);
  return app;
}

describe("TTS routes", () => {
  const apps: Array<ReturnType<typeof Fastify>> = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()?.close();
    }
  });

  it("GET /api/tts/status returns dynamic voices from /health", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ status: "ok", ready: true, voices: ["fixture_v1", "fixture_v2"], default_voice: "fixture_v1" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
      existsImpl: () => true,
    });
    const app = makeApp(service);
    apps.push(app);

    const res = await app.inject({ method: "GET", url: "/api/tts/status" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      engine: "kokoro",
      available: true,
      ready: true,
      installed: true,
      voices: ["fixture_v1", "fixture_v2"],
      defaultVoice: "fixture_v1",
    });
  });

  it("POST /api/tts/synthesize validates body and returns 400 for empty or oversized text", async () => {
    const service = new KokoroTtsService({ baseUrl: "http://127.0.0.1:8756" });
    const app = makeApp(service);
    apps.push(app);

    const emptyRes = await app.inject({
      method: "POST",
      url: "/api/tts/synthesize",
      payload: { text: "   " },
    });
    expect(emptyRes.statusCode).toBe(400);

    const bigRes = await app.inject({
      method: "POST",
      url: "/api/tts/synthesize",
      payload: { text: "a".repeat(4001) },
    });
    expect(bigRes.statusCode).toBe(400);
  });

  it("POST /api/tts/synthesize streams back audio/wav bytes", async () => {
    const wav = Buffer.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(wav, { status: 200, headers: { "content-type": "audio/wav" } }),
    );
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const app = makeApp(service);
    apps.push(app);

    const res = await app.inject({
      method: "POST",
      url: "/api/tts/synthesize",
      payload: { text: "Hello test", speed: 1.0 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("audio/wav");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.rawPayload).toEqual(wav);
  });

  it("POST /api/tts/synthesize returns honest 503 when daemon is offline", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const app = makeApp(service);
    apps.push(app);

    const res = await app.inject({
      method: "POST",
      url: "/api/tts/synthesize",
      payload: { text: "Hello offline" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: "kokoro_offline" });
  });

  it("DELETE /api/tts/synthesize cancels best-effort", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ cancelled: true }), { status: 200 }));
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const app = makeApp(service);
    apps.push(app);

    const res = await app.inject({ method: "DELETE", url: "/api/tts/synthesize?job_id=abc-123" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cancelled: true });
  });

  it("POST /api/tts/start returns 404 when not installed and POST /api/tts/stop returns stopped: false", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
      existsImpl: () => false,
    });
    const app = makeApp(service);
    apps.push(app);

    const startRes = await app.inject({ method: "POST", url: "/api/tts/start", payload: {} });
    expect(startRes.statusCode).toBe(404);
    expect(startRes.json()).toMatchObject({
      error: "kokoro-daemon is not installed on this host",
    });

    const stopRes = await app.inject({ method: "POST", url: "/api/tts/stop", payload: {} });
    expect(stopRes.statusCode).toBe(200);
    expect(stopRes.json()).toMatchObject({ stopped: false });
  });

  it("POST /api/tts/synthesize does not abort over a real HTTP connection when request body closes", async () => {
    const wav = Buffer.from([0x52, 0x49, 0x46, 0x46, 9, 8, 7, 6]);
    let sawAbort = false;
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (init?.signal?.aborted) {
        sawAbort = true;
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      return new Response(wav, { status: 200, headers: { "content-type": "audio/wav" } });
    });
    const service = new KokoroTtsService({
      baseUrl: "http://127.0.0.1:8756",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const app = makeApp(service);
    apps.push(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });

    const res = await fetch(`${address}/api/tts/synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Real HTTP test", speed: 1.0 }),
    });
    expect(sawAbort).toBe(false);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("audio/wav");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(wav);
  });
});
