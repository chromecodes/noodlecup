import { z } from "zod";
import { normalizeBenchmarkModelName } from "./local-benchmarks.js";

/**
 * Thread task-completion ratings & Benchmarks feedback loop contracts
 * (docs/thread-rating-feedback-loop-blueprint.md §3).
 *
 * Pure, React/DOM/Node-free — bundled into console and extension builds.
 * Never fabricates default ratings; empty inputs yield empty summaries.
 */

export const RATING_TASK_KINDS = [
  "coding",
  "debugging",
  "refactor",
  "planning",
  "docs",
  "research",
  "other",
] as const;

export const RatingTaskKindSchema = z.enum(RATING_TASK_KINDS);
export type RatingTaskKind = z.infer<typeof RatingTaskKindSchema>;

export const RATING_TASK_KIND_LABELS: Record<RatingTaskKind, string> = {
  coding: "Coding",
  debugging: "Debugging",
  refactor: "Refactor",
  planning: "Planning",
  docs: "Docs",
  research: "Research",
  other: "Other",
};

export const ModelRatingRecordSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  /** `'thread'` for whole-thread ratings, or `String(turnSeq)` for a specific turn. */
  turnKey: z.string(),
  turnSeq: z.number().int().nonnegative().nullable(),
  profileId: z.string().nullable(),
  harnessId: z.string(),
  model: z.string().nullable(),
  taskKind: RatingTaskKindSchema.nullable(),
  rating: z.number().int().min(1).max(5),
  note: z.string().max(500).nullable(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});
export type ModelRatingRecord = z.infer<typeof ModelRatingRecordSchema>;

export const UpsertModelRatingSchema = z.object({
  rating: z.number().int().min(1).max(5),
  turnSeq: z.number().int().nonnegative().nullable().optional(),
  taskKind: RatingTaskKindSchema.nullable().optional(),
  note: z
    .string()
    .trim()
    .max(500)
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .optional(),
});
export type UpsertModelRatingInput = z.infer<typeof UpsertModelRatingSchema>;

export const ModelRatingSummarySchema = z.object({
  harnessId: z.string(),
  model: z.string().nullable(),
  normalizedModel: z.string(),
  avgRating: z.number().finite(),
  count: z.number().int().positive(),
  minRating: z.number().int().min(1).max(5),
  maxRating: z.number().int().min(1).max(5),
  lastRatedAt: z.number().finite(),
});
export type ModelRatingSummary = z.infer<typeof ModelRatingSummarySchema>;

export const ModelRatingsResponseSchema = z.object({
  summaries: z.array(ModelRatingSummarySchema),
  byNormalizedModel: z.record(
    z.string(),
    z.object({
      avgRating: z.number().finite(),
      count: z.number().int().positive(),
    }),
  ),
  totalRatings: z.number().int().nonnegative(),
});
export type ModelRatingsResponse = z.infer<typeof ModelRatingsResponseSchema>;

/** Round rating average to 1 decimal place. */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Derive the canonical `turn_key` stored in SQLite (`UNIQUE(thread_id, turn_key)`):
 * `'thread'` for whole-thread ratings, or `String(turnSeq)` for turn-scoped ratings.
 */
export function ratingTurnKey(turnSeq: number | null | undefined): string {
  return turnSeq === null || turnSeq === undefined ? "thread" : String(turnSeq);
}

/**
 * Pure aggregator grouping real user ratings by `(harnessId, model)` and by
 * normalized model name (reusing `normalizeBenchmarkModelName` — zero duplication).
 * Returns empty collections when no ratings exist; never fabricates defaults.
 */
export function summarizeModelRatings(
  ratings: readonly ModelRatingRecord[],
): ModelRatingsResponse {
  if (ratings.length === 0) {
    return {
      summaries: [],
      byNormalizedModel: {},
      totalRatings: 0,
    };
  }

  interface SummaryAcc {
    harnessId: string;
    model: string | null;
    normalizedModel: string;
    sum: number;
    count: number;
    minRating: number;
    maxRating: number;
    lastRatedAt: number;
  }

  interface NormAcc {
    sum: number;
    count: number;
  }

  const byKey = new Map<string, SummaryAcc>();
  const byNorm = new Map<string, NormAcc>();

  for (const r of ratings) {
    const normalizedModel = normalizeBenchmarkModelName(r.model);
    const key = `${r.harnessId}\u0000${r.model ?? ""}`;
    let acc = byKey.get(key);
    if (!acc) {
      acc = {
        harnessId: r.harnessId,
        model: r.model,
        normalizedModel,
        sum: 0,
        count: 0,
        minRating: r.rating,
        maxRating: r.rating,
        lastRatedAt: r.updatedAt,
      };
      byKey.set(key, acc);
    }
    acc.sum += r.rating;
    acc.count += 1;
    if (r.rating < acc.minRating) acc.minRating = r.rating;
    if (r.rating > acc.maxRating) acc.maxRating = r.rating;
    if (r.updatedAt > acc.lastRatedAt) acc.lastRatedAt = r.updatedAt;

    let nAcc = byNorm.get(normalizedModel);
    if (!nAcc) {
      nAcc = { sum: 0, count: 0 };
      byNorm.set(normalizedModel, nAcc);
    }
    nAcc.sum += r.rating;
    nAcc.count += 1;
  }

  const summaries: ModelRatingSummary[] = [...byKey.values()]
    .map((acc) => ({
      harnessId: acc.harnessId,
      model: acc.model,
      normalizedModel: acc.normalizedModel,
      avgRating: round1(acc.sum / acc.count),
      count: acc.count,
      minRating: acc.minRating,
      maxRating: acc.maxRating,
      lastRatedAt: acc.lastRatedAt,
    }))
    .sort(
      (a, b) =>
        b.avgRating - a.avgRating ||
        b.count - a.count ||
        a.harnessId.localeCompare(b.harnessId) ||
        (a.model ?? "").localeCompare(b.model ?? ""),
    );

  const byNormalizedModel: Record<string, { avgRating: number; count: number }> = {};
  for (const [norm, nAcc] of byNorm.entries()) {
    byNormalizedModel[norm] = {
      avgRating: round1(nAcc.sum / nAcc.count),
      count: nAcc.count,
    };
  }

  return {
    summaries,
    byNormalizedModel,
    totalRatings: ratings.length,
  };
}
