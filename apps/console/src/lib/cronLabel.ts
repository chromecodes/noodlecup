/**
 * Pure cron validation + human-readable schedule labels (Phase T4–T7
 * blueprint §3.2). React-free: used live in the Automations form and for
 * list labels. Mirrors the 5-field cron syntax the Track A scheduler parses
 * (`minute hour day-of-month month day-of-week`).
 */

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface CronValidation {
  ok: boolean;
  /** Helpful, field-specific error; `null` when the expression is valid. */
  error: string | null;
}

const FIELD_NAMES = ["minute", "hour", "day-of-month", "month", "day-of-week"] as const;
/** [min, max] per field (day-of-week accepts 0–7 where 7 = Sunday). */
const FIELD_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

const MONTH_NAMES: Readonly<Record<string, number>> = Object.freeze({
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
});

const DOW_NAMES: Readonly<Record<string, number>> = Object.freeze({
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
});

/** Resolve one cron atom (`*`, number, or month/dow name) to a number or null for `*`. */
function parseAtom(raw: string, fieldIndex: number): number | "*" | null {
  const token = raw.trim().toUpperCase();
  if (!token) return null;
  if (token === "*") return "*";
  if (/^\d+$/.test(token)) return Number(token);
  if (fieldIndex === 3) {
    const month = MONTH_NAMES[token];
    if (month !== undefined) return month;
  }
  if (fieldIndex === 4) {
    const dow = DOW_NAMES[token];
    if (dow !== undefined) return dow;
  }
  return null;
}

/** Validate one comma-separated cron field; returns an error string or null. */
function validateField(raw: string, fieldIndex: number): string | null {
  // Callers only ever pass field indices 0–4 (validated by field count above).
  const [min, max] = FIELD_RANGES[fieldIndex]!;
  const fieldName = FIELD_NAMES[fieldIndex]!;
  const parts = raw.split(",");
  if (parts.some((p) => p.trim() === "")) {
    return `Field ${fieldIndex + 1} (${fieldName}): empty list item — remove the stray comma.`;
  }
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) {
      return `Field ${fieldIndex + 1} (${fieldName}): empty list item — remove the stray comma.`;
    }
    const [base, stepRaw] = trimmed.split("/");
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw) || Number(stepRaw) < 1) {
        return `Field ${fieldIndex + 1} (${fieldName}): step "${stepRaw}" must be a positive integer (e.g. */5).`;
      }
      if (Number(stepRaw) > max) {
        return `Field ${fieldIndex + 1} (${fieldName}): step ${stepRaw} exceeds the field maximum (${max}).`;
      }
    }
    if (base === "*") {
      if (stepRaw === undefined) continue; // `*` is fine
      continue; // `*/n` is fine; step validated above
    }
    if (base === undefined || base === "") {
      return `Field ${fieldIndex + 1} (${fieldName}): "${trimmed}" is missing a value before "/".`;
    }
    const rangeParts = base.split("-");
    if (rangeParts.length > 2) {
      return `Field ${fieldIndex + 1} (${fieldName}): "${trimmed}" has too many "-" separators (use a-b ranges).`;
    }
    const startAtom = parseAtom(rangeParts[0] ?? "", fieldIndex);
    if (startAtom === null) {
      return describeBadAtom(rangeParts[0] ?? "", fieldIndex);
    }
    if (startAtom === "*") {
      return `Field ${fieldIndex + 1} (${fieldName}): "${trimmed}" mixes "*" with a range or step (use */${stepRaw ?? "n"} or explicit numbers).`;
    }
    const start = startAtom as number;
    if (start < min || start > max) {
      return `Field ${fieldIndex + 1} (${fieldName}): ${start} is out of range (${min}–${max}).`;
    }
    if (rangeParts.length === 2) {
      const endAtom = parseAtom(rangeParts[1] ?? "", fieldIndex);
      if (endAtom === null) {
        return describeBadAtom(rangeParts[1] ?? "", fieldIndex);
      }
      if (endAtom === "*") {
        return `Field ${fieldIndex + 1} (${fieldName}): "${trimmed}" mixes a number with "*" in a range.`;
      }
      const end = endAtom as number;
      if (end < min || end > max) {
        return `Field ${fieldIndex + 1} (${fieldName}): ${end} is out of range (${min}–${max}).`;
      }
      if (end < start) {
        return `Field ${fieldIndex + 1} (${fieldName}): range end ${end} is before start ${start} (wrapping is not supported).`;
      }
    }
  }
  return null;
}

function describeBadAtom(raw: string, fieldIndex: number): string {
  const fieldName = FIELD_NAMES[fieldIndex]!;
  if (fieldIndex === 3) {
    return `Field 4 (month): "${raw}" is not a number 1–12 or a month name (JAN–DEC).`;
  }
  if (fieldIndex === 4) {
    return `Field 5 (day-of-week): "${raw}" is not a number 0–7 or a day name (SUN–SAT).`;
  }
  return `Field ${fieldIndex + 1} (${fieldName}): "${raw}" is not a valid number or "*".`;
}

/**
 * Validate a 5-field cron expression (`minute hour dom month dow`).
 * Returns `{ ok: true, error: null }` when valid, otherwise a helpful,
 * field-specific error message suitable for live form feedback.
 */
export function validateCronExpression(expr: string): CronValidation {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ok: false, error: "Cron expression is empty — use e.g. `*/5 * * * *` for every 5 minutes." };
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      ok: false,
      error: `Expected 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}.`,
    };
  }
  for (let i = 0; i < fields.length; i++) {
    const err = validateField(fields[i]!, i); // length === 5 checked above
    if (err) return { ok: false, error: err };
  }
  return { ok: true, error: null };
}

// ---------------------------------------------------------------------------
// Human-readable labels
// ---------------------------------------------------------------------------

const DOW_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** `HH:MM` 24-hour time-of-day label from cron minute/hour numbers. */
function timeOfDay(minute: number, hour: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** Compact timestamp for "last run" / "next run" / one-time labels. */
export function formatTimestamp(ts: number): string {
  return new Date(ts).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** Parse a simple fixed-integer cron field (e.g. `"0"`, `"9"`) or null. */
function fixedNumber(field: string): number | null {
  return /^\d+$/.test(field.trim()) ? Number(field.trim()) : null;
}

/** Parse star-slash step fields (e.g. `*` / `5`); returns the step or null. */
function stepField(field: string): number | null {
  const m = /^\*\/(\d+)$/.exec(field.trim());
  return m ? Number(m[1]) : null;
}

/** Parse a day-of-week list field (numbers or SUN–SAT names) into labels; null when unparseable. */
function dowLabels(field: string): string[] | null {
  const parts = field.split(",").map((p) => p.trim());
  if (parts.length === 0) return null;
  const labels: string[] = [];
  for (const p of parts) {
    let n: number;
    if (/^\d+$/.test(p)) {
      n = Number(p) % 7; // 7 → Sunday
    } else {
      const named = DOW_NAMES[p.toUpperCase()];
      if (named === undefined) return null;
      n = named;
    }
    const label = DOW_LABELS[n]!; // n is 0–6 after the modulo/name lookup
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.length > 0 ? labels : null;
}

/**
 * Concise human-readable label for a scheduled task.
 *
 * - `runAt` set → `"One-time: <timestamp>"` (one-time mode wins).
 * - Both null → `"Not scheduled"`.
 * - Recognized recurring patterns → `"Every 5 minutes"`, `"Daily at 09:00"`,
 *   `"Weekly on Monday at 08:30"`, `"Monthly on day 1 at 00:00"`, etc.
 * - Invalid or complex cron → honest `"Custom cron: <expr>"` fallback.
 */
export function describeSchedule(cronExpression: string | null, runAt: number | null): string {
  if (runAt !== null && Number.isFinite(runAt)) {
    return `One-time: ${formatTimestamp(runAt)}`;
  }
  const expr = (cronExpression ?? "").trim();
  if (!expr) return "Not scheduled";
  if (!validateCronExpression(expr).ok) return `Custom cron: ${expr}`;

  // Validated above: exactly five whitespace-separated fields.
  const [minute = "", hour = "", dom = "", month = "", dow = ""] = expr.split(/\s+/);
  const minuteStep = stepField(minute);
  const hourStep = stepField(hour);
  const allWildcard = dom === "*" && month === "*" && dow === "*";

  // Every minute: * * * * *
  if (minute === "*" && hour === "*" && allWildcard) return "Every minute";

  // Every N minutes: */N * * * *
  if (minuteStep !== null && hour === "*" && allWildcard) {
    return minuteStep === 1 ? "Every minute" : `Every ${minuteStep} minutes`;
  }
  // Every N hours at :MM: M */N * * *  (and hourly when N === 1)
  const minuteFixed = fixedNumber(minute);
  if (minuteFixed !== null && hourStep !== null && dom === "*" && month === "*" && dow === "*") {
    const time = `:${pad2(minuteFixed)}`;
    return hourStep === 1 ? `Hourly at ${time}` : `Every ${hourStep} hours at ${time}`;
  }
  // Hourly: 0 * * * * (fixed minute, wildcard hour)
  if (minuteFixed !== null && hour === "*" && allWildcard) {
    return `Hourly at :${pad2(minuteFixed)}`;
  }

  const hourFixed = fixedNumber(hour);
  if (minuteFixed === null || hourFixed === null) return `Custom cron: ${expr}`;
  const time = timeOfDay(minuteFixed, hourFixed);

  // Daily: M H * * *
  if (allWildcard) return `Daily at ${time}`;

  // Weekly: M H * * <dow-list>
  if (dom === "*" && month === "*") {
    const labels = dowLabels(dow);
    if (labels) {
      const days = labels.length === 1 ? (labels[0] ?? "") : labels.join(", ");
      return `Weekly on ${days} at ${time}`;
    }
  }

  // Monthly: M H <dom> * *
  if (month === "*" && dow === "*") {
    const domNum = fixedNumber(dom);
    if (domNum !== null) return `Monthly on day ${domNum} at ${time}`;
  }

  // Annually: M H <dom> <month> *
  if (dow === "*" && month !== "*") {
    const domNum = fixedNumber(dom);
    const monthNum = fixedNumber(month);
    if (domNum !== null && monthNum !== null && monthNum >= 1 && monthNum <= 12) {
      return `Annually on ${MONTH_LABELS[monthNum - 1] ?? ""} ${domNum} at ${time}`;
    }
  }

  return `Custom cron: ${expr}`;
}