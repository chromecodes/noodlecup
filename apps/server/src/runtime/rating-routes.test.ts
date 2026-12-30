import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { registerRatingRoutes } from "./rating-routes.js";

async function withServer(
  fn: (ctx: {
    app: ReturnType<typeof Fastify>;
    repos: ReturnType<typeof createRepositories>;
    dir: string;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-rating-routes-"));
  const db = openDb(join(dir, "app.db"));
  const repos = createRepositories(db);
  const app = Fastify();
  registerRatingRoutes(app, { repos });
  await app.ready();
  try {
    await fn({ app, repos, dir });
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("rating routes", () => {
  it("derives harnessId/model/profileId server-side, ignores spoofed fields, and handles CRUD + filters", async () => {
    await withServer(async ({ app, repos, dir }) => {
      const project = repos.projects.create({ name: "Demo", rootPath: join(dir, "demo") });
      const pi = repos.profiles.create({
        harnessId: "pi",
        name: "pi-main",
        authMethod: "oauth_cli",
        defaultModel: "claude-sonnet-4-5",
      });
      const opencode = repos.profiles.create({
        harnessId: "opencode",
        name: "opencode-main",
        authMethod: "oauth_cli",
        defaultModel: "gpt-5-codex",
      });
      const t1 = repos.threads.create({
        projectId: project.id,
        profileId: pi.id,
        model: "anthropic/claude-sonnet-4-5",
        title: "Thread 1",
      });
      const t2 = repos.threads.create({
        projectId: project.id,
        profileId: opencode.id,
        title: "Thread 2 (fallback to profile defaultModel)",
      });

      // Unknown thread → 404.
      expect((await app.inject({ method: "GET", url: "/api/threads/missing/ratings" })).statusCode).toBe(404);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/threads/missing/ratings",
            payload: { rating: 5 },
          })
        ).statusCode,
      ).toBe(404);

      // Invalid payload → 400.
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `/api/threads/${t1.id}/ratings`,
            payload: { rating: 6 },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `/api/threads/${t1.id}/ratings`,
            payload: { rating: 4, taskKind: "bogus" },
          })
        ).statusCode,
      ).toBe(400);

      // Client tries to spoof model/harnessId/profileId — server ignores them completely.
      const put1 = await app.inject({
        method: "PUT",
        url: `/api/threads/${t1.id}/ratings`,
        payload: {
          rating: 5,
          turnSeq: 4,
          taskKind: "coding",
          note: "  clean patch  ",
          harnessId: "spoofed",
          model: "spoofed/model",
          profileId: "spoofed-profile",
        },
      });
      expect(put1.statusCode).toBe(200);
      const r1 = put1.json().rating;
      expect(r1).toMatchObject({
        threadId: t1.id,
        turnKey: "4",
        turnSeq: 4,
        profileId: pi.id,
        harnessId: "pi",
        model: "anthropic/claude-sonnet-4-5",
        taskKind: "coding",
        rating: 5,
        note: "clean patch",
      });

      // Upsert on same (threadId, turnSeq) updates in place.
      const put1b = await app.inject({
        method: "PUT",
        url: `/api/threads/${t1.id}/ratings`,
        payload: { rating: 4, turnSeq: 4, taskKind: "refactor", note: "" },
      });
      expect(put1b.statusCode).toBe(200);
      expect(put1b.json().rating.id).toBe(r1.id);
      expect(put1b.json().rating.rating).toBe(4);
      expect(put1b.json().rating.note).toBeNull();

      // Thread 2 without explicit model falls back to profile.defaultModel.
      const put2 = await app.inject({
        method: "PUT",
        url: `/api/threads/${t2.id}/ratings`,
        payload: { rating: 3, taskKind: "debugging" },
      });
      expect(put2.statusCode).toBe(200);
      const r2 = put2.json().rating;
      expect(r2).toMatchObject({
        threadId: t2.id,
        turnKey: "thread",
        turnSeq: null,
        profileId: opencode.id,
        harnessId: "opencode",
        model: "gpt-5-codex",
        taskKind: "debugging",
        rating: 3,
      });

      // GET thread ratings.
      const list1 = await app.inject({ method: "GET", url: `/api/threads/${t1.id}/ratings` });
      expect(list1.statusCode).toBe(200);
      expect(list1.json().ratings).toHaveLength(1);

      // GET /api/benchmarks/ratings summary + filters.
      const allSummary = await app.inject({ method: "GET", url: "/api/benchmarks/ratings" });
      expect(allSummary.statusCode).toBe(200);
      expect(allSummary.json().totalRatings).toBe(2);
      expect(allSummary.json().byNormalizedModel).toEqual({
        "claude-sonnet-4-5": { avgRating: 4, count: 1 },
        "gpt-5-codex": { avgRating: 3, count: 1 },
      });

      const byHarness = await app.inject({ method: "GET", url: "/api/benchmarks/ratings?harness=opencode" });
      expect(byHarness.statusCode).toBe(200);
      expect(byHarness.json().totalRatings).toBe(1);
      expect(byHarness.json().summaries[0].harnessId).toBe("opencode");

      const byKind = await app.inject({ method: "GET", url: "/api/benchmarks/ratings?taskKind=refactor" });
      expect(byKind.statusCode).toBe(200);
      expect(byKind.json().totalRatings).toBe(1);
      expect(byKind.json().summaries[0].harnessId).toBe("pi");

      const badKind = await app.inject({ method: "GET", url: "/api/benchmarks/ratings?taskKind=nope" });
      expect(badKind.statusCode).toBe(400);

      // Cross-thread delete guard → 404.
      expect(
        (await app.inject({ method: "DELETE", url: `/api/threads/${t2.id}/ratings/${r1.id}` })).statusCode,
      ).toBe(404);
      // Owner delete → 204.
      expect(
        (await app.inject({ method: "DELETE", url: `/api/threads/${t1.id}/ratings/${r1.id}` })).statusCode,
      ).toBe(204);
      expect((await app.inject({ method: "GET", url: `/api/threads/${t1.id}/ratings` })).json().ratings).toEqual([]);
    });
  });
});
