import type {
  CreateScheduledTaskInput,
  PatchScheduledTaskInput,
  ScheduledTaskRecord,
} from "@noodlecup/domain";
import {
  CreateScheduledTaskSchema,
  PatchScheduledTaskSchema,
} from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";

export interface CronField {
  /** Sorted allowed integer values. */
  values: number[];
  /** True only when the raw field is `*` (used for dom/dow OR semantics). */
  wildcard: boolean;
}

export interface ParsedCron {
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
}

export interface SchedulerSessionSender {
  sendMessage(threadId: string, text: string, opts?: unknown): Promise<unknown>;
}

export interface SchedulerOptions {
  repos: Repositories;
  /** WS broadcast hook for `schedule_triggered` events. */
  broadcast?: (payload: unknown) => void;
  /** Optional session manager used to post `prompt` into `threadId`. */
  sessionManager?: SchedulerSessionSender | null;
  /** Injectable clock (tests). */
  now?: () => number;
  /** Explicit auto-start override; defaults to enabled outside `NODE_ENV=test`. */
  autoStart?: boolean;
  /** Timer loop interval (default 1000ms). */
  tickIntervalMs?: number;
}

const HORIZON_MS = 5 * 366 * 24 * 60 * 60 * 1000;

function parseInteger(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid cron ${label}: "${raw}"`);
  return Number.parseInt(raw, 10);
}

export function parseCronField(
  field: string,
  min: number,
  max: number,
  opts: { allowSevenAsZero?: boolean } = {},
): CronField {
  const raw = field.trim();
  if (!raw) throw new Error("Invalid cron field: empty");
  if (raw.includes("/") && raw.split("/").length > 2) {
    throw new Error(`Invalid cron field: "${raw}"`);
  }
  const wildcard = raw === "*";
  const effectiveMax = opts.allowSevenAsZero ? Math.max(max, 7) : max;
  const out = new Set<number>();

  for (const part of raw.split(",")) {
    const piece = part.trim();
    if (!piece) throw new Error(`Invalid cron field: "${raw}"`);
    const basePart = piece.split("/")[0] ?? "";
    const stepPart = piece.split("/")[1];
    let step = 1;
    if (stepPart !== undefined) {
      step = parseInteger(stepPart, "step");
      if (step <= 0) throw new Error(`Invalid cron step: "${piece}"`);
    }
    let start: number;
    let end: number;
    if (basePart === "*") {
      start = min;
      end = effectiveMax;
    } else if (basePart.includes("-")) {
      const bounds = basePart.split("-");
      if (bounds.length !== 2) throw new Error(`Invalid cron range: "${piece}"`);
      start = parseInteger(bounds[0] ?? "", "range start");
      end = parseInteger(bounds[1] ?? "", "range end");
      if (start > end) throw new Error(`Invalid cron range: "${piece}"`);
    } else {
      start = parseInteger(basePart, "value");
      end = stepPart !== undefined ? effectiveMax : start;
    }
    if (start < min || end > effectiveMax || start > effectiveMax) {
      throw new Error(`Cron value out of range in "${piece}" (expected ${min}-${effectiveMax})`);
    }
    for (let value = start; value <= end; value += step) {
      let normalized = value;
      if (opts.allowSevenAsZero && value === 7) normalized = 0;
      if (normalized < min || normalized > max) continue;
      out.add(normalized);
    }
  }
  if (out.size === 0) throw new Error(`Invalid cron field: "${raw}"`);
  return { values: [...out].sort((a, b) => a - b), wildcard };
}

export function parseCron(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Invalid cron expression: expected 5 fields, got ${fields.length}`);
  }
  return {
    minute: parseCronField(fields[0]!, 0, 59),
    hour: parseCronField(fields[1]!, 0, 23),
    dayOfMonth: parseCronField(fields[2]!, 1, 31),
    month: parseCronField(fields[3]!, 1, 12),
    dayOfWeek: parseCronField(fields[4]!, 0, 6, { allowSevenAsZero: true }),
  };
}

function dayMatches(parsed: ParsedCron, dayOfMonth: number, dayOfWeek: number): boolean {
  const domRestricted = !parsed.dayOfMonth.wildcard;
  const dowRestricted = !parsed.dayOfWeek.wildcard;
  const domMatch = parsed.dayOfMonth.values.includes(dayOfMonth);
  const dowMatch = parsed.dayOfWeek.values.includes(dayOfWeek);
  if (domRestricted && dowRestricted) return domMatch || dowMatch;
  if (domRestricted) return domMatch;
  if (dowRestricted) return dowMatch;
  return true;
}

function asParsed(expr: string | ParsedCron): ParsedCron {
  return typeof expr === "string" ? parseCron(expr) : expr;
}

/** Local-time 5-field cron matcher (minute hour dom month dow). */
export function matchesCron(expr: string | ParsedCron, at: Date | number = new Date()): boolean {
  const parsed = asParsed(expr);
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return false;
  return (
    parsed.minute.values.includes(date.getMinutes()) &&
    parsed.hour.values.includes(date.getHours()) &&
    parsed.month.values.includes(date.getMonth() + 1) &&
    dayMatches(parsed, date.getDate(), date.getDay())
  );
}

/**
 * Returns the next local-time run timestamp strictly after `fromMs`, or null
 * when no match exists within 5 years.
 */
export function computeNextRunAt(expr: string, fromMs: number = Date.now()): number | null {
  const parsed = parseCron(expr);
  const start = new Date(fromMs);
  if (Number.isNaN(start.getTime())) return null;
  // Advance to the next whole minute boundary (strictly in the future).
  const cursor = new Date(start.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  const horizon = fromMs + HORIZON_MS;

  while (cursor.getTime() <= horizon) {
    if (!parsed.month.values.includes(cursor.getMonth() + 1)) {
      cursor.setDate(1);
      cursor.setHours(0, 0, 0, 0);
      cursor.setMonth(cursor.getMonth() + 1);
      continue;
    }
    if (!dayMatches(parsed, cursor.getDate(), cursor.getDay())) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hour.values.includes(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!parsed.minute.values.includes(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }
    return cursor.getTime();
  }
  return null;
}

function computeNextForTask(
  cronExpression: string | null,
  runAt: number | null,
  enabled: boolean,
  fromMs: number,
): number | null {
  if (!enabled) return null;
  if (cronExpression) return computeNextRunAt(cronExpression, fromMs);
  if (runAt !== null) return runAt;
  return null;
}

/**
 * Persistent scheduled tasks backed by `scheduled_tasks` rows. A timer loop
 * ticks enabled tasks whose `nextRunAt <= now`, broadcasts
 * `schedule_triggered` WS events, and optionally posts the prompt into the
 * task's thread. The loop stays disabled in `NODE_ENV=test` unless explicitly
 * started.
 */
export class Scheduler {
  private readonly repos: Repositories;
  private readonly broadcast: (payload: unknown) => void;
  private readonly sessionManager: SchedulerSessionSender | null;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(opts: SchedulerOptions) {
    this.repos = opts.repos;
    this.broadcast = opts.broadcast ?? (() => {});
    this.sessionManager = opts.sessionManager ?? null;
    this.now = opts.now ?? (() => Date.now());
    this.tickIntervalMs = Math.max(1, Math.floor(opts.tickIntervalMs ?? 1_000));
    const autoStart =
      opts.autoStart !== undefined ? opts.autoStart : process.env.NODE_ENV !== "test";
    if (autoStart) this.start();
  }

  list(): ScheduledTaskRecord[] {
    return this.repos.scheduledTasks.list();
  }

  get(id: string): ScheduledTaskRecord | null {
    return this.repos.scheduledTasks.get(id);
  }

  create(input: CreateScheduledTaskInput): ScheduledTaskRecord {
    const parsed = CreateScheduledTaskSchema.parse(input);
    const now = this.now();
    const cronExpression =
      typeof parsed.cronExpression === "string" && parsed.cronExpression.trim().length > 0
        ? parsed.cronExpression.trim()
        : null;
    const runAt = typeof parsed.runAt === "number" ? parsed.runAt : null;
    if (cronExpression) parseCron(cronExpression);
    const enabled = parsed.enabled !== false;
    const nextRunAt = computeNextForTask(cronExpression, runAt, enabled, now);
    return this.repos.scheduledTasks.create({
      actorId: parsed.actorId,
      projectId: parsed.projectId ?? null,
      threadId: parsed.threadId ?? null,
      name: parsed.name,
      prompt: parsed.prompt,
      cronExpression,
      runAt,
      enabled,
      nextRunAt,
    });
  }

  patch(id: string, input: PatchScheduledTaskInput): ScheduledTaskRecord | null {
    const existing = this.repos.scheduledTasks.get(id);
    if (!existing) return null;
    const parsed = PatchScheduledTaskSchema.parse(input);
    const now = this.now();
    const cronExpression =
      parsed.cronExpression !== undefined ? parsed.cronExpression : existing.cronExpression;
    const runAt = parsed.runAt !== undefined ? parsed.runAt : existing.runAt;
    if (cronExpression && runAt !== null) {
      throw new Error("cronExpression and runAt are mutually exclusive");
    }
    if (cronExpression) parseCron(cronExpression);
    const enabled = parsed.enabled !== undefined ? parsed.enabled : existing.enabled;
    const scheduleChanged =
      parsed.cronExpression !== undefined || parsed.runAt !== undefined || parsed.enabled !== undefined;
    const nextRunAt = scheduleChanged
      ? computeNextForTask(cronExpression, runAt, enabled, now)
      : existing.nextRunAt;
    return this.repos.scheduledTasks.patch(id, {
      ...(parsed.projectId !== undefined ? { projectId: parsed.projectId } : {}),
      ...(parsed.threadId !== undefined ? { threadId: parsed.threadId } : {}),
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
      ...(parsed.cronExpression !== undefined ? { cronExpression } : {}),
      ...(parsed.runAt !== undefined ? { runAt } : {}),
      ...(parsed.enabled !== undefined ? { enabled } : {}),
      nextRunAt,
    });
  }

  remove(id: string): boolean {
    return this.repos.scheduledTasks.delete(id);
  }

  private async execute(task: ScheduledTaskRecord, at: number): Promise<ScheduledTaskRecord | null> {
    let lastStatus: "ok" | "error" = "ok";
    let lastError: string | null = null;
    this.broadcast({
      type: "schedule_triggered",
      taskId: task.id,
      name: task.name,
      threadId: task.threadId,
      prompt: task.prompt,
      at,
    });
    if (task.threadId && this.sessionManager) {
      try {
        await this.sessionManager.sendMessage(task.threadId, task.prompt);
      } catch (err) {
        lastStatus = "error";
        lastError = err instanceof Error ? err.message : String(err);
        if (lastError.length > 500) lastError = lastError.slice(0, 500);
      }
    }
    // A disabled task triggered via `runNow` stays disabled with no next run.
    const nextRunAt =
      task.enabled && task.cronExpression ? computeNextRunAt(task.cronExpression, at) : null;
    const enabled = task.enabled && !!task.cronExpression && nextRunAt !== null;
    return this.repos.scheduledTasks.patch(task.id, {
      lastRunAt: at,
      lastStatus,
      lastError,
      nextRunAt,
      enabled,
    });
  }

  /** Trigger a task immediately regardless of its scheduled time. */
  async runNow(id: string): Promise<ScheduledTaskRecord | null> {
    const task = this.repos.scheduledTasks.get(id);
    if (!task) return null;
    return this.execute(task, this.now());
  }

  /** Fire all enabled tasks due at `at`; reentrancy-guarded. */
  async tick(at: number = this.now()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const enabled = this.repos.scheduledTasks.list({ enabled: true });
      const due = enabled
        .filter((task) => task.nextRunAt !== null && task.nextRunAt <= at)
        .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));
      for (const task of due) {
        const current = this.repos.scheduledTasks.get(task.id);
        if (!current || !current.enabled) continue;
        await this.execute(current, at);
      }
    } finally {
      this.ticking = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  close(): void {
    this.stop();
  }
}
