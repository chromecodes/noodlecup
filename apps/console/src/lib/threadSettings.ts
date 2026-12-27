/**
 * Pure, React-free client preferences & snooze rule helpers for
 * Settings → Threads (docs/threads-settings-and-import-redesign-blueprint.md).
 */
import {
  PermissionModeSchema,
  WorkspaceModeSchema,
  type PermissionMode,
  type ProfileDiscovery,
  type ProfileRecord,
  type WorkspaceMode,
} from "@noodlecup/domain";

export const THREAD_SETTINGS_STORAGE_KEY = "noodlecup:thread-settings";

export type SnoozeRuleKind = "after_hours" | "today_at" | "tomorrow_at" | "weekday_at";

export interface SnoozeRule {
  id: string;
  kind: SnoozeRuleKind;
  /** Used when `kind === "after_hours"` (clamped 1–168). */
  hours: number;
  /** Used for `today_at`, `tomorrow_at`, `weekday_at` ("HH:MM", 24h). */
  time: string;
  /** 0 = Sun … 6 = Sat, used when `kind === "weekday_at"`. */
  weekday: number;
}

export interface ThreadSettings {
  version: 1;
  // New projects
  projectStartDir: string;
  cloneIntoHostFolders: boolean;
  // New threads
  defaultModel: string;
  fallbackModel: string;
  defaultPermissionMode: PermissionMode;
  defaultWorkspaceMode: WorkspaceMode;
  // Snooze
  snoozeOptions: SnoozeRule[];
  // Usage limits
  resumeAfterUsageLimits: boolean;
  snoozeUntilLimitsReset: boolean;
  // Auto-settle
  autoSettleMerged: boolean;
  autoSettleInactive: boolean;
  autoSettleInactiveDays: number;
  keepThreadsWithPr: boolean;
  // Text generation
  textGenerationModel: string;
  suggestNextPrompt: boolean;
}

export const SNOOZE_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export const SNOOZE_RULE_KIND_OPTIONS: readonly { value: SnoozeRuleKind; label: string }[] = [
  { value: "after_hours", label: "After N hours" },
  { value: "today_at", label: "Today at" },
  { value: "tomorrow_at", label: "Tomorrow at" },
  { value: "weekday_at", label: "Weekday at" },
] as const;

export function defaultSnoozeOptions(): SnoozeRule[] {
  return [
    { id: "snooze-1h", kind: "after_hours", hours: 1, time: "09:00", weekday: 1 },
    { id: "snooze-3h", kind: "after_hours", hours: 3, time: "09:00", weekday: 1 },
    { id: "snooze-tomorrow", kind: "tomorrow_at", hours: 1, time: "09:00", weekday: 1 },
  ];
}

export function defaultThreadSettings(): ThreadSettings {
  return {
    version: 1,
    projectStartDir: "",
    cloneIntoHostFolders: false,
    defaultModel: "",
    fallbackModel: "",
    defaultPermissionMode: "prompt",
    defaultWorkspaceMode: "shared",
    snoozeOptions: defaultSnoozeOptions(),
    resumeAfterUsageLimits: false,
    snoozeUntilLimitsReset: false,
    autoSettleMerged: true,
    autoSettleInactive: false,
    autoSettleInactiveDays: 7,
    keepThreadsWithPr: true,
    textGenerationModel: "",
    suggestNextPrompt: false,
  };
}

export function clampInactiveDays(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 7;
  return Math.min(365, Math.max(1, Math.round(n)));
}

export function clampSnoozeHours(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(168, Math.max(1, Math.round(n)));
}

export function normalizeTimeHHMM(value: unknown, fallback = "09:00"): string {
  if (typeof value !== "string") return fallback;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return fallback;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function normalizeWeekday(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  return ((Math.round(n) % 7) + 7) % 7;
}

function isSnoozeKind(value: unknown): value is SnoozeRuleKind {
  return value === "after_hours" || value === "today_at" || value === "tomorrow_at" || value === "weekday_at";
}

function sanitizeSnoozeRule(raw: unknown, index: number): SnoozeRule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind: SnoozeRuleKind = isSnoozeKind(r.kind) ? r.kind : "after_hours";
  const id = typeof r.id === "string" && r.id.trim().length > 0 ? r.id.trim() : `snooze-${index + 1}`;
  return {
    id,
    kind,
    hours: clampSnoozeHours(r.hours),
    time: normalizeTimeHHMM(r.time, "09:00"),
    weekday: normalizeWeekday(r.weekday),
  };
}

function parseBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** Validate and normalize any parsed JSON object into a safe `ThreadSettings`. */
export function normalizeThreadSettings(raw: unknown): ThreadSettings {
  const defaults = defaultThreadSettings();
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;

  const permParsed = PermissionModeSchema.safeParse(obj.defaultPermissionMode);
  const wsParsed = WorkspaceModeSchema.safeParse(obj.defaultWorkspaceMode);

  let snoozeOptions: SnoozeRule[] = defaults.snoozeOptions;
  if (Array.isArray(obj.snoozeOptions)) {
    const cleaned = obj.snoozeOptions
      .map((item, idx) => sanitizeSnoozeRule(item, idx))
      .filter((item): item is SnoozeRule => item !== null);
    snoozeOptions = cleaned.length > 0 ? cleaned : defaults.snoozeOptions;
  }

  return {
    version: 1,
    projectStartDir: parseString(obj.projectStartDir, defaults.projectStartDir).trim(),
    cloneIntoHostFolders: parseBool(obj.cloneIntoHostFolders, defaults.cloneIntoHostFolders),
    defaultModel: parseString(obj.defaultModel, defaults.defaultModel),
    fallbackModel: parseString(obj.fallbackModel, defaults.fallbackModel),
    defaultPermissionMode: permParsed.success ? permParsed.data : defaults.defaultPermissionMode,
    defaultWorkspaceMode: wsParsed.success ? wsParsed.data : defaults.defaultWorkspaceMode,
    snoozeOptions,
    resumeAfterUsageLimits: parseBool(obj.resumeAfterUsageLimits, defaults.resumeAfterUsageLimits),
    snoozeUntilLimitsReset: parseBool(obj.snoozeUntilLimitsReset, defaults.snoozeUntilLimitsReset),
    autoSettleMerged: parseBool(obj.autoSettleMerged, defaults.autoSettleMerged),
    autoSettleInactive: parseBool(obj.autoSettleInactive, defaults.autoSettleInactive),
    autoSettleInactiveDays: clampInactiveDays(obj.autoSettleInactiveDays),
    keepThreadsWithPr: parseBool(obj.keepThreadsWithPr, defaults.keepThreadsWithPr),
    textGenerationModel: parseString(obj.textGenerationModel, defaults.textGenerationModel),
    suggestNextPrompt: parseBool(obj.suggestNextPrompt, defaults.suggestNextPrompt),
  };
}

export function readThreadSettings(storage?: Pick<Storage, "getItem">): ThreadSettings {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = store?.getItem(THREAD_SETTINGS_STORAGE_KEY);
    if (!raw) return defaultThreadSettings();
    return normalizeThreadSettings(JSON.parse(raw) as unknown);
  } catch {
    return defaultThreadSettings();
  }
}

export function writeThreadSettings(settings: ThreadSettings, storage?: Pick<Storage, "setItem">): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(THREAD_SETTINGS_STORAGE_KEY, JSON.stringify(normalizeThreadSettings(settings)));
  } catch {
    /* ignore storage quota / private-mode errors */
  }
}

// ---- Snooze resolution & preview helpers ----

export interface ResolvedSnoozeOption {
  rule: SnoozeRule;
  /** Resolved epoch ms trigger time, or `null` if `today_at` has already passed. */
  triggerAt: number | null;
  /** Short menu label (`"In 1 hour"`, `"Tomorrow"`, `"Mon 09:00"`, `"22:18"`). */
  label: string;
  /** Secondary formatted clock/date hint (`"22:18"`, `"09:00"`, `"Mon 09:00"`). */
  timeHint: string;
  /** Validation note when duplicate or already passed today. */
  warning: "Same time as an option above" | "Passed for today" | null;
}

function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function parseTimeParts(time: string): [number, number] {
  const normalized = normalizeTimeHHMM(time, "09:00");
  const [hStr = "9", mStr = "0"] = normalized.split(":");
  return [Number(hStr), Number(mStr)];
}

/**
 * Resolve every snooze rule against `now`, sort soonest-first (past-today
 * entries last), flag duplicate trigger minutes and passed-today entries.
 */
export function resolveSnoozeOptions(rules: readonly SnoozeRule[], now: Date = new Date()): ResolvedSnoozeOption[] {
  const nowMs = now.getTime();
  const draft: Array<{
    rule: SnoozeRule;
    triggerAt: number | null;
    label: string;
    timeHint: string;
    passedToday: boolean;
  }> = rules.map((rawRule) => {
    const rule: SnoozeRule = {
      ...rawRule,
      hours: clampSnoozeHours(rawRule.hours),
      time: normalizeTimeHHMM(rawRule.time, "09:00"),
      weekday: normalizeWeekday(rawRule.weekday),
    };
    const [hours, minutes] = parseTimeParts(rule.time);

    if (rule.kind === "after_hours") {
      const target = new Date(nowMs + rule.hours * 3_600_000);
      return {
        rule,
        triggerAt: target.getTime(),
        label: rule.hours === 1 ? "In 1 hour" : `In ${rule.hours} hours`,
        timeHint: formatClock(target),
        passedToday: false,
      };
    }

    if (rule.kind === "today_at") {
      const target = new Date(now);
      target.setHours(hours, minutes, 0, 0);
      const passed = target.getTime() <= nowMs;
      return {
        rule,
        triggerAt: passed ? null : target.getTime(),
        label: rule.time,
        timeHint: passed ? "Passed for today" : `Today ${rule.time}`,
        passedToday: passed,
      };
    }

    if (rule.kind === "tomorrow_at") {
      const target = new Date(now);
      target.setDate(target.getDate() + 1);
      target.setHours(hours, minutes, 0, 0);
      return {
        rule,
        triggerAt: target.getTime(),
        label: "Tomorrow",
        timeHint: rule.time,
        passedToday: false,
      };
    }

    // weekday_at: next occurrence of `rule.weekday` at `HH:MM` strictly in the future
    const target = new Date(now);
    let delta = (rule.weekday - target.getDay() + 7) % 7;
    target.setDate(target.getDate() + delta);
    target.setHours(hours, minutes, 0, 0);
    if (target.getTime() <= nowMs) {
      delta = delta === 0 ? 7 : delta;
      target.setDate(target.getDate() + 7);
    }
    const dayLabel = SNOOZE_WEEKDAYS[target.getDay()] ?? "Day";
    return {
      rule,
      triggerAt: target.getTime(),
      label: `${dayLabel} ${rule.time}`,
      timeHint: `${dayLabel} ${rule.time}`,
      passedToday: false,
    };
  });

  // Sort soonest-first; past-today items sink to the bottom so users can inspect/fix them.
  draft.sort((a, b) => {
    if (a.triggerAt === null && b.triggerAt === null) return 0;
    if (a.triggerAt === null) return 1;
    if (b.triggerAt === null) return -1;
    return a.triggerAt - b.triggerAt;
  });

  const seenMinutes = new Set<number>();
  return draft.map((item) => {
    let warning: ResolvedSnoozeOption["warning"] = null;
    if (item.passedToday || item.triggerAt === null) {
      warning = "Passed for today";
    } else {
      const minuteBucket = Math.floor(item.triggerAt / 60_000);
      if (seenMinutes.has(minuteBucket)) {
        warning = "Same time as an option above";
      } else {
        seenMinutes.add(minuteBucket);
      }
    }
    return {
      rule: item.rule,
      triggerAt: item.triggerAt,
      label: item.label,
      timeHint: item.timeHint,
      warning,
    };
  });
}

/** Format the live menu summary: `"Menu now: In 1 hour · In 3 hours · Tomorrow · Indefinitely"`. */
export function formatSnoozeMenuSummary(resolved: readonly ResolvedSnoozeOption[]): string {
  const active = resolved.filter((item) => item.triggerAt !== null && item.warning === null).map((item) => item.label);
  const parts = [...active, "Indefinitely"];
  return `Menu now: ${parts.join(" · ")}`;
}

/** Create a unique client-side snooze rule id without relying on global crypto. */
export function nextSnoozeRuleId(existing: readonly SnoozeRule[]): string {
  const used = new Set(existing.map((r) => r.id));
  let idx = existing.length + 1;
  while (used.has(`snooze-${idx}`)) idx += 1;
  return `snooze-${idx}`;
}

// ---- Dynamic model choice helpers (zero hardcoded models/providers) ----

export interface LiveModelOption {
  /** Encoded as `<profileId>::<modelId>` for unambiguous selection. */
  value: string;
  profileId: string;
  profileName: string;
  harnessId: string;
  modelId: string;
  label: string;
}

/** Build a flat, deduplicated list of live model options from profiles + discoveries. */
export function buildLiveModelOptions(
  profiles: readonly ProfileRecord[],
  discoveries?: Record<string, ProfileDiscovery>,
): LiveModelOption[] {
  const out: LiveModelOption[] = [];
  const seen = new Set<string>();
  for (const profile of profiles) {
    const disc = discoveries?.[profile.id];
    const discoveredModels = disc?.models ?? [];
    for (const model of discoveredModels) {
      const value = `${profile.id}::${model.id}`;
      if (seen.has(value)) continue;
      seen.add(value);
      out.push({
        value,
        profileId: profile.id,
        profileName: profile.name,
        harnessId: profile.harnessId,
        modelId: model.id,
        label: `${profile.name} · ${model.label || model.id}`,
      });
    }
    // Include profile's configured defaultModel if not already in discovery list.
    if (profile.defaultModel) {
      const value = `${profile.id}::${profile.defaultModel}`;
      if (!seen.has(value)) {
        seen.add(value);
        out.push({
          value,
          profileId: profile.id,
          profileName: profile.name,
          harnessId: profile.harnessId,
          modelId: profile.defaultModel,
          label: `${profile.name} · ${profile.defaultModel}`,
        });
      }
    }
  }
  return out;
}

/** Parse an encoded `<profileId>::<modelId>` model preference safely. */
export function parseModelPreference(encoded: string): { profileId: string; modelId: string } | null {
  const idx = encoded.indexOf("::");
  if (idx <= 0 || idx + 2 >= encoded.length) return null;
  return { profileId: encoded.slice(0, idx), modelId: encoded.slice(idx + 2) };
}

/** Human labels for real `PermissionModeSchema` enum values. */
export function permissionModeLabel(mode: PermissionMode): string {
  switch (mode) {
    case "prompt":
      return "Prompt (ask before actions)";
    case "auto":
      return "Auto (run without asking)";
  }
}

/** Human labels for real `WorkspaceModeSchema` enum values. */
export function workspaceModeLabel(mode: WorkspaceMode): string {
  switch (mode) {
    case "shared":
      return "Shared (project root)";
    case "worktree":
      return "Worktree (isolated branch checkout)";
  }
}

/**
 * Pure client-side preview of the destination path for cloning a git repo
 * (mirrors server `resolveCloneDestination`). Returns `null` when the URL is
 * invalid or unsafe.
 */
export function computeClonePreviewPath(
  rawUrl: string,
  baseDir: string,
  cloneIntoHostFolders: boolean,
): string | null {
  const url = rawUrl.trim();
  if (!url || /[\0-\x1f\x7f\s]/.test(url) || url.startsWith("-")) return null;
  // Reject traversal markers BEFORE URL normalization collapses `..` segments.
  if (/(?:^|\/|\\)\.\.(?:\/|\\|$)|%2e%2e/i.test(url)) return null;
  let host = "";
  let rawPath = "";
  const scpMatch = /^([a-zA-Z0-9._-]+@)?([a-zA-Z0-9.-]+):([^\s:]+)$/.exec(url);
  if (scpMatch && !url.includes("://")) {
    host = scpMatch[2]!;
    rawPath = scpMatch[3]!;
  } else {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:") return null;
      host = parsed.hostname;
      rawPath = parsed.pathname;
    } catch {
      return null;
    }
  }
  const cleanHost = host.toLowerCase();
  if (!cleanHost || cleanHost === "." || cleanHost === ".." || !/^[a-zA-Z0-9.-]+$/.test(cleanHost)) return null;
  const parts = rawPath.replace(/^\/+/, "").replace(/\/+$/, "").split("/");
  if (parts.length === 0 || !parts[0]) return null;
  const last = parts[parts.length - 1]!;
  const segs = [...parts.slice(0, -1), last.endsWith(".git") ? last.slice(0, -4) : last];
  for (const s of segs) {
    if (!s || s === "." || s === ".." || !/^[a-zA-Z0-9._-]+$/.test(s)) return null;
  }
  const base = (baseDir.trim() || "~").replace(/\/+$/, "");
  const tail = cloneIntoHostFolders ? [cleanHost, ...segs] : [segs[segs.length - 1]!];
  return `${base}/${tail.join("/")}`;
}

/** True when pressing `Tab` in the composer should accept the next-prompt ghost suggestion. */
export function shouldAcceptNextPromptOnTab(opts: {
  key: string;
  value: string;
  suggestion: string | null | undefined;
  paletteOpen: boolean;
}): boolean {
  if (opts.key !== "Tab") return false;
  if (opts.paletteOpen) return false;
  if (opts.value.length > 0) return false;
  return typeof opts.suggestion === "string" && opts.suggestion.trim().length > 0;
}
