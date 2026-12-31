import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { KokoroTtsService, TtsServiceError } from "./tts-service.js";

const SynthesizeBodySchema = z.object({
  text: z.string().trim().min(1).max(4000),
  voice: z.string().trim().min(1).max(120).optional(),
  speed: z.number().finite().min(0.25).max(4).optional(),
  jobId: z.string().trim().min(1).max(120).optional(),
});

/**
 * Local Kokoro TTS proxy and optional managed daemon routes.
 * See docs/local-kokoro-tts-blueprint.md §4.2.
 */
export function registerTtsRoutes(app: FastifyInstance, ttsService: KokoroTtsService): void {
  app.get("/api/tts/status", async () => {
    return ttsService.getStatus();
  });

  app.post("/api/tts/synthesize", async (req, reply) => {
    const parsed = SynthesizeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Invalid TTS synthesize payload",
        issues: parsed.error.issues,
      });
    }

    const abortController = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) {
        abortController.abort();
      }
    };
    // Listen on the response stream, not req.raw: in Node.js 16+, req.raw emits
    // "close" as soon as the POST JSON body finishes reading, which would abort
    // every real HTTP synthesis request before upstream Kokoro responds.
    reply.raw.on("close", onClose);

    try {
      const result = await ttsService.synthesize(
        {
          text: parsed.data.text,
          ...(parsed.data.voice ? { voice: parsed.data.voice } : {}),
          ...(parsed.data.speed !== undefined ? { speed: parsed.data.speed } : {}),
          ...(parsed.data.jobId ? { jobId: parsed.data.jobId } : {}),
        },
        abortController.signal,
      );
      return reply
        .code(200)
        .header("content-type", result.contentType)
        .header("cache-control", "no-store")
        .send(result.audio);
    } catch (err) {
      if (err instanceof TtsServiceError) {
        return reply.code(err.statusCode).send({ error: err.message, code: err.code });
      }
      return reply.code(502).send({ error: "TTS synthesis failed", code: "kokoro_upstream_error" });
    } finally {
      reply.raw.off("close", onClose);
    }
  });

  app.delete("/api/tts/synthesize", async (req) => {
    const q = (req.query ?? {}) as { job_id?: string; jobId?: string };
    const jobId = typeof q.job_id === "string" ? q.job_id : typeof q.jobId === "string" ? q.jobId : undefined;
    return ttsService.cancel(jobId);
  });

  app.post("/api/tts/start", async (_req, reply) => {
    const result = await ttsService.start();
    if (result.notInstalled) {
      return reply.code(404).send({
        error: "kokoro-daemon is not installed on this host",
        status: result.status,
      });
    }
    return reply.code(200).send(result.status);
  });

  app.post("/api/tts/stop", async () => {
    return ttsService.stop();
  });
}
