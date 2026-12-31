/**
 * Pure TTS player logic: preferences persistence, sentence chunking,
 * duration estimation, seek math and time formatting.
 *
 * Zero React imports. Storage and event dispatch are guarded so every
 * helper is safe outside a browser (unit tests, SSR).
 */

export type TtsUiMode = "classic" | "compact";
export type TtsPosition = "bottom-center" | "bottom-right" | "bottom-left" | "top-right";
export type TtsEngine = "auto" | "kokoro" | "browser";
export type EffectiveTtsEngine = "kokoro" | "browser" | "none";

/** Playback speeds offered by the player's speed control. */
export const TTS_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type TtsSpeed = (typeof TTS_SPEEDS)[number];

export const TTS_POSITIONS: readonly TtsPosition[] = ["bottom-center", "bottom-right", "bottom-left", "top-right"];
export const TTS_UI_MODES: readonly TtsUiMode[] = ["classic", "compact"];
export const TTS_ENGINES: readonly TtsEngine[] = ["auto", "kokoro", "browser"];

export interface TtsPrefs {
  version: 1;
  autoStart: boolean;
  voiceUri: string | null;
  defaultRate: number;
  position: TtsPosition;
  uiMode: TtsUiMode;
  engine: TtsEngine;
  kokoroVoice: string | null;
}

export const TTS_PREFS_KEY = "noodlecup:tts-prefs";
export const TTS_PREFS_CHANGED_EVENT = "noodlecup:tts-prefs-changed";

/** Honest baseline speech rate: ~150 words per minute at 1x. */
export const BASE_WPM = 150;
/** Max words per chunk: keeps utterances short (browsers stall on very long ones) and seeking precise. */
export const MAX_CHUNK_WORDS = 42;
/** Smaller opening chunk target for Kokoro so time-to-first-audio drops while chunk 1 prefetches. */
export const KOKORO_FIRST_CHUNK_WORDS = 16;
/**
 * Progressive Kokoro chunk word-cap schedule (chunk 0 <= 16w, chunk 1 <= 20w,
 * chunk 2 <= 30w, chunk 3+ <= 42w). Eliminates the 16w -> 42w synthesis cliff
 * while keeping time-to-first-audio fast.
 */
export const KOKORO_CHUNK_RAMP = [16, 20, 30, 42] as const;

export interface SplitSpeechChunksOptions {
  /** Optional smaller word budget applied only to chunk 0 (prefers sentence, then clause, then word boundary). */
  firstChunkMaxWords?: number;
  /**
   * Optional progressive per-chunk word-cap schedule (last value repeats for
   * all later chunks). Packs greedily across short sentences up to each cap so
   * tiny openers merge naturally instead of starving chunk 1.
   */
  chunkMaxWordsSchedule?: readonly number[];
}

const SECONDS_PER_WORD = 60 / BASE_WPM;

export function defaultTtsPrefs(): TtsPrefs {
  return {
    version: 1,
    autoStart: false,
    voiceUri: null,
    defaultRate: 1,
    position: "bottom-center",
    uiMode: "classic",
    engine: "auto",
    kokoroVoice: null,
  };
}

function isEngine(value: unknown): value is TtsEngine {
  return typeof value === "string" && (TTS_ENGINES as readonly string[]).includes(value);
}

/** Resolve which TTS engine should handle playback given prefs and live availability. */
export function resolveEffectiveTtsEngine(
  prefs: Pick<TtsPrefs, "engine">,
  kokoroReady: boolean,
  browserSupported: boolean,
): EffectiveTtsEngine {
  if (prefs.engine === "kokoro") return kokoroReady ? "kokoro" : "none";
  if (prefs.engine === "browser") return browserSupported ? "browser" : "none";
  return kokoroReady ? "kokoro" : browserSupported ? "browser" : "none";
}

function isPosition(value: unknown): value is TtsPosition {
  return typeof value === "string" && (TTS_POSITIONS as readonly string[]).includes(value);
}

function isUiMode(value: unknown): value is TtsUiMode {
  return typeof value === "string" && (TTS_UI_MODES as readonly string[]).includes(value);
}

function isRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 4;
}

/**
 * Validate a serialized prefs string field by field. Anything malformed
 * (bad JSON, wrong schema version, invalid field values) falls back to the
 * documented defaults so a corrupted store can never brick the player.
 */
export function parseTtsPrefs(raw: string): TtsPrefs {
  const fallback = defaultTtsPrefs();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (typeof parsed !== "object" || parsed === null) return fallback;
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) return fallback;
  return {
    version: 1,
    autoStart: typeof record.autoStart === "boolean" ? record.autoStart : fallback.autoStart,
    voiceUri: typeof record.voiceUri === "string" && record.voiceUri.length > 0 ? record.voiceUri : null,
    defaultRate: isRate(record.defaultRate) ? record.defaultRate : fallback.defaultRate,
    position: isPosition(record.position) ? record.position : fallback.position,
    uiMode: isUiMode(record.uiMode) ? record.uiMode : fallback.uiMode,
    engine: isEngine(record.engine) ? record.engine : fallback.engine,
    kokoroVoice: typeof record.kokoroVoice === "string" && record.kokoroVoice.trim().length > 0
      ? record.kokoroVoice.trim()
      : null,
  };
}

/** Read persisted prefs; defaults when unset, unreadable, or malformed. */
export function readTtsPrefs(): TtsPrefs {
  try {
    const raw = localStorage.getItem(TTS_PREFS_KEY);
    if (raw === null) return defaultTtsPrefs();
    return parseTtsPrefs(raw);
  } catch {
    return defaultTtsPrefs();
  }
}

/**
 * Persist prefs (normalizing invalid fields first) and notify every mounted
 * player via a window `CustomEvent` so settings changes apply immediately
 * without prop drilling. Returns the normalized prefs that were written.
 */
export function writeTtsPrefs(next: TtsPrefs): TtsPrefs {
  const normalized = parseTtsPrefs(JSON.stringify(next));
  try {
    localStorage.setItem(TTS_PREFS_KEY, JSON.stringify(normalized));
  } catch {
    /* ignore storage errors (private mode, quota) */
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent<TtsPrefs>(TTS_PREFS_CHANGED_EVENT, { detail: normalized }));
    } catch {
      /* ignore event dispatch errors */
    }
  }
  return normalized;
}

export interface SpeechChunk {
  index: number;
  text: string;
  /** Cumulative start time in seconds at the base rate (1x). */
  startSec: number;
  /** Duration in seconds at the base rate (1x). */
  durationSec: number;
}

function countWords(text: string): number {
  let count = 0;
  for (const word of text.split(" ")) {
    if (word.length > 0) count += 1;
  }
  return count;
}

/** Split cleaned speech text into sentences at `.`, `!` and `?` boundaries. */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Split an over-long sentence into comma/semicolon/colon/dash clauses. */
function splitClauses(sentence: string, maxWords: number): string[] {
  if (countWords(sentence) <= maxWords) return [sentence];
  return sentence
    .split(/[,;:]\s+|\s+[—–]\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function appendWithinBudget(pieces: string[], text: string, maxWords: number): void {
  const words = text.split(" ");
  if (words.length <= maxWords) {
    pieces.push(text);
    return;
  }
  for (let i = 0; i < words.length; i += maxWords) {
    pieces.push(words.slice(i, i + maxWords).join(" "));
  }
}

interface ScheduledClauseUnit {
  text: string;
  sepBefore: string;
  words: number;
}

/** Split a sentence into clauses while retaining the separator preceding each clause. */
function splitClausesWithSep(sentence: string): ScheduledClauseUnit[] {
  const parts = sentence.split(/([,;:]\s+|\s+[—–]\s+)/);
  const units: ScheduledClauseUnit[] = [];
  let pendingSep = "";
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (i % 2 === 1) {
      pendingSep = part;
      continue;
    }
    const trimmed = part.trim();
    if (!trimmed) continue;
    units.push({
      text: trimmed,
      sepBefore: units.length === 0 ? "" : pendingSep,
      words: countWords(trimmed),
    });
    pendingSep = "";
  }
  return units;
}

function normalizeWordCapSchedule(raw: readonly number[] | undefined): number[] | null {
  if (!raw || raw.length === 0) return null;
  const normalized: number[] = [];
  for (const cap of raw) {
    if (typeof cap === "number" && Number.isFinite(cap) && cap > 0) {
      normalized.push(Math.max(1, Math.floor(cap)));
    }
  }
  return normalized.length > 0 ? normalized : null;
}

/**
 * Greedily pack sentences (falling back to clauses, then hard word splits)
 * up to each chunk's scheduled word cap.
 */
function packSentencesWithSchedule(sentences: string[], schedule: readonly number[]): string[] {
  const pieces: string[] = [];
  let current = "";
  let currentWords = 0;

  const budgetAt = (index: number) => schedule[Math.min(index, schedule.length - 1)]!;
  const flush = () => {
    if (current.length > 0) {
      pieces.push(current);
      current = "";
      currentWords = 0;
    }
  };
  const appendUnit = (unitText: string, sep: string, words: number) => {
    if (current.length === 0) {
      current = unitText;
      currentWords = words;
    } else {
      current = `${current}${sep}${unitText}`;
      currentWords += words;
    }
  };

  for (const sentence of sentences) {
    const sentenceWords = countWords(sentence);
    const budget = budgetAt(pieces.length);

    if (currentWords + sentenceWords <= budget) {
      appendUnit(sentence, " ", sentenceWords);
      continue;
    }

    if (currentWords > 0 && sentenceWords <= budgetAt(pieces.length + 1)) {
      flush();
      appendUnit(sentence, " ", sentenceWords);
      continue;
    }

    const clauses = splitClausesWithSep(sentence);
    for (let c = 0; c < clauses.length; c += 1) {
      const clause = clauses[c]!;
      const clauseBudget = budgetAt(pieces.length);
      const sep = c === 0 ? " " : clause.sepBefore;

      if (currentWords + clause.words <= clauseBudget) {
        appendUnit(clause.text, sep, clause.words);
        continue;
      }

      if (currentWords > 0) flush();

      const freshBudget = budgetAt(pieces.length);
      if (clause.words <= freshBudget) {
        appendUnit(clause.text, "", clause.words);
        continue;
      }

      const words = clause.text.split(" ").filter((w) => w.length > 0);
      let cursor = 0;
      while (cursor < words.length) {
        const sliceBudget = budgetAt(pieces.length);
        const remaining = words.length - cursor;
        if (remaining <= sliceBudget) {
          appendUnit(words.slice(cursor).join(" "), "", remaining);
          cursor = words.length;
        } else {
          pieces.push(words.slice(cursor, cursor + sliceBudget).join(" "));
          cursor += sliceBudget;
        }
      }
    }
  }

  flush();
  return pieces;
}

/**
 * Chunk cleaned speech text into natural sentence/clause pieces with
 * base-rate (1x) timing, ready for chunk-by-chunk playback and real seeking.
 * Every chunk stays within {@link MAX_CHUNK_WORDS} words (hard word-split as
 * a last resort for delimiter-free run-ons). When `options.chunkMaxWordsSchedule`
 * is provided, sentences pack greedily up to each chunk's cap (last value
 * repeats). When only `options.firstChunkMaxWords` is provided, chunk 0 uses
 * that smaller budget while subsequent chunks keep {@link MAX_CHUNK_WORDS}.
 */
export function splitSpeechChunks(text: string, options?: SplitSpeechChunksOptions): SpeechChunk[] {
  const cleaned = (text ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const sentences = splitSentences(cleaned);
  const schedule = normalizeWordCapSchedule(options?.chunkMaxWordsSchedule);

  let pieces: string[];
  if (schedule) {
    pieces = packSentencesWithSchedule(sentences, schedule);
  } else {
    const rawFirstMax = options?.firstChunkMaxWords;
    const firstMaxWords =
      typeof rawFirstMax === "number" && Number.isFinite(rawFirstMax) && rawFirstMax > 0
        ? Math.max(1, Math.floor(rawFirstMax))
        : MAX_CHUNK_WORDS;

    pieces = [];
    for (let s = 0; s < sentences.length; s += 1) {
      const sentence = sentences[s]!;
      if (pieces.length === 0 && firstMaxWords < MAX_CHUNK_WORDS) {
        if (countWords(sentence) <= firstMaxWords) {
          pieces.push(sentence);
          continue;
        }
        const clauses = splitClauses(sentence, firstMaxWords);
        const firstClause = clauses[0]!;
        const firstClauseWords = firstClause.split(" ");
        if (firstClauseWords.length <= firstMaxWords) {
          pieces.push(firstClause);
          const remainder = clauses.slice(1).join(", ");
          if (remainder) {
            for (const clause of splitClauses(remainder, MAX_CHUNK_WORDS)) {
              appendWithinBudget(pieces, clause, MAX_CHUNK_WORDS);
            }
          }
        } else {
          pieces.push(firstClauseWords.slice(0, firstMaxWords).join(" "));
          const restOfFirst = firstClauseWords.slice(firstMaxWords).join(" ");
          const tailClauses = clauses.slice(1);
          const combinedRemainder = [restOfFirst, ...tailClauses].filter((p) => p.length > 0).join(", ");
          if (combinedRemainder) {
            for (const clause of splitClauses(combinedRemainder, MAX_CHUNK_WORDS)) {
              appendWithinBudget(pieces, clause, MAX_CHUNK_WORDS);
            }
          }
        }
        continue;
      }

      for (const clause of splitClauses(sentence, MAX_CHUNK_WORDS)) {
        appendWithinBudget(pieces, clause, MAX_CHUNK_WORDS);
      }
    }
  }

  let startSec = 0;
  return pieces.map((piece, index) => {
    const durationSec = countWords(piece) * SECONDS_PER_WORD;
    const chunk: SpeechChunk = { index, text: piece, startSec, durationSec };
    startSec += durationSec;
    return chunk;
  });
}

/** Total estimated playback seconds of all chunks at `rate` (invalid rates behave as 1x). */
export function estimateDurationSec(chunks: SpeechChunk[], rate: number): number {
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  let total = 0;
  for (const chunk of chunks) total += chunk.durationSec;
  return total / safeRate;
}

/**
 * Index of the chunk containing `targetSecBase` (base-rate seconds, e.g.
 * elapsed real seconds × rate). Clamped to `[0, chunks.length - 1]`;
 * returns `-1` for an empty chunk list.
 */
export function chunkIndexForTime(chunks: SpeechChunk[], targetSecBase: number): number {
  if (chunks.length === 0) return -1;
  const target = Math.max(0, targetSecBase);
  let index = 0;
  for (const chunk of chunks) {
    if (target >= chunk.startSec) index = chunk.index;
  }
  return Math.min(index, chunks.length - 1);
}

/** Format seconds as `0:00`, `1:23` or `1:02:05` (floors, clamps negatives to zero). */
export function formatPlayerTime(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}