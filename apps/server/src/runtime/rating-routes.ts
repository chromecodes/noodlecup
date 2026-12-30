import type { FastifyInstance } from "fastify";
import type { Repositories } from "@noodlecup/db";
import {
  RatingTaskKindSchema,
  UpsertModelRatingSchema,
  summarizeModelRatings,
  type RatingTaskKind,
} from "@noodlecup/domain";

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

/**
 * Thread task-completion rating routes & Benchmarks ratings summary endpoint
 * (docs/thread-rating-feedback-loop-blueprint.md §4).
 *
 * Server-verified honesty: `PUT /api/threads/:id/ratings` derives `profileId`,
 * `harnessId`, and `model` strictly from the real `threads` + `profiles` rows
 * in SQLite — client-supplied attribution fields are ignored.
 * Zero SQL outside `packages/db/`.
 */
export function registerRatingRoutes(
  app: FastifyInstance,
  opts: { repos: Repositories },
): void {
  const { repos } = opts;

  app.get("/api/threads/:id/ratings", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    return { ratings: repos.modelRatings.listByThread(id) };
  });

  app.put("/api/threads/:id/ratings", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));

    const parsed = UpsertModelRatingSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, "invalid rating payload"));
    }

    const profile = repos.profiles.get(thread.profileId);
    if (!profile) {
      return reply.code(404).send(bad(404, "thread profile not found"));
    }

    const rating = repos.modelRatings.upsert({
      threadId: thread.id,
      turnSeq: parsed.data.turnSeq ?? null,
      profileId: thread.profileId,
      harnessId: profile.harnessId,
      model: thread.model ?? profile.defaultModel ?? null,
      taskKind: parsed.data.taskKind ?? null,
      rating: parsed.data.rating,
      note: parsed.data.note ?? null,
    });

    return { rating };
  });

  app.delete("/api/threads/:id/ratings/:ratingId", async (req, reply) => {
    const { id, ratingId } = req.params as { id: string; ratingId: string };
    const existing = repos.modelRatings.get(ratingId);
    if (!existing || existing.threadId !== id) {
      return reply.code(404).send(bad(404, "rating not found"));
    }
    repos.modelRatings.delete(ratingId);
    return reply.code(204).send();
  });

  app.get("/api/benchmarks/ratings", async (req, reply) => {
    const q = req.query as {
      harness?: string;
      model?: string;
      taskKind?: string;
    };
    let taskKind: RatingTaskKind | undefined;
    if (q.taskKind !== undefined && q.taskKind !== "" && q.taskKind !== "all") {
      const parsedKind = RatingTaskKindSchema.safeParse(q.taskKind);
      if (!parsedKind.success) {
        return reply.code(400).send(bad(400, "invalid taskKind filter"));
      }
      taskKind = parsedKind.data;
    }

    const ratings = repos.modelRatings.listAll({
      ...(q.harness?.trim() ? { harnessId: q.harness.trim() } : {}),
      ...(q.model?.trim() ? { model: q.model.trim() } : {}),
      ...(taskKind ? { taskKind } : {}),
    });

    return summarizeModelRatings(ratings);
  });
}
