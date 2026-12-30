import { describe, expect, it } from "vitest";
import {
  RATING_TASK_KINDS,
  UpsertModelRatingSchema,
  ratingTurnKey,
  summarizeModelRatings,
  type ModelRatingRecord,
} from "./ratings.js";

function makeRating(overrides: Partial<ModelRatingRecord> = {}): ModelRatingRecord {
  return {
    id: "r1",
    threadId: "t1",
    turnKey: "thread",
    turnSeq: null,
    profileId: "p1",
    harnessId: "claude",
    model: "anthropic/claude-sonnet-4-5",
    taskKind: "coding",
    rating: 5,
    note: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

describe("ratings domain contracts", () => {
  it("validates UpsertModelRatingSchema bounds, trims notes, and normalizes blanks", () => {
    expect(UpsertModelRatingSchema.parse({ rating: 4 })).toEqual({ rating: 4 });
    expect(
      UpsertModelRatingSchema.parse({
        rating: 5,
        turnSeq: 12,
        taskKind: RATING_TASK_KINDS[0],
        note: "  clean fix  ",
      }),
    ).toEqual({
      rating: 5,
      turnSeq: 12,
      taskKind: "coding",
      note: "clean fix",
    });
    expect(UpsertModelRatingSchema.parse({ rating: 3, note: "   " })).toEqual({
      rating: 3,
      note: null,
    });
    expect(UpsertModelRatingSchema.parse({ rating: 1, turnSeq: null, taskKind: null })).toEqual({
      rating: 1,
      turnSeq: null,
      taskKind: null,
    });

    expect(UpsertModelRatingSchema.safeParse({ rating: 0 }).success).toBe(false);
    expect(UpsertModelRatingSchema.safeParse({ rating: 6 }).success).toBe(false);
    expect(UpsertModelRatingSchema.safeParse({ rating: 3.5 }).success).toBe(false);
    expect(UpsertModelRatingSchema.safeParse({ rating: 4, turnSeq: -1 }).success).toBe(false);
    expect(UpsertModelRatingSchema.safeParse({ rating: 4, taskKind: "invalid" }).success).toBe(false);
    expect(UpsertModelRatingSchema.safeParse({ rating: 4, note: "x".repeat(501) }).success).toBe(false);
  });

  it("maps turnSeq to canonical turn_key", () => {
    expect(ratingTurnKey(null)).toBe("thread");
    expect(ratingTurnKey(undefined)).toBe("thread");
    expect(ratingTurnKey(0)).toBe("0");
    expect(ratingTurnKey(42)).toBe("42");
  });

  it("returns empty summaries when unrated (never fabricates defaults)", () => {
    expect(summarizeModelRatings([])).toEqual({
      summaries: [],
      byNormalizedModel: {},
      totalRatings: 0,
    });
  });

  it("aggregates summaries by (harnessId, model) and reuses normalizeBenchmarkModelName", () => {
    const ratings: ModelRatingRecord[] = [
      makeRating({
        id: "r1",
        harnessId: "claude",
        model: "anthropic/claude-sonnet-4-5",
        rating: 5,
        updatedAt: 1000,
      }),
      makeRating({
        id: "r2",
        harnessId: "claude",
        model: "anthropic/claude-sonnet-4-5",
        rating: 4,
        updatedAt: 3000,
      }),
      makeRating({
        id: "r3",
        harnessId: "opencode",
        model: "claude-sonnet-4-5",
        rating: 3,
        updatedAt: 2500,
      }),
      makeRating({
        id: "r4",
        harnessId: "codex",
        model: null,
        rating: 4,
        updatedAt: 1500,
      }),
    ];

    const res = summarizeModelRatings(ratings);
    expect(res.totalRatings).toBe(4);
    expect(res.summaries).toEqual([
      {
        harnessId: "claude",
        model: "anthropic/claude-sonnet-4-5",
        normalizedModel: "claude-sonnet-4-5",
        avgRating: 4.5,
        count: 2,
        minRating: 4,
        maxRating: 5,
        lastRatedAt: 3000,
      },
      {
        harnessId: "codex",
        model: null,
        normalizedModel: "unknown",
        avgRating: 4,
        count: 1,
        minRating: 4,
        maxRating: 4,
        lastRatedAt: 1500,
      },
      {
        harnessId: "opencode",
        model: "claude-sonnet-4-5",
        normalizedModel: "claude-sonnet-4-5",
        avgRating: 3,
        count: 1,
        minRating: 3,
        maxRating: 3,
        lastRatedAt: 2500,
      },
    ]);
    // Normalized across harnesses: (5 + 4 + 3) / 3 = 4
    expect(res.byNormalizedModel).toEqual({
      "claude-sonnet-4-5": { avgRating: 4, count: 3 },
      unknown: { avgRating: 4, count: 1 },
    });
  });
});
