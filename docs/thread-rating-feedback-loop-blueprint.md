# Thread Task-Completion Ratings & Benchmarks Feedback Loop — Blueprint

> **Status:** Active blueprint — ready for execution (`antigravity_simplyflow` / `gemini-helium`, `thought_level: medium`)  
> **Base commit:** `main` @ `b240fc4`  
> **Scope:** Add a small, calm, monochrome **1–5 rating UI** in the **Thread view** so the user can rate how well an output matched expectations (`rating`, optional `taskKind`, optional short `note`), persist ratings in SQLite (**`MIGRATION_019_SQL`**), and feed those real ratings straight back into the **Benchmarks** module (`Local Runs` leaderboard + ratings summary API).

---

## 1. Goals, Non-Goals & Core Invariants

### Goals
1. **Low-friction thread rating UI:** a tiny collapsed pill (`Rate` or `★ 4/5`) attached to completed thread output — expands inline to 1–5 clickable stars, optional task-kind selector (`ui/select.tsx`), optional short note (≤ 500 chars), Save / Clear. Never clutters the chat or interrupts streaming.
2. **Server-verified honesty:** `PUT /api/threads/:id/ratings` derives `profileId`, `harnessId`, and `model` strictly from the real `threads` + `profiles` rows in SQLite (never trusts client-spoofed model names).
3. **Closed feedback loop into Benchmarks:** `GET /api/benchmarks/ratings` aggregates real user ratings per `(harnessId, model)` and normalized model name (reusing `normalizeBenchmarkModelName` from `packages/domain/src/local-benchmarks.ts` — zero duplication!), and `LocalBenchmarksTab.tsx` displays the **`User Rating`** column (`4.5 ★ (4)` or honest `—` when unrated).
4. **Zero SQL outside `packages/db/`**; **zero hardcoded hex colors**; **zero native `<select>`**; **zero fake ratings**.

### Non-Goals
- No message body / prompt / output prose copied into `model_ratings` (only optional user-typed note ≤ 500 chars).
- No automatic LLM self-grading (strictly real human ratings).
- Do **not** touch held branches (`mobile` `c2cf985`, `e4d1c47`), Plan A/B wiring (`t3-ad4347cf`), or Code Symbol Index files.

---

## 2. Data Model (`packages/db` — `MIGRATION_019_SQL`)

Append-only. `MIGRATION_001_SQL..018_SQL` are never rewritten.

- **Table `model_ratings`:**
  - `id TEXT PRIMARY KEY`
  - `thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE`
  - `turn_key TEXT NOT NULL` (`'thread'` for whole-thread rating, or `String(turnSeq)` for a specific completed turn — clean `UNIQUE(thread_id, turn_key)` without SQLite NULL uniqueness quirks!)
  - `turn_seq INTEGER` (nullable; matches `turn_key` when rating a specific turn)
  - `profile_id TEXT` (nullable; copied from `thread.profileId`)
  - `harness_id TEXT NOT NULL` (copied from `profile.harnessId`)
  - `model TEXT` (nullable; copied from `thread.model ?? profile.defaultModel`)
  - `task_kind TEXT` (nullable: `coding | debugging | refactor | planning | docs | research | other`)
  - `rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5)`
  - `note TEXT` (nullable, ≤ 500 chars)
  - `created_at INTEGER NOT NULL`
  - `updated_at INTEGER NOT NULL`
- **Indexes:**
  - `CREATE UNIQUE INDEX IF NOT EXISTS idx_model_ratings_thread_turn ON model_ratings(thread_id, turn_key);`
  - `CREATE INDEX IF NOT EXISTS idx_model_ratings_model ON model_ratings(harness_id, model);`
- **Register in:**
  - `packages/db/src/schema.ts` (`modelRatings` Drizzle table)
  - `packages/db/src/migrations.ts` (`MIGRATION_019_SQL`)
  - `packages/db/src/client.ts` (import, `"019"` in `MIGRATION_VERSIONS`, `db.exec(MIGRATION_019_SQL)`)
  - `packages/db/src/maintenance.ts` (`DB_STATUS_TABLE_ALLOWLIST`)
  - `packages/db/src/repositories.ts` (`ModelRatingsRepository` + attach `modelRatings` on `Repositories`)
  - Update `apps/server/src/t8-routes.test.ts` expected `MIGRATION_VERSIONS` list to include `"019"`.

---

## 3. Domain Contracts & Pure Helpers (`packages/domain/src/ratings.ts` + `.test.ts`)

Re-export from `packages/domain/src/index.ts`. Zero `node:*` imports (safe for console bundle).

- `RATING_TASK_KINDS = ["coding", "debugging", "refactor", "planning", "docs", "research", "other"] as const`
- `RatingTaskKind`, `ModelRatingRecord`, `ModelRatingSummary`, `ModelRatingsResponse`
- `UpsertModelRatingSchema`: `{ rating: z.number().int().min(1).max(5), turnSeq: z.number().int().nonnegative().nullable().optional(), taskKind: z.enum(RATING_TASK_KINDS).nullable().optional(), note: z.string().trim().max(500).nullable().optional() }`
- `summarizeModelRatings(ratings: readonly ModelRatingRecord[]): { summaries: ModelRatingSummary[]; byNormalizedModel: Record<string, { avgRating: number; count: number }>; totalRatings: number }`
  - Uses `normalizeBenchmarkModelName` from `./local-benchmarks.js` (zero duplication!).
  - Computes exact averages rounded to 1 decimal; never returns fake defaults.

---

## 4. Server Routes (`apps/server/src/runtime/rating-routes.ts` + `.test.ts`)

Mount cleanly via `registerRatingRoutes(app, { repos })` in `apps/server/src/app.ts` (2 lines):

- `GET /api/threads/:id/ratings` → 404 if thread missing, else `{ ratings: ModelRatingRecord[] }`.
- `PUT /api/threads/:id/ratings` → validates `UpsertModelRatingSchema`, loads real `thread` + `profile`, derives `harnessId` / `model` / `profileId` server-side, upserts by `(thread_id, turn_key)`, returns `{ rating }`.
- `DELETE /api/threads/:id/ratings/:ratingId` → verifies ownership to `:id`, deletes, returns `204`.
- `GET /api/benchmarks/ratings` (`?harness=&model=&taskKind=`) → returns `summarizeModelRatings(...)` filtered honestly.

---

## 5. Console API & UI

1. **`apps/console/src/api.ts`:** add typed `threadRatings(threadId)`, `upsertThreadRating(threadId, body)`, `deleteThreadRating(threadId, ratingId)`, `benchmarkRatings(params?)`.
2. **`apps/console/src/components/TaskRatingControl.tsx`** (new small shared component, zero duplication):
   - Collapsed state: compact monochrome pill button (`Rate` with subtle outline `Star` icon when unrated, or `4/5` with filled `Star` icon when rated, using `--warning` / `--primary` / `--muted-foreground` CSS tokens).
   - Expanded inline popover/panel (strictly OKLCH zinc `--surface-raised` + `--border`, `data-noodlecup-overlay` compatible if popover or clean inline expand!):
     - 5 interactive star buttons (`aria-label="Rate 1 of 5"` .. `"Rate 5 of 5"`, keyboard accessible).
     - Optional `taskKind` selector using **`apps/console/src/components/ui/select.tsx`** (zero native `<select>`!).
     - Optional short note input (`maxLength={500}`).
     - `Save` and (when already rated) `Clear` buttons.
   - Calm error notice if save fails (zero `alert()`/`window.confirm`).
3. **Thread view mount points (inspect `Timeline.tsx` & `ThreadMenu.tsx` before editing):**
   - **`Timeline.tsx`:** render a tiny `TaskRatingControl` aligned cleanly at the footer/action bar of the **latest completed assistant message** (hidden while actively streaming!). Supports rating the specific turn (`turnSeq`).
   - **`ThreadMenu.tsx`:** render a compact whole-thread `TaskRatingControl` row (`turnSeq: null`) right near the stats block so users can always rate or update a thread from the menu too.
4. **Benchmarks feedback loop (`apps/console/src/components/modules/benchmarks/LocalBenchmarksTab.tsx`):**
   - Fetch `api.benchmarkRatings()` alongside `api.localBenchmarks()`.
   - Add **`User Rating`** column to the Per-Source & Model leaderboard table: shows `4.5 ★ (4)` matched by normalized model name (or `—` when unrated), sortable by rating!
   - Also show a compact rating summary count in the header/strip (e.g. `Rated: 6` when `> 0`, hidden/muted honestly when `0`).

---

## 6. Verification Gate (Mandatory)

1. Unit & integration tests:
   - `packages/domain/src/ratings.test.ts` (`UpsertModelRatingSchema`, `summarizeModelRatings`, normalization reuse, empty returns).
   - `packages/db/src/db.test.ts` (`MIGRATION_019_SQL` upgrade/idempotency, upsert/update/list/delete `model_ratings`, cascade delete on thread removal).
   - `apps/server/src/runtime/rating-routes.test.ts` (server-side model/harness derivation, 404 on unknown thread, validation 400, upsert, delete 204, `/api/benchmarks/ratings` filters).
   - Update `apps/server/src/t8-routes.test.ts` for `"019"`.
2. Static audits: zero hardcoded hex colors, zero native `<select>`, zero SQL outside `packages/db/`.
3. Full gate: `pnpm -r build && pnpm -r typecheck && pnpm test` — report exact file list, build/typecheck/test counts, and any pre-existing flakes honestly.
4. Do **not** commit or push; leave edits cleanly in the worktree.
