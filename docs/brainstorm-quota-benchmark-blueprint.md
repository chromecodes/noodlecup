# Blueprint: Brainstorm Canvas, Quota-Aware Calendar Packing & 24h Model Benchmarks

> **Status:** **Draft — Deferred (DO NOT implement yet)**  
> **Roadmap slot:** **`0.2.5`** — scheduled **after `0.2` (Mobile Connect & Multi-Node Fleet)** and **before `0.3` (Org-Style Orchestration)**.  
> **License rule:** Zero AGPL-3.0 code. For any embedded whiteboard canvas, prefer **MIT-licensed Excalidraw** (or a lightweight custom SVG/canvas board); avoid `tldraw` unless licensing fits MIT distribution.

---

## 1. Goal & Closed Loop

Close the full planning-to-execution loop inside Noodlecup:

```mermaid
flowchart LR
  B["Brainstorm Module (Sketch + Notes + Research -> DAG Plan)"]
  T["Task Splitter (~P50-P90 token range, calibrated from DB usage)"]
  Q["Weekly Quota Ledger (reset deadlines per provider/profile)"]
  M["Benchmarks Module (quality rating + 24h TTFT/tok-s/429 heatmap)"]
  C["Calendar Module (existing calendar_events + scheduled_tasks)"]
  R["Runner (Subagents / Cron execute packed slots)"]

  B --> T --> C
  Q --> C
  M --> C
  C --> R
  R -.->|"Real tokens, TTFT, tok/s & errors feed back"| T
  R -.->|"Real hourly latency samples feed back"| M
```

1. **Brainstorm instead of walls of text:** Sketch architectures, stick research cards/links, draw dependency arrows, and convert a finished brainstorm into a structured plan.
2. **Token-range task splitting:** Split the plan into DAG-ordered tasks tagged with honest **`~` P50–P90 token-estimate ranges** calibrated from Noodlecup's real historical `usage` data.
3. **Weekly quota-reset calendar scheduling:** Bind provider/profile weekly reset deadlines onto the existing **Calendar** module, assign tasks into the current week's remaining budget, and overflow excess tasks cleanly into *next week*.
4. **24-hour model benchmarks & off-peak slot packing:** Rate model/profile quality, log real hourly **TTFT (ms, lower = faster)**, **tokens/sec (higher = faster)**, and **429/error rate** across all 24 hours, and schedule task packs into optimal off-peak Calendar slots.

---

## 2. Existing Building Blocks to Reuse (Do NOT Duplicate)

- **Calendar & Time (`MIGRATION_014_SQL`):** `time_settings`, `calendar_events`, linked `scheduled_tasks`, `CalendarModule`, `time-service.ts` (all timezone math via `Intl`).
- **Usage & Quota:** existing `usage` thread events, `usageAnalytics.ts`, `quotaSummary.ts`, `QuotaBar`.
- **Notes & Vault:** existing `Notes` / `Vault` markdown & GraphRAG (`graph_overview`, `graph_context`).
- **Execution:** existing `SubagentService` (`spawn_subagent`), `schedule_task` cron runner, and `tool-profiles.ts` (keeps task prompts lean!).
- **UI Primitives:** strict 3-tone OKLCH tokens (`--chart-*` for heatmaps/trends), zero hex/rgb/hsl, zero native `<select>`, `Dialog`, `CopyButton`.

---

## 3. Core Architectural Guardrails

1. **Never send raw whiteboard JSON to LLMs:** Pixel coordinates and stroke arrays burn thousands of tokens for zero semantic value. Compile boards into a compact **semantic graph** (`{ nodes: [{ id, label, note, kind }], edges: [{ from, to, label }] }`) before sending to a planner agent.
2. **Honest estimates & empty cells:**
   - Every pre-run token estimate is displayed as a **`~` range** (e.g., `~40k–95k`), never a fake exact count.
   - Until real runs exist for a `(profileId, model, hourOfDay)` bucket, render **`—` (no samples yet)** — never fabricate benchmark curves or off-peak heatmaps.
3. **Passive telemetry first, tiny optional micro-probes second:** Collect real TTFT, tokens/sec, input/output tokens, and 429/error status automatically from live thread turns; keep optional scheduled micro-probes tiny and opt-in so benchmarking itself doesn't drain weekly quotas.
4. **Metric clarity:**
   - **TTFT (ms):** *lower is faster* (prompt prefill + provider queue wait).
   - **Throughput (tok/s):** *higher is faster*.
   - **Slot score:** user quality rating + fast p50 TTFT + high tok/s + low error/429 rate.

---

## 4. Planned Modules & Data Model (High-Level, Tentative)

> Inspect `packages/db/src/migrations.ts` when starting implementation and append the next unused sequential migration (do not rewrite prior migrations).

### A. `Brainstorm` Module
- **Tables (tentative):** `brainstorm_boards` (`id`, `project_id`, `title`, `scene_json`, `semantic_summary_md`, timestamps), `brainstorm_tasks` (`id`, `board_id`, `title`, `description`, `depends_on_json`, `task_kind`, `est_tokens_p50`, `est_tokens_p90`, `actual_tokens`, `target_week_start`, `calendar_event_id`, `status`).
- **UI:** Board list in nav panel (grouped by project), Excalidraw (MIT) or lightweight canvas in workspace, right-panel inspector for linked research notes, **Convert to Plan**, and **Split into Tasks** (DAG view + editable `~` token ranges + **Send to Calendar**).

### B. Weekly Quota-Reset Ledger & Calendar Integration
- **Tables (tentative):** `provider_quota_windows` (`id`, `profile_id`, `window_kind` e.g. `weekly`, `reset_weekday`, `reset_hour_local`, `timezone`, `budget_tokens`, `updated_at`).
- **Calendar UX:** Render weekly reset markers directly on Month/Week/Agenda views, show remaining weekly bar (`Used / Scheduled / Free` — honest `~` for scheduled estimates), support drag/move between *This Week* and *Next Week*, and warn cleanly when a drop overflows the window.

### C. `Benchmarks` Module & 24h Slot Packer
- **Tables (tentative):** `model_benchmark_samples` (`id`, `profile_id`, `model`, `hour_utc`, `weekday_utc`, `ttft_ms`, `tokens_per_sec`, `prompt_tokens`, `output_tokens`, `status` `ok|rate_limited|error`, `source` `live_turn|micro_probe`, `created_at`), `model_ratings` (`profile_id`, `model`, `task_kind`, `rating_1_5`, `notes`, `updated_at`).
- **UI:** Per-model/profile leaderboard (quality rating, median TTFT, tok/s, error/429 %), **24×7 heatmap** rendered in local timezone via `Intl`, **Best Slots** suggestions, and **Schedule Task Pack** button creating linked `calendar_events` + `scheduled_tasks`.

---

## 5. Phased Implementation Plan (After `0.2`)

1. **Passive Telemetry & Benchmarks MVP:** Capture real `ttft_ms`, `tokens_per_sec`, and `429`/error counts per turn → `Benchmarks` module leaderboard + honest 24×7 heatmap + manual quality ratings.
2. **Quota Windows + Calendar Packing:** Add `provider_quota_windows` + reset markers on existing `Calendar` + weekly budget bar + overflow-to-next-week scheduling.
3. **Brainstorm Canvas + Semantic Graph + Task Splitter:** Integrate MIT Excalidraw (or custom board) + compact semantic-graph compiler + **Split to Tasks** calibrated from real historical `usage` events + **Send to Calendar**.
4. **Auto-Pack Task Batches into Off-Peak Slots:** One-click slot recommender placing queued task packs into the highest-scoring `(profile, model, hour)` windows that still fit inside remaining weekly quota.

---

## 6. Verification Strategy (When Implementing)
- Pure helper unit tests: semantic-graph compression (no raw coordinate noise), P50/P90 token range calibration, weekly reset boundary & DST timezone math, bin-packing overflow to next week, 24h local-timezone heatmap bucketing, empty-bucket `—` handling.
- Full repo gates: `pnpm -r build && pnpm -r typecheck && pnpm test`, static zero-hex / zero-`<select>` / zero-`window.confirm` / zero-SQL-outside-`packages/db/` audits.
